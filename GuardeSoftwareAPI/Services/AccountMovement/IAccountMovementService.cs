using System;
using GuardeSoftwareAPI.Dtos.AccountMovement;
using GuardeSoftwareAPI.Entities;
using Microsoft.Data.SqlClient;


namespace GuardeSoftwareAPI.Services.accountMovement
{

	public interface IAccountMovementService
	{
		Task<List<AccountMovement>> GetAccountMovementList();
        Task<MovementStatisticsDto> GetMovementStatisticsAsync(int clientId, int movementId);
		Task<List<AccountMovement>> GetAccountMovementListByRentalId(int id);
		Task<bool> CreateAccountMovement(AccountMovement accountMovement);
		Task ApplyMonthlyDebitsAsync();
		Task<bool> CreateAccountMovementTransactionAsync(AccountMovement accountMovement, SqlConnection connection, SqlTransaction transaction);
		Task<List<AccountMovement>> GetAccountMovementListByClientIdAsync(int clientId);
		Task<bool> DeleteAccountMovementAsync(int movementId);
		Task<MovementDeleteImpactDto> GetDeleteImpactAsync(int movementId);
		Task<AccountMovement> CreateManualMovementAsync(CreateAccountMovementDTO dto);
		Task<bool> IsDebitAlreadyCreatedAsync(int rentalId, string concept, SqlConnection conn, SqlTransaction trans);
        Task<PaymentPlanningContextDto> GetPaymentPlanningContextAsync(int clientId, int months);
        Task<PlannedPaymentResultDto> PlanClientPaymentAsync(PlanClientPaymentDto dto);
    }
}
