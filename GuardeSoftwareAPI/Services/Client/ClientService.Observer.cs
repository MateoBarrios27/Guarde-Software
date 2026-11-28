using System.Data;
using System.Text.Json;
using GuardeSoftwareAPI.Dtos.Observer;
using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Utils;
using Microsoft.Data.SqlClient;

namespace GuardeSoftwareAPI.Services.client;

public partial class ClientService
{
    public async Task UpdateAssignedLockersAsync(int clientId, UpdateObserverLockersRequest request, int userId)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (request.RentalId <= 0 || !ValidIds(request.ExpectedLockerIds) || !ValidIds(request.LockerIds))
            throw new ArgumentException("La selección de bauleras no es válida.");

        using var connection = accessDB.GetConnectionClose();
        await connection.OpenAsync();
        using var transaction = connection.BeginTransaction(IsolationLevel.Serializable);

        // Lock the active rental before reading its assignments so two edits to
        // the same client cannot both start from the same list and overwrite it.
        using var rental = new SqlCommand("""
            SELECT r.rental_id
            FROM rentals r WITH (UPDLOCK, HOLDLOCK)
            JOIN clients c ON c.client_id = r.client_id
            WHERE r.rental_id = @RentalId AND r.client_id = @ClientId
                AND r.active = 1 AND c.active = 1 AND c.is_deleted = 0;
            """, connection, transaction);
        rental.Parameters.Add("@RentalId", SqlDbType.Int).Value = request.RentalId;
        rental.Parameters.Add("@ClientId", SqlDbType.Int).Value = clientId;
        if (await rental.ExecuteScalarAsync() is not int rentalId)
            throw new InvalidOperationException("El contrato cambió o el cliente ya no está activo.");

        var currentIds = await lockerService.GetLockerIdsByRentalIdTransactionAsync(rentalId, connection, transaction);
        var desiredIds = request.LockerIds;
        if (currentIds.ToHashSet().SetEquals(desiredIds))
        {
            await transaction.CommitAsync();
            return;
        }

        if (!currentIds.ToHashSet().SetEquals(request.ExpectedLockerIds))
            throw new InvalidOperationException("Otra persona cambió las bauleras de este cliente. Volvé a abrir la selección.");

        var removed = currentIds.Except(desiredIds).Order().ToList();
        var added = desiredIds.Except(currentIds).Order().ToList();

        if (!await lockerService.AssignLockersToRentalTransactionAsync(rentalId, added, connection, transaction))
            throw new InvalidOperationException("Alguna baulera seleccionada ya no está disponible. Revisá la selección.");
        if (!await lockerService.UnassignLockersFromRentalTransactionAsync(rentalId, removed, connection, transaction))
            throw new InvalidOperationException("Cambió una de las bauleras asignadas. Revisá la selección.");

        if (removed.Count > 0)
            await daoClient.CloseLockerHistoryTransactionAsync(clientId, removed, connection, transaction);
        if (added.Count > 0)
            await daoClient.OpenLockerHistoryTransactionAsync(clientId, added, connection, transaction);

        decimal m3 = await lockerService.CalculateTotalM3ForLockersAsync(desiredIds, connection, transaction);
        await rentalService.UpdateContractedM3TransactionAsync(rentalId, m3, connection, transaction);
        await activityLogService.CreateActivityLogTransactionAsync(new ActivityLog
        {
            UserId = userId,
            LogDate = TimeHelper.GetArgentinaTime(),
            Action = "UPDATE",
            TableName = "clients",
            RecordId = clientId,
            OldValue = JsonSerializer.Serialize(new { LockerIds = currentIds }),
            NewValue = JsonSerializer.Serialize(new { LockerIds = desiredIds })
        }, connection, transaction);

        await transaction.CommitAsync();
    }

    private static bool ValidIds(List<int>? ids) =>
        ids != null && ids.Count <= 1000 && ids.All(id => id > 0) && ids.Count == ids.Distinct().Count();
}
