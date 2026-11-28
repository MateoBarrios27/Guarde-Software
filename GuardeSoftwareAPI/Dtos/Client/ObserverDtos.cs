using System.Data;
using GuardeSoftwareAPI.Dtos.Client;
using GuardeSoftwareAPI.Dtos.Locker;
using GuardeSoftwareAPI.Dtos.Phone;
using GuardeSoftwareAPI.Dtos.RentalSpaceRequest;

namespace GuardeSoftwareAPI.Dtos.Observer;

// The Observer uses the same screens as the rest of the staff. These views are
// allowlists with the JSON names those screens read: each client's balance is the
// only amount they carry. A new field on the original DTOs stays hidden until it
// is added here on purpose.

public sealed record ObserverClientRow(
    int Id, string FullName, decimal Balance, string Status, string? DepartureStatus,
    List<string>? Lockers, List<WarehouseLockerItem>? WarehouseLockers, DateTime? NextPaymentDay,
    bool NeedsNextRentPlanning, DateTime? DeactivationDate, bool Active, string? Color,
    string? Comment, DateTime? CommentUpdatedAt, string? IvaCondition, int? BillingTypeId,
    string? BillingType, int? PreferredPaymentMethodId, string? PreferredPaymentMethod)
{
    // Sorting or filtering by a hidden amount would reveal it indirectly.
    private static readonly string[] SortFields =
        ["FullName", "Baulera", "NextPaymentDay", "DeactivationDate", "Balance"];
    private static readonly string[] AmountFilters = ["intereses_impagos", "saldo_anterior"];

    public static ObserverClientRow From(GetTableClientsDto client) => new(
        client.Id, client.FullName, client.Balance, DisplayStatus(client.Status), client.DepartureStatus,
        client.Lockers, client.WarehouseLockers, client.NextPaymentDay, client.NeedsNextRentPlanning,
        client.DeactivationDate, client.Active, client.Color, client.Comment, client.CommentUpdatedAt,
        client.IvaCondition, client.BillingTypeId, client.BillingType, client.PreferredPaymentMethodId,
        client.PreferredPaymentMethod);

    public static GetClientsRequestDto Restrict(GetClientsRequestDto request)
    {
        if (!SortFields.Contains(request.SortField, StringComparer.OrdinalIgnoreCase))
            request.SortField = "FullName";

        // Matching by payment identifier would reveal it.
        request.HidePaymentIdentifier = true;

        // The Observer sees arrears without levels.
        request.StatusFilter = null;
        request.ArrearsLevels = null;
        request.ExcludedArrearsLevels = null;

        if (request.AdvancedFilter != null && AmountFilters.Contains(request.AdvancedFilter))
            request.AdvancedFilter = null;
        request.AdvancedFilters = request.AdvancedFilters?.Except(AmountFilters).ToList();
        request.ExcludedAdvancedFilters = request.ExcludedAdvancedFilters?.Except(AmountFilters).ToList();
        return request;
    }

    internal static string DisplayStatus(string? status) =>
        status?.StartsWith("Moroso", StringComparison.OrdinalIgnoreCase) == true ? "Moroso" : status ?? string.Empty;
}

public sealed record ObserverClientDetail(
    int Id, int? RentalId, string FullName, string City, string Province, string Cuit, string Dni,
    DateTime RegistrationDate, string[] Email, List<PhoneInputDto> Phones, string Address,
    bool ReceiveCommunications, string IvaCondition, string PreferredPaymentMethod,
    DateTime? NextPaymentDay, DateTime? NextIncreaseDay, decimal Balance, string PaymentStatus,
    int? BillingTypeId, string BillingType, List<GetLockerClientDetailDTO> LockersList,
    List<GetSpaceRequestDetailDto> SpaceRequests, decimal ContractedM3, int OccupiedSpaces, string Notes,
    string? Color, string? Comment, DateTime? CommentUpdatedAt, string? DepartureStatus,
    DateTime? LastPaymentDate, bool? CurrentMonthPaid)
{
    public static ObserverClientDetail From(GetClientDetailDTO client, DataRow payment)
    {
        bool active = payment.Field<bool>("Active");
        // A client who left keeps the history, without a rental to reassign.
        int? rentalId = active ? client.RentalId : null;
        return new(
            client.Id, rentalId, client.FullName, client.City, client.Province, client.Cuit, client.Dni,
            client.RegistrationDate, client.Email, client.Phones, client.Address,
            client.ReceiveCommunications, client.IvaCondition, client.PreferredPaymentMethod,
            rentalId.HasValue ? KnownDate(client.NextPaymentDay) : null,
            rentalId.HasValue ? KnownDate(client.NextIncreaseDay) : null,
            client.Balance, ObserverClientRow.DisplayStatus(client.PaymentStatus),
            client.BillingTypeId, client.BillingType,
            rentalId.HasValue ? client.LockersList ?? [] : [],
            rentalId.HasValue ? client.SpaceRequests : [],
            rentalId.HasValue ? client.ContractedM3 : 0,
            rentalId.HasValue ? client.OccupiedSpaces : 0,
            client.Notes, client.Color, client.Comment, client.CommentUpdatedAt, client.DepartureStatus,
            payment.Field<DateTime?>("LastPaymentDate"),
            rentalId.HasValue ? payment.Field<bool?>("CurrentMonthPaid") : null);
    }

    private static DateTime? KnownDate(DateTime date) => date == DateTime.MinValue ? null : date;
}

public sealed record UpdateObserverLockersRequest(int RentalId, List<int> ExpectedLockerIds, List<int> LockerIds);
