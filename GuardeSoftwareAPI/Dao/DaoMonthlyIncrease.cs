using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Utils;
using Microsoft.Data.SqlClient;
using System.Data;
using System.Collections.Generic;
using System.Threading.Tasks;
using System;

namespace GuardeSoftwareAPI.Dao
{
    public class DaoMonthlyIncrease
    {
        private readonly AccessDB _accessDB;

        public DaoMonthlyIncrease(AccessDB accessDB)
        {
            _accessDB = accessDB;
        }

        public async Task<DataTable> GetAllAsync()
        {
            string query = "SELECT * FROM monthly_increase_settings ORDER BY effective_date DESC";
            return await _accessDB.GetTableAsync("monthly_increase_settings", query);
        }

        public async Task<DataRow?> GetByIdAsync(int id)
        {
            string query = "SELECT * FROM monthly_increase_settings WHERE increase_setting_id = @Id";
            SqlParameter[] parameters = { new SqlParameter("@Id", id) };
            DataTable table = await _accessDB.GetTableAsync("monthly_increase_setting", query, parameters);
            return table.Rows.Count > 0 ? table.Rows[0] : null;
        }

        // Toleran que monthly_increase_default no exista todavía (migración
        // Update_Add_MonthlyIncreaseDefault.sql sin aplicar): en ese caso rige el 10 %.
        private const string SelectEffectiveQuery = @"
            IF OBJECT_ID(N'dbo.monthly_increase_default', N'U') IS NOT NULL
                SELECT
                    (SELECT percentage FROM monthly_increase_settings WHERE effective_date = @EffectiveDate) AS month_pct,
                    (SELECT percentage FROM dbo.monthly_increase_default WHERE id = 1) AS default_pct
            ELSE
                SELECT
                    (SELECT percentage FROM monthly_increase_settings WHERE effective_date = @EffectiveDate) AS month_pct,
                    CAST(NULL AS DECIMAL(5, 2)) AS default_pct;";

        private const string SelectDefaultQuery = @"
            IF OBJECT_ID(N'dbo.monthly_increase_default', N'U') IS NOT NULL
                SELECT percentage FROM dbo.monthly_increase_default WHERE id = 1;";

        /// <summary>Porcentaje efectivo del mes (ver <see cref="IncreaseRule"/>).</summary>
        public async Task<EffectiveIncrease> GetEffectiveIncreaseForMonthAsync(DateTime monthDate, SqlConnection connection, SqlTransaction? transaction = null)
        {
            using var command = new SqlCommand(SelectEffectiveQuery, connection, transaction);
            command.Parameters.Add(new SqlParameter("@EffectiveDate", SqlDbType.Date) { Value = new DateTime(monthDate.Year, monthDate.Month, 1) });
            using var reader = await command.ExecuteReaderAsync();
            await reader.ReadAsync();
            return IncreaseRule.Resolve(
                reader.IsDBNull(0) ? null : reader.GetDecimal(0),
                reader.IsDBNull(1) ? null : reader.GetDecimal(1));
        }

        public async Task<EffectiveIncrease> GetEffectiveIncreaseForMonthAsync(DateTime monthDate)
        {
            using var connection = _accessDB.GetConnectionClose();
            await connection.OpenAsync();
            return await GetEffectiveIncreaseForMonthAsync(monthDate, connection);
        }

        /// <summary>Predeterminado guardado, o null si no hay fila o no existe la tabla.</summary>
        public async Task<decimal?> GetStoredDefaultAsync()
        {
            object result = await _accessDB.ExecuteScalarAsync(SelectDefaultQuery);
            return result != null && result != DBNull.Value ? Convert.ToDecimal(result) : null;
        }

        /// <summary>Predeterminado vigente (guardado o 10), dentro de una transacción abierta.</summary>
        public async Task<decimal> GetDefaultPercentageAsync(SqlConnection connection, SqlTransaction transaction)
        {
            using var command = new SqlCommand(SelectDefaultQuery, connection, transaction);
            object? result = await command.ExecuteScalarAsync();
            return result != null && result != DBNull.Value ? Convert.ToDecimal(result) : IncreaseRule.DefaultPercentage;
        }

        public async Task UpsertDefaultAsync(decimal percentage)
        {
            const string query = @"
                IF OBJECT_ID(N'dbo.monthly_increase_default', N'U') IS NULL
                    SELECT 0
                ELSE
                BEGIN
                    MERGE dbo.monthly_increase_default WITH (HOLDLOCK) AS target
                    USING (SELECT CAST(1 AS TINYINT) AS id) AS source
                        ON target.id = source.id
                    WHEN MATCHED THEN
                        UPDATE SET percentage = @Percentage, updated_at = GETDATE()
                    WHEN NOT MATCHED THEN
                        INSERT (id, percentage) VALUES (source.id, @Percentage);
                    SELECT 1;
                END";

            SqlParameter[] parameters = {
                new SqlParameter("@Percentage", SqlDbType.Decimal) { Precision = 5, Scale = 2, Value = percentage }
            };

            object result = await _accessDB.ExecuteScalarAsync(query, parameters);
            if (Convert.ToInt32(result) != 1)
            {
                throw new InvalidOperationException("Falta aplicar Update_Add_MonthlyIncreaseDefault.sql");
            }
        }

        /// <summary>
        /// Obtains all applicable increases between two dates.
        /// </summary>
        public async Task<Dictionary<DateTime, decimal>> GetApplicableIncreasesBetweenDatesAsync(DateTime startDate, DateTime endDate, SqlConnection connection, SqlTransaction transaction)
        {
            var increases = new Dictionary<DateTime, decimal>();
            string query = "SELECT effective_date, percentage FROM monthly_increase_settings WHERE effective_date > @StartDate AND effective_date <= @EndDate";
            SqlParameter[] parameters = {
                new SqlParameter("@StartDate", SqlDbType.Date) { Value = startDate },
                new SqlParameter("@EndDate", SqlDbType.Date) { Value = endDate }
            };

            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.AddRange(parameters);
                using (var reader = await command.ExecuteReaderAsync())
                {
                    while (await reader.ReadAsync())
                    {
                        increases[reader.GetDateTime(0)] = reader.GetDecimal(1);
                    }
                }
            }
            return increases;
        }

        public async Task<bool> IsMonthAlreadyConfiguredAsync(DateTime effectiveDate, int? excludeId = null)
        {
            var firstDayOfMonth = new DateTime(effectiveDate.Year, effectiveDate.Month, 1);
            string query = "SELECT COUNT(1) FROM monthly_increase_settings WHERE effective_date = @EffectiveDate";
            
            var parameters = new List<SqlParameter>
            {
                new SqlParameter("@EffectiveDate", SqlDbType.Date) { Value = firstDayOfMonth }
            };

            if (excludeId.HasValue)
            {
                query += " AND increase_setting_id != @ExcludeId";
                parameters.Add(new SqlParameter("@ExcludeId", SqlDbType.Int) { Value = excludeId.Value });
            }

            object result = await _accessDB.ExecuteScalarAsync(query, parameters.ToArray());
            return (result != null && result != DBNull.Value) ? Convert.ToInt32(result) > 0 : false;
        }

        public async Task<int> CreateAsync(DateTime effectiveDate, decimal percentage)
        {
            string query = @"
                INSERT INTO monthly_increase_settings (effective_date, percentage) 
                OUTPUT INSERTED.increase_setting_id 
                VALUES (@EffectiveDate, @Percentage)";
            
            var firstDayOfMonth = new DateTime(effectiveDate.Year, effectiveDate.Month, 1);
            
            SqlParameter[] parameters = {
                new SqlParameter("@EffectiveDate", SqlDbType.Date) { Value = firstDayOfMonth },
                new SqlParameter("@Percentage", SqlDbType.Decimal) { Precision = 5, Scale = 2, Value = percentage },
            };

            object result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToInt32(result);
        }

        public async Task<bool> UpdateAsync(int id, decimal percentage)
        {
            string query = "UPDATE monthly_increase_settings SET percentage = @Percentage, created_at = GETDATE() WHERE increase_setting_id = @Id";
            SqlParameter[] parameters = {
                new SqlParameter("@Percentage", SqlDbType.Decimal) { Precision = 5, Scale = 2, Value = percentage },
                new SqlParameter("@Id", SqlDbType.Int) { Value = id }
            };
            return await _accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> DeleteAsync(int id)
        {
            string query = "DELETE FROM monthly_increase_settings WHERE increase_setting_id = @Id";
            SqlParameter[] parameters = { new SqlParameter("@Id", SqlDbType.Int) { Value = id } };
            return await _accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }
    }
}