using System.Data;
using GuardeSoftwareAPI.Dao;
using GuardeSoftwareAPI.Dtos.Cash;

namespace GuardeSoftwareAPI.Services.cash
{
    public class CashService : ICashService
    {
        private readonly CashDao _dao;

        public CashService(AccessDB accessDB)
        {
            _dao = new CashDao(accessDB);
        }

        public async Task<List<CashFlowItemDto>> GetItemsAsync(int month, int year)
        {
            var items = await _dao.GetItemsAsync(month, year);

            if (items.Count == 0) if (items.Count == 0)
            {
                await _dao.CopyConceptsFromPreviousMonthAsync(month, year);
                items = await _dao.GetItemsAsync(month, year);
            }
            
            decimal ivaValue = await _dao.GetCalculatedIvaAsync(month, year);

            var ivaItem = items.FirstOrDefault(x => x.Description == "IVA (21% Transferencias)");

            if (ivaItem != null)
            {
                ivaItem.Depo = ivaValue;
                // El IVA calculado siempre es en pesos: no puede quedar como celda en dólares.
                ivaItem.UsdDepo = null;

            }

            return items;
        }

        public async Task<int> UpsertItemAsync(CashFlowItemDto item, int month, int year)
        {
            return await _dao.UpsertItemAsync(item, month, year);
        }

        public async Task DeleteItemAsync(int id)
        {
            await _dao.DeleteItemAsync(id);
        }

        public async Task<List<FinancialAccountDto>> GetAccountsAsync(int month, int year)
        {
            return await _dao.GetAccountsAsync(month, year);
        }

        public async Task UpdateAccountBalanceAsync(int id, decimal balance, BalanceChangeActor? actor = null, string source = BalanceChangeSources.Edit)
        {
            await _dao.UpdateAccountBalanceAsync(id, balance, actor, source);
        }

        public async Task<List<AccountBalanceHistoryDto>> GetAccountBalanceHistoryAsync(int month, int year, string? accountName, int take)
        {
            return await _dao.GetAccountBalanceHistoryAsync(month, year, accountName, Math.Clamp(take, 1, 500));
        }

        public async Task<MonthlyFinancialSummaryDto> GetMonthlySummaryAsync(int month, int year)
        {
            decimal systemIncome = await _dao.GetSystemIncomeAsync(month, year);
            decimal manualExpenses = await _dao.GetManualExpensesTotalAsync(month, year);     
            decimal pending = await _dao.GetPendingCollectionAsync(month, year);
            decimal advancePayments = await _dao.GetTotalAdvancePaymentsAsync(month, year);
            decimal abono = await _dao.GetTotalAbonosAsync(month, year);
            var (IvaFacturaA, IvaFacturaB) = await _dao.GetIvaStatisticsAsync(month, year);

            decimal netBalance = systemIncome - manualExpenses;

            return new MonthlyFinancialSummaryDto
            {
                TotalSystemIncome = systemIncome,
                TotalManualExpenses = manualExpenses,
                TotalAdvancePayments = advancePayments,
                NetBalance = netBalance,
                PendingCollection = pending,
                Abono = abono,
                IvaFacturaA = IvaFacturaA,
                IvaFacturaB = IvaFacturaB
            };
        }

        public async Task<int> CreateAccountAsync(FinancialAccountDto account, int month, int year, BalanceChangeActor? actor = null)
        {
            return await _dao.CreateAccountAsync(account, month, year, actor);
        }

        public async Task DeleteAccountAsync(int id, BalanceChangeActor? actor = null)
        {
            await _dao.DeleteAccountAsync(id, actor);
        }
        
        public async Task UpdateItemsOrderAsync(List<CashItemOrderDto> itemsOrder)
        {
            await _dao.UpdateItemsOrderAsync(itemsOrder);
        }

        public async Task UpdateAccountsOrderAsync(List<AccountOrderDto> accountsOrder)
        {
            await _dao.UpdateAccountsOrderAsync(accountsOrder);
        }

        public async Task<decimal> GetUsdRateAsync(int month, int year)
        {
            return await _dao.GetUsdRateAsync(month, year);
        }

        public async Task UpdateUsdRateAsync(decimal rate, int month, int year)
        {
            await _dao.UpdateUsdRateAsync(rate, month, year);
        }

        public async Task UpdateAccountColorAsync(int id, string color)
        {
            await _dao.UpdateAccountColorAsync(id, color);
        }

        public async Task<bool> UpdateAccountNameAsync(int id, string name)
        {
            return await _dao.UpdateAccountNameAsync(id, name);
        }

        public async Task<(bool Found, DateTime? UpdatedAt)> UpdateAccountCommentAsync(int id, string? comment)
        {
            return await _dao.UpdateAccountCommentAsync(id, comment);
        }

        #region IVA Compras

        public async Task<List<CashIVADto>> GetIvaComprasAsync(int month, int year)
        {
            var dt = await _dao.GetIvaComprasAsync(month, year);
            var list = new List<CashIVADto>();

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new CashIVADto
                {
                    Id = Convert.ToInt32(row["id"]),
                    Month = Convert.ToInt32(row["month"]),
                    Year = Convert.ToInt32(row["year"]),
                    Date = Convert.ToDateTime(row["Date"]),
                    Amount = Convert.ToDecimal(row["Amount"]),
                    Comment = row["Comment"] != DBNull.Value ? row["Comment"].ToString() : null
                });
            }
            return list;
        }

        public async Task<int> AddIvaCompraAsync(CashIVADto dto)
        {
            return await _dao.AddIvaCompraAsync(dto.Month, dto.Year, dto.Date, dto.Amount, dto.Comment);
        }

        public async Task DeleteIvaCompraAsync(int id)
        {
            await _dao.DeleteIvaCompraAsync(id);
        }

        public async Task<List<CashFlowItemDto>> GetHistoricalGroupedItemsAsync(DateTime fromDate, DateTime toDate)
        {
            // Validamos que el rango tenga sentido
            if (fromDate > toDate)
            {
                throw new ArgumentException("La fecha de inicio no puede ser mayor a la fecha de fin.");
            }

            return await _dao.GetHistoricalGroupedItemsAsync(fromDate, toDate);
        }

        #endregion

        #region Adelantos (Pagos Parciales)

        public async Task<List<CashAdvanceDto>> GetAdvancesAsync(int itemId)
        {
            var dt = await _dao.GetAdvancesAsync(itemId);
            var list = new List<CashAdvanceDto>();

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new CashAdvanceDto
                {
                    Id = Convert.ToInt32(row["id"]),
                    ItemId = Convert.ToInt32(row["item_id"]),
                    Date = Convert.ToDateTime(row["advance_date"]),
                    Amount = Convert.ToDecimal(row["amount"]),
                    Comment = row["comment"] == DBNull.Value ? null : row["comment"].ToString()
                });
            }
            return list;
        }

        public async Task<int> AddAdvanceAsync(CashAdvanceDto dto)
        {
            return await _dao.AddAdvanceAsync(dto.ItemId, dto.Date, dto.Amount, dto.Comment);
        }

        public async Task DeleteAdvanceAsync(int id)
        {
            await _dao.DeleteAdvanceAsync(id);
        }

        #endregion
    }
}