using GuardeSoftwareAPI.Dtos.Communication;

namespace GuardeSoftwareAPI.Services.communication
{
    public interface ICommunicationService
    {
        Task<List<CommunicationDto>> GetCommunications();
        Task<CommunicationDto> GetCommunicationById(int id);
        Task<CommunicationDto> CreateCommunicationAsync(UpsertCommunicationRequest request, int userId);
        Task<CommunicationDto> SendDraftNowAsync(int communicationId);
        Task<bool> DeleteCommunicationAsync(int communicationId);
        Task<CommunicationDto> UpdateCommunicationAsync(int communicationId, UpsertCommunicationRequest request, int userId);
        Task<List<ClientCommunicationDto>> GetCommunicationsByClientIdAsync(int clientId, bool excludeStatements = false);
        Task<List<ClientRecipientDto>> GetClientsForSelectorAsync();
        Task<CommunicationDto> RetrySelectedFailedCommunicationAsync(
            int communicationId,
            List<int> selectedClientIds,
            List<int>? selectedExternalRecipientIds = null);
        Task<CommunicationExtensionPreviewDto> GetCommunicationExtensionPreviewAsync(
            int communicationId,
            string recipientType,
            string mode);
        Task<CommunicationExtensionResultDto> ExtendCommunicationAsync(
            int communicationId,
            ExtendCommunicationRequest request,
            int userId);
        Task<string?> GetDispatchContentAsync(int dispatchId, bool excludeStatements = false);
    }
}
