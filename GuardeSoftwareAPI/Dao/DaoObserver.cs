using System.Data;
using Microsoft.Data.SqlClient;

namespace GuardeSoftwareAPI.Dao;

public sealed class DaoObserver(AccessDB db)
{
    public async Task<DataRow?> GetClientPaymentSummaryAsync(int clientId, DateTime monthStart)
    {
        const string query = """
            SELECT c.active AS Active,
                (SELECT MAX(p.payment_date) FROM payments p WHERE p.client_id = c.client_id) AS LastPaymentDate,
                CAST(CASE WHEN cmb.monthly_debits > 0
                    THEN CASE WHEN cmb.unpaid_rent <= 0 THEN 1 ELSE 0 END
                END AS bit) AS CurrentMonthPaid
            FROM clients c
            OUTER APPLY (
                SELECT TOP (1) rental_id
                FROM rentals
                WHERE client_id = c.client_id AND active = 1
                ORDER BY start_date DESC, rental_id DESC
            ) r
            LEFT JOIN client_month_balances cmb
                ON cmb.rental_id = r.rental_id
                AND cmb.month_year = RIGHT(CONVERT(char(10), @MonthStart, 103), 7)
            WHERE c.client_id = @ClientId AND c.is_deleted = 0;
            """;

        var rows = await db.GetTableAsync("ObserverPaymentSummary", query,
            [new("@ClientId", SqlDbType.Int) { Value = clientId }, new("@MonthStart", SqlDbType.Date) { Value = monthStart }]);
        return rows.Rows.Count == 0 ? null : rows.Rows[0];
    }
}
