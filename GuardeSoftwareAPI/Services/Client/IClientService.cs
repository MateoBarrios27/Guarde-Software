using System;
using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Dtos.Client;
using GuardeSoftwareAPI.Dtos.Common;
using GuardeSoftwareAPI.Dtos.RentalSpaceRequest;

namespace GuardeSoftwareAPI.Services.client
{

    public interface IClientService
    {
        Task<PaymentMethodChangeContextDto> GetPaymentMethodChangeContextAsync(int clientId);
        Task<string> ChangePaymentMethodAsync(int clientId, ChangePaymentMethodDto request);
        Task<List<Client>> GetClientsList();
        Task<List<Client>> GetClientListById(int id);
        Task<int> CreateClientAsync(CreateClientDTO dto);
        Task<GetClientDetailDTO> GetClientDetailByIdAsync(int id);
        Task<PaginatedResultDto<GetTableClientsDto>> GetClientsTableAsync(GetClientsRequestDto request);
        Task<ClientProjectedNextMonthResultDto> GetProjectedNextMonthAsync(CancellationToken cancellationToken = default);
        Task<List<string>> GetClientRecipientNamesAsync();
        Task<List<string>> SearchClientNamesAsync(string query);
        Task UpdateAssignedLockersAsync(int clientId, GuardeSoftwareAPI.Dtos.Observer.UpdateObserverLockersRequest request, int userId);
        Task<bool> UpdateClientAsync(int id, CreateClientDTO dto);
        Task<bool> DeactivateClientAsync(int clientId);
        Task ApplyDepartureActionAsync(int clientId, ClientDepartureActionDto request);
        Task<ClientDepartureProportionalPreviewDto> GetDepartureProportionalPreviewAsync(int clientId, DateTime departureDate);
        Task ReactivateClientAsync(int clientId, CreateClientDTO dto);
        Task<ClientReactivationContextDto> GetReactivationContextAsync(int clientId);
        Task<decimal> GetNextPaymentIdentifierAsync();
        Task<bool> CheckPaymentIdentifierExistsAsync(decimal identifier, int? excludeClientId = null);
        Task<List<ClientLockerHistory>> GetClientLockerHistoryAsync(int clientId);
        Task DeleteLockerHistoryAsync(int clientId, int historyId);
        Task<RemoveSpaceRequestResultDto> DeleteSpaceRequestAsync(int clientId, int requestId);
        Task<bool> UpdateClientColorAsync(int clientId, string? color);
        Task<bool> UpdateClientCommentAsync(int clientId, string? comment);
        Task<bool> UpdateClientNotesAsync(int clientId, string? notes);
        Task<List<RentalAmountHistoryItemDto>> GetClientRentalAmountHistoryAsync(int clientId);
        Task AddClientRentalAmountEntryAsync(int clientId, decimal amount, int year, int month);
        Task UpdateClientRentalAmountEntryAsync(int clientId, int histId, decimal amount, int year, int month);
        Task DeleteClientRentalAmountEntryAsync(int clientId, int histId);
    }
}
