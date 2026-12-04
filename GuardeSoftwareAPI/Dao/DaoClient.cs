using System;
using System.Data;
using Microsoft.Data.SqlClient;
using GuardeSoftwareAPI.Entities;
using System.Threading.Tasks;
using GuardeSoftwareAPI.Dtos.Client;
using System.Text;
using System.Text.Json;


namespace GuardeSoftwareAPI.Dao
{
    public class DaoClient
    {
        private readonly AccessDB accessDB;

        public DaoClient(AccessDB _accessDB)
        {
            accessDB = _accessDB;
        }

        public async Task<DataTable> GetClients()
        {
            string query = @"
                SELECT
                    c.client_id,
                    c.payment_identifier,
                    c.full_name,
                    c.registration_date,
                    c.dni,
                    c.cuit,
                    c.preferred_payment_method_id,
                    c.iva_condition,
                    c.notes,
                    c.departure_status,
                    c.billing_type_id,
                    c.increase_frequency_months,
                    c.is_six_month_promotion,
                    c.initial_amount,
                    r.increase_anchor_date AS IncreaseAnchorDate,
                    r.pending_surcharge AS PendingSurcharge,
                    ISNULL(step1.UI_CurrentRent, ISNULL(currentRental.CurrentRent, 0)) AS rent_amount,
                    ISNULL(step1.UI_Balance, 0) AS balance,
                    ISNULL(step1.UI_PreviousBalance, 0) AS PreviousBalance,
                    ISNULL(step1.UI_InterestAmount, 0) AS interest_amount,
                    ISNULL(lastRentMonth.MonthYearDB, '') AS last_generated_month_year,
                    CAST(ISNULL(lastRentMonth.Pending, 0) AS BIT) AS last_rent_pending,
                    firstOpenRentMonth.MonthYearDB AS first_open_rent_month,
                    nextPayment.NextPaymentDay AS next_payment_day,
                    ISNULL(plannedPayment.PlannedAmount, 0) AS planned_payment_amount,
                    ISNULL(plannedPayment.HasPlannedPayment, 0) AS has_planned_payment
                FROM clients c
                LEFT JOIN rentals r
                    ON c.client_id = r.client_id
                    AND r.active = 1
                OUTER APPLY (
                    SELECT TOP 1
                        CurrentRent = rah.amount
                    FROM rental_amount_history rah
                    WHERE rah.rental_id = r.rental_id
                      AND rah.start_date <= DATEADD(hour, -3, GETUTCDATE())
                    ORDER BY rah.start_date DESC,
                             CASE WHEN rah.end_date IS NULL THEN 1 ELSE 0 END DESC,
                             rah.rental_amount_history_id DESC
                ) currentRental

                OUTER APPLY (
                    SELECT
                        PlannedAmount = SUM(remaining.RentAmount),
                        HasPlannedPayment = CASE
                            WHEN SUM(CASE
                                WHEN monthInfo.MonthStart > DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
                                     AND remaining.RentAmount > 0
                                THEN 1 ELSE 0 END) > 0
                            THEN CAST(1 AS bit) ELSE CAST(0 AS bit)
                        END
                    FROM client_month_balances cmb
                    CROSS APPLY (
                        SELECT MonthStart = DATEFROMPARTS(
                            CONVERT(int, RIGHT(cmb.month_year, 4)),
                            CONVERT(int, LEFT(cmb.month_year, 2)),
                            1)
                    ) monthInfo
                    CROSS APPLY (
                        SELECT RentPaid = ISNULL(cmb.monthly_debits, 0) - ISNULL(cmb.unpaid_rent, 0)
                    ) applied
                    CROSS APPLY (
                        SELECT RentAmount = CASE
                            WHEN ISNULL(cmb.monthly_debits, 0) > applied.RentPaid
                            THEN ISNULL(cmb.monthly_debits, 0) - applied.RentPaid
                            ELSE 0
                        END
                    ) remaining
                    WHERE cmb.rental_id = r.rental_id
                      AND monthInfo.MonthStart >= DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
                      AND EXISTS (
                          SELECT 1
                          FROM account_movements am
                          WHERE am.rental_id = cmb.rental_id
                            AND am.movement_type = 'DEBITO'
                            AND am.payment_id IS NULL
                            AND am.concept LIKE 'Alquiler %'
                            AND DATEFROMPARTS(YEAR(am.movement_date), MONTH(am.movement_date), 1) = monthInfo.MonthStart
                      )
                ) plannedPayment

                OUTER APPLY (
                    SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND ISNULL(cmb.monthly_debits, 0) > 0
                      AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                ) lastTouchedRent
                
                -- BÚSQUEDA DEL ÚLTIMO MES ABSOLUTO (Para fecha de próximo pago correcta)
                OUTER APPLY (
                    SELECT TOP 1
                        MonthYearDB = cmb.month_year,
                        NetBalance = cmb.balance - cmb.paid - cmb.advanced_payment
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                    ORDER BY cmb.id DESC
                ) latest_cmb

                -- BÚSQUEDA DEL MES ACTIVO (Con deuda)
                OUTER APPLY (
                    SELECT TOP 1
                        Id = cmb.id,
                        PrevBalDB = ISNULL(cmb.previous_balance, 0),
                        IntsDB = ISNULL(cmb.interests, 0),
                        -- Un mes con solo intereses no debe heredar el abono vigente como débito.
                        RentDB = CASE
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 AND ISNULL(cmb.interests, 0) > 0 THEN 0
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 THEN ISNULL(currentRental.CurrentRent, 0)
                            ELSE cmb.monthly_debits
                        END,
                        PaidDB = ISNULL(cmb.paid, 0),
                        AdvPayDB = ISNULL(cmb.advanced_payment, 0),
                        MonthYearDB = cmb.month_year
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND (cmb.balance - cmb.paid - cmb.advanced_payment) > 0
                    ORDER BY cmb.id DESC
                ) db

                -- Último mes con alquiler debitado (pagado o no): inicio de un cobro nuevo.
                OUTER APPLY (
                    SELECT TOP 1 MonthYearDB = cmb.month_year,
                        Pending = CASE WHEN ISNULL(cmb.unpaid_rent, 0) > 0 THEN 1 ELSE 0 END
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id AND ISNULL(cmb.monthly_debits, 0) > 0
                    ORDER BY TRY_CONVERT(date, '01/' + cmb.month_year, 103) DESC
                ) lastRentMonth

                -- Primer alquiler debitado con capital impago: un adelanto arranca acá
                -- cuando no hay atraso anterior al mes del pago (pago planificado).
                OUTER APPLY (
                    SELECT TOP 1 MonthYearDB = cmb.month_year
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND ISNULL(cmb.monthly_debits, 0) > 0
                      AND ISNULL(cmb.unpaid_rent, 0) > 0
                    ORDER BY TRY_CONVERT(date, '01/' + cmb.month_year, 103) ASC
                ) firstOpenRentMonth

                OUTER APPLY (
                    SELECT NextPaymentDay = CASE WHEN r.rental_id IS NULL THEN NULL ELSE COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), (
                        SELECT MAX(candidate.PaymentMonth)
                        FROM (VALUES
                            (DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)),
                            (DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth))
                        ) candidate(PaymentMonth)
                    )) END
                ) nextPayment

                -- SEPARACIÓN ESTRICTA DE CONCEPTOS
                OUTER APPLY (
                    SELECT 
                        Raw_PrevBal = ISNULL((
                            SELECT SUM(cmb2.unpaid_rent)
                            FROM client_month_balances cmb2
                            WHERE cmb2.rental_id = r.rental_id AND cmb2.id < db.Id
                        ), 0),
                        
                        Raw_Interest = ISNULL((
                            SELECT SUM(cmb2.unpaid_interests)
                            FROM client_month_balances cmb2
                            WHERE cmb2.rental_id = r.rental_id AND (cmb2.balance - cmb2.paid - cmb2.advanced_payment) > 0
                        ), 0),
                        
                        TotalPaid = ISNULL(db.PaidDB, 0) + ISNULL(db.AdvPayDB, 0)
                ) rawData

                -- ASIGNAMOS A LA UI
                OUTER APPLY (
                    SELECT
                        UI_CurrentRent = ISNULL((
                            SELECT TOP 1 rah.amount
                            FROM rental_amount_history rah
                            WHERE rah.rental_id = r.rental_id
                              AND nextPayment.NextPaymentDay IS NOT NULL
                              AND rah.start_date < DATEADD(month, 1, DATEFROMPARTS(YEAR(nextPayment.NextPaymentDay), MONTH(nextPayment.NextPaymentDay), 1))
                              AND (rah.end_date IS NULL OR rah.end_date >= DATEFROMPARTS(YEAR(nextPayment.NextPaymentDay), MONTH(nextPayment.NextPaymentDay), 1))
                            ORDER BY rah.start_date DESC, rah.rental_amount_history_id DESC
                        ), ISNULL(currentRental.CurrentRent, 0)),
                        UI_InterestAmount = rawData.Raw_Interest,
                        UI_Balance = COALESCE(-(db.PrevBalDB + db.IntsDB + db.RentDB - db.PaidDB - db.AdvPayDB), -latest_cmb.NetBalance, 0),
                        UI_PreviousBalance = COALESCE(dbo.GetPaymentCollectionPreviousBalance(r.rental_id), CASE
                            WHEN db.Id IS NULL AND latest_cmb.NetBalance < 0 THEN -latest_cmb.NetBalance
                            WHEN ISNULL(db.AdvPayDB, 0) > 0 AND ISNULL(db.AdvPayDB, 0) < db.RentDB THEN ISNULL(db.AdvPayDB, 0)
                            ELSE -rawData.Raw_PrevBal
                        END),
                        LastBalanceDate = CASE 
                            WHEN latest_cmb.MonthYearDB IS NOT NULL AND LEN(latest_cmb.MonthYearDB) = 7 THEN
                                CASE 
                                    WHEN latest_cmb.NetBalance <= 0 THEN 
                                        DATEADD(month, 1, DATEFROMPARTS(CAST(RIGHT(latest_cmb.MonthYearDB, 4) AS INT), CAST(LEFT(latest_cmb.MonthYearDB, 2) AS INT), 1))
                                    ELSE
                                        DATEFROMPARTS(CAST(RIGHT(ISNULL(db.MonthYearDB, latest_cmb.MonthYearDB), 4) AS INT), CAST(LEFT(ISNULL(db.MonthYearDB, latest_cmb.MonthYearDB), 2) AS INT), 1)
                                END
                            ELSE NULL 
                        END
                ) step1
                
                WHERE c.active = 1;";   

            return await accessDB.GetTableAsync("clients", query);
        }

        public async Task<DataTable> GetClientById(int id)
        {
            string query = "SELECT client_id, payment_identifier,full_name,registration_date,dni,cuit,preferred_payment_method_id,iva_condition, notes, departure_status, billing_type_id, increase_frequency_months, is_six_month_promotion, initial_amount FROM clients WHERE client_id = @client_id";
            SqlParameter[] parameters = { new("@client_id", SqlDbType.Int) { Value = id } };
            return await accessDB.GetTableAsync("clients", query, parameters);
        }

        public async Task<bool> CreateClient(Client client)
        {
            SqlParameter[] parameters = [

                new("@payment_identifier",SqlDbType.Decimal) {Value = client.PaymentIdentifier},
                new("@full_name",SqlDbType.VarChar) {Value = client.FullName },
                new("@registration_date",SqlDbType.DateTime) {Value = client.RegistrationDate},
                new("@dni",SqlDbType.VarChar) {Value = client.Dni},
                new("@cuit",SqlDbType.VarChar) {Value = client.Cuit},
                new("@preferred_payment_method_id",SqlDbType.Int) {Value = client.PreferredPaymentMethodId},
                new("@iva_condition",SqlDbType.VarChar) {Value = client.IvaCondition},
                new("@notes",SqlDbType.VarChar) {Value = client.Notes},
            ];

            string query = "INSERT INTO clients(payment_identifier,full_name,registration_date,dni,cuit,preferred_payment_method_id,iva_condition, notes)"
            + "VALUES(@payment_identifier,@full_name,@registration_date,@dni,@cuit,@preferred_payment_method_id,@iva_condition, @notes)";

            return await accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> DeactivateClientTransactionAsync(int clientId, SqlConnection connection, SqlTransaction transaction)
        {
            string query = "UPDATE clients SET active = 0 WHERE client_id = @Id";
            SqlParameter[] parameters = [new SqlParameter("@Id", SqlDbType.Int) { Value = clientId }];

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.AddRange(parameters);
            int rows = await command.ExecuteNonQueryAsync();
            return rows > 0;
        }

        public async Task<int> CreateClientAsync(Client client)
        {
            SqlParameter[] parameters =
            [
                new("@payment_identifier", SqlDbType.Decimal)
                {
                    Precision = 10,
                    Scale = 2,
                    Value = (object?)client.PaymentIdentifier ?? DBNull.Value
                },
                new("@full_name", SqlDbType.VarChar) { Value = (object?)client.FullName?.Trim() ?? DBNull.Value },
                new("@registration_date", SqlDbType.DateTime) { Value = client.RegistrationDate },
                new("@dni", SqlDbType.VarChar) { Value = (object?)client.Dni?.Trim() ?? DBNull.Value },
                new("@cuit", SqlDbType.VarChar) { Value = (object?)client.Cuit?.Trim() ?? DBNull.Value },
                new("@preferred_payment_method_id", SqlDbType.Int)
                {
                    Value = client.PreferredPaymentMethodId > 0 ? (object)client.PreferredPaymentMethodId : DBNull.Value
                },
                new("@iva_condition", SqlDbType.VarChar) { Value = (object?)client.IvaCondition?.Trim() ?? DBNull.Value },
                new("@notes", SqlDbType.VarChar) { Value = (object?)client.Notes?.Trim() ?? DBNull.Value },
            ];

            string query = @"
            INSERT INTO clients(payment_identifier, full_name, registration_date, dni, cuit, preferred_payment_method_id, iva_condition, notes)
            OUTPUT INSERTED.client_id
            VALUES(@payment_identifier, @full_name, @registration_date, @dni, @cuit, @preferred_payment_method_id, @iva_condition, @notes);";

            object result = await accessDB.ExecuteScalarAsync(query, parameters);

            if (result == null || result == DBNull.Value)
                throw new InvalidOperationException("The newly added customer id could not be returned.");

            return Convert.ToInt32(result);
        }

        public async Task<int> CreateClientTransactionAsync(Client client, SqlConnection connection, SqlTransaction transaction)
        {
            SqlParameter[] parameters =
            [
                new("@payment_identifier", SqlDbType.Decimal) { Precision = 10, Scale = 2, Value = (object?)client.PaymentIdentifier ?? DBNull.Value },
                new("@full_name", SqlDbType.VarChar) { Value = (object?)client.FullName?.Trim() ?? DBNull.Value },
                new("@registration_date", SqlDbType.DateTime) { Value = client.RegistrationDate },
                new("@dni", SqlDbType.VarChar) { Value = (object?)client.Dni?.Trim() ?? DBNull.Value },
                new("@cuit", SqlDbType.VarChar) { Value = (object?)client.Cuit?.Trim() ?? DBNull.Value },
                new("@preferred_payment_method_id", SqlDbType.Int) { Value = client.PreferredPaymentMethodId > 0 ? (object)client.PreferredPaymentMethodId : DBNull.Value },
                new("@iva_condition", SqlDbType.VarChar) { Value = (object?)client.IvaCondition?.Trim() ?? DBNull.Value },
                new("@notes", SqlDbType.VarChar) { Value = (object?)client.Notes?.Trim() ?? DBNull.Value },
                new("@billing_type_id", SqlDbType.Int) { Value = (object?)client.BillingTypeId ?? DBNull.Value },
                new("@increase_frequency_months", SqlDbType.Int) { Value = client.IncreaseFrequencyMonths },
                new("@is_six_month_promotion", SqlDbType.Bit) { Value = client.IsSixMonthPromotion },
                new("@initial_amount", SqlDbType.Decimal) { Precision = 10, Scale = 2, Value = (object?)client.InitialAmount ?? DBNull.Value },
                new("@receive_communications", SqlDbType.Bit) { Value = client.ReceiveCommunications }
            ];

            string query = @"
                INSERT INTO clients(payment_identifier, full_name, registration_date, dni, cuit, preferred_payment_method_id, iva_condition, notes, billing_type_id, increase_frequency_months, is_six_month_promotion, initial_amount, receive_communications)
                OUTPUT INSERTED.client_id
                VALUES(@payment_identifier, @full_name, @registration_date, @dni, @cuit, @preferred_payment_method_id, @iva_condition, @notes, @billing_type_id, @increase_frequency_months, @is_six_month_promotion, @initial_amount, @receive_communications);";

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.AddRange(parameters);
            object result = await command.ExecuteScalarAsync() ?? DBNull.Value;

            if (result == null || result == DBNull.Value)
                throw new InvalidOperationException("The newly added customer id could not be returned.");

            return Convert.ToInt32(result);
        }

        public async Task<DataTable> GetClientDetailByIdAsync(int id)
        {
            string query = @"
                WITH CurrentRentalAmount AS (
                    SELECT h.rental_id, h.amount AS CurrentRent
                    FROM (
                        SELECT rental_id, amount, ROW_NUMBER() OVER (PARTITION BY rental_id ORDER BY start_date DESC, CASE WHEN end_date IS NULL THEN 1 ELSE 0 END DESC, rental_amount_history_id DESC) as rn
                        FROM rental_amount_history WHERE start_date <= DATEADD(hour, -3, GETUTCDATE())
                    ) h WHERE h.rn = 1
                )
                SELECT 
                    c.client_id, c.payment_identifier, c.full_name, c.registration_date,
                    c.dni, c.cuit, c.iva_condition, c.notes, c.receive_communications,
                    c.color, c.comment, c.comment_updated_at,
                    c.departure_status AS departure_status,
                    c.initial_amount, c.increase_frequency_months, c.is_six_month_promotion,
                    ad.street, ad.city, ad.province,
                    pm.name AS preferred_payment_method,
                    bt.billing_type_id, bt.name AS billing_type,
                    r.rental_id, r.contracted_m3, r.increase_anchor_date, dbo.GetRentalUnpaidMonths(r.rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE()))) AS months_unpaid, r.occupied_spaces,
                    
                    ISNULL(cr.CurrentRent, 0) AS current_rent_amount,
                    ISNULL(step1.UI_CurrentRent, CASE 
                        WHEN c.active = 0 THEN COALESCE(
                            cr.CurrentRent, 
                            (SELECT TOP 1 amount FROM rental_amount_history rah WHERE rah.rental_id = r.rental_id ORDER BY start_date DESC, rental_amount_history_id DESC),
                            c.initial_amount,
                            0
                        )
                        ELSE ISNULL(cr.CurrentRent, 0)
                    END) AS rent_amount,
                    ISNULL(step1.UI_InterestAmount, 0) AS interest_amount,
                    ISNULL(step1.UI_Balance, 0) AS balance,
                    ISNULL(db.PaidDB, 0) AS total_paid,
                    
                    COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), CASE
                        WHEN step1.LastBalanceDate IS NULL OR step1.LastBalanceDate < CAST(DATEADD(hour, -3, GETUTCDATE()) AS DATE)
                        THEN DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 10)
                        ELSE step1.LastBalanceDate
                    END) AS next_payment_day,

                    CASE 
                        WHEN c.active = 0 THEN 'Baja'
                        WHEN dbo.GetRentalUnpaidMonths(r.rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE()))) >= 1 THEN 'Moroso Nivel ' + CAST(CASE WHEN dbo.GetRentalUnpaidMonths(r.rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE()))) >= 3 THEN 3 ELSE dbo.GetRentalUnpaidMonths(r.rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE()))) END AS VARCHAR(10))
                        WHEN ISNULL(step1.UI_Balance, 0) >= 0 THEN 'Al día'
                        ELSE 'Pendiente'
                    END AS payment_status
                    
                FROM clients c
                LEFT JOIN addresses ad ON c.client_id = ad.client_id
                LEFT JOIN payment_methods pm ON c.preferred_payment_method_id = pm.payment_method_id
                LEFT JOIN billing_types bt ON c.billing_type_id = bt.billing_type_id
                OUTER APPLY (
                    SELECT TOP 1 *
                    FROM rentals r_sub
                    WHERE r_sub.client_id = c.client_id 
                      AND (r_sub.active = 1 OR c.active = 0)
                    ORDER BY r_sub.active DESC, r_sub.start_date DESC, r_sub.rental_id DESC
                ) r
                LEFT JOIN CurrentRentalAmount cr ON r.rental_id = cr.rental_id 

                OUTER APPLY (
                    SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND ISNULL(cmb.monthly_debits, 0) > 0
                      AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                ) lastTouchedRent

                -- BÚSQUEDA DEL ÚLTIMO MES ABSOLUTO
                OUTER APPLY (
                    SELECT TOP 1
                        MonthYearDB = cmb.month_year,
                        NetBalance = cmb.balance - cmb.paid - cmb.advanced_payment
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                    ORDER BY cmb.id DESC
                ) latest_cmb

                -- BÚSQUEDA DEL MES ACTIVO (Con deuda)
                OUTER APPLY (
                    SELECT TOP 1
                        Id = cmb.id,
                        PrevBalDB = ISNULL(cmb.previous_balance, 0),
                        IntsDB = ISNULL(cmb.interests, 0),
                        -- Un mes con solo intereses no debe heredar el abono vigente como débito.
                        RentDB = CASE
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 AND ISNULL(cmb.interests, 0) > 0 THEN 0
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 THEN ISNULL(cr.CurrentRent, 0)
                            ELSE cmb.monthly_debits
                        END,
                        PaidDB = ISNULL(cmb.paid, 0),
                        AdvPayDB = ISNULL(cmb.advanced_payment, 0),
                        MonthYearDB = cmb.month_year
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND (cmb.balance - cmb.paid - cmb.advanced_payment) > 0
                    ORDER BY cmb.id DESC
                ) db

                -- SEPARACIÓN ESTRICTA DE CONCEPTOS
                OUTER APPLY (
                    SELECT 
                        Raw_PrevBal = ISNULL((
                            SELECT SUM(cmb2.unpaid_rent)
                            FROM client_month_balances cmb2
                            WHERE cmb2.rental_id = r.rental_id AND cmb2.id < db.Id
                        ), 0),
                        
                        Raw_Interest = ISNULL((
                            SELECT SUM(cmb2.unpaid_interests)
                            FROM client_month_balances cmb2
                            WHERE cmb2.rental_id = r.rental_id AND (cmb2.balance - cmb2.paid - cmb2.advanced_payment) > 0
                        ), 0),
                        
                        TotalPaid = ISNULL(db.PaidDB, 0) + ISNULL(db.AdvPayDB, 0)
                ) rawData

                -- ASIGNAMOS A LA UI
                OUTER APPLY (
                    SELECT
                        UI_CurrentRent = CASE 
                            WHEN db.MonthYearDB IS NOT NULL THEN
                                ISNULL((
                                    SELECT TOP 1 rah.amount
                                    FROM rental_amount_history rah
                                    WHERE rah.rental_id = r.rental_id
                                      AND rah.start_date <= DATEFROMPARTS(
                                            CAST(RIGHT(db.MonthYearDB, 4) AS INT),
                                            CAST(LEFT(db.MonthYearDB, 2) AS INT), 1)
                                    ORDER BY rah.start_date DESC,
                                             CASE WHEN rah.end_date IS NULL THEN 1 ELSE 0 END DESC,
                                             rah.rental_amount_history_id DESC
                                ), ISNULL(cr.CurrentRent, 0))
                            ELSE ISNULL(cr.CurrentRent, 0)
                        END,
                        UI_InterestAmount = rawData.Raw_Interest,
                        UI_Balance = COALESCE(-(db.PrevBalDB + db.IntsDB + db.RentDB - db.PaidDB - db.AdvPayDB), -latest_cmb.NetBalance, 0),
                        UI_PreviousBalance = COALESCE(dbo.GetPaymentCollectionPreviousBalance(r.rental_id), CASE
                            WHEN db.Id IS NULL AND latest_cmb.NetBalance < 0 THEN -latest_cmb.NetBalance
                            WHEN ISNULL(db.AdvPayDB, 0) > 0 AND ISNULL(db.AdvPayDB, 0) < db.RentDB THEN ISNULL(db.AdvPayDB, 0)
                            ELSE -rawData.Raw_PrevBal
                        END),
                        LastBalanceDate = COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), (
                            SELECT MAX(candidate.PaymentMonth)
                            FROM (VALUES
                                (DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)),
                                (DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth))
                            ) candidate(PaymentMonth)
                        ))
                ) step1

                WHERE c.client_id = @client_id;";

            SqlParameter[] parameters = [ new("@client_id", SqlDbType.Int) { Value = id } ];
            return await accessDB.GetTableAsync("client_details", query, parameters);
        }

        public async Task<bool> ExistsByDniAsync(string dni, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE dni = @dni";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@dni", SqlDbType.VarChar) { Value = dni });
            object result = await command.ExecuteScalarAsync();
            int count = (result != null && result != DBNull.Value) ? Convert.ToInt32(result) : 0;
            return count > 0;
        }

        public async Task<bool> ExistsByCuitAsync(string cuit, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE cuit = @cuit";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@cuit", SqlDbType.VarChar) { Value = cuit });
            int count = (int)await command.ExecuteScalarAsync();
            return count > 0;
        }

        public async Task<bool> ExistsByPaymentIdentifierAsync(decimal paymentIdentifier, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE payment_identifier = @paymentIdentifier";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@paymentIdentifier", SqlDbType.Decimal) { Value = paymentIdentifier });
            int count = (int)await command.ExecuteScalarAsync();
            return count > 0;
        }

        public async Task<bool> ExistsByFullNameAsync(string fullName, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE full_name = @fullName AND active = 1";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@fullName", SqlDbType.VarChar) { Value = fullName });
            int count = (int)await command.ExecuteScalarAsync();
            return count > 0;
        }

        public async Task<(List<GetTableClientsDto> clients, int totalCount)> GetTableClientsAsync(GetClientsRequestDto request)
        {
            var filterParameters = new List<SqlParameter>();
            var finalWhereClause = new StringBuilder("WHERE 1=1 ");
            var clientDataWhereClause = request.Active.HasValue ? "WHERE c.active = @Active AND c.is_deleted = 0 " : "WHERE c.is_deleted = 0 ";
            var argentinaNowExpression = "DATEADD(hour, -3, GETUTCDATE())";
            var currentMonthStartExpression = $"DATEFROMPARTS(YEAR({argentinaNowExpression}), MONTH({argentinaNowExpression}), 1)";
            var nextMonthStartExpression = $"DATEADD(month, 1, {currentMonthStartExpression})";

            if (request.Active.HasValue)
            {
                finalWhereClause.Append("AND Active = @Active ");
                filterParameters.Add(new SqlParameter("@Active", request.Active.Value));
            }

            if (!string.IsNullOrWhiteSpace(request.SearchTerm))
            {
                var searchTerm = request.SearchTerm.Trim();
                var cuitTerm = searchTerm.Replace("-", "").Replace(" ", "").Replace(".", "");
                var isCuitSearch = cuitTerm.Length > 0 && cuitTerm.All(ch => ch >= '0' && ch <= '9');
                finalWhereClause.Append(@"
                    AND (
                        (@IsTrexAlias = 1 AND PaymentIdentifier = 7.87) OR
                        ISNULL(FullName, '') LIKE @SearchTerm OR
                        EXISTS (
                            SELECT 1 FROM emails search_email
                            WHERE search_email.client_id = ClientData.Id AND search_email.active = 1
                              AND search_email.address COLLATE Latin1_General_100_CI_AI LIKE @SearchPrefix
                        ) OR
                        ISNULL(Document, '') LIKE @SearchPrefix OR
                        ISNULL(Cuit, '') LIKE @SearchPrefix OR
                        (@SearchCuit IS NOT NULL AND
                            REPLACE(REPLACE(REPLACE(ISNULL(Cuit, ''), '-', ''), ' ', ''), '.', '') LIKE @SearchCuit) OR
                        (@HidePaymentIdentifier = 0 AND CAST(PaymentIdentifier AS NVARCHAR(50)) LIKE @SearchTerm) OR
                        ISNULL(Lockers, '') LIKE @SearchTerm
                    ) ");
                filterParameters.Add(new SqlParameter("@SearchTerm", SqlDbType.NVarChar) { Value = $"%{searchTerm}%" });
                filterParameters.Add(new SqlParameter("@HidePaymentIdentifier", SqlDbType.Bit)
                    { Value = request.HidePaymentIdentifier });
                filterParameters.Add(new SqlParameter("@IsTrexAlias", SqlDbType.Bit)
                    { Value = !request.HidePaymentIdentifier
                        && searchTerm.Replace(" ", "").Equals("trex", StringComparison.OrdinalIgnoreCase) });
                var searchPrefix = searchTerm.Replace("[", "[[]").Replace("%", "[%]").Replace("_", "[_]") + "%";
                filterParameters.Add(new SqlParameter("@SearchPrefix", SqlDbType.NVarChar) { Value = searchPrefix });
                filterParameters.Add(new SqlParameter("@SearchCuit", SqlDbType.NVarChar)
                    { Value = isCuitSearch ? $"{cuitTerm}%" : DBNull.Value });
            }

            if (!string.IsNullOrEmpty(request.StatusFilter) && request.StatusFilter != "Todos")
            {
                finalWhereClause.Append(request.StatusFilter == "Moroso"
                    ? "AND Status LIKE @StatusFilter + '%' " : "AND Status = @StatusFilter ");
                filterParameters.Add(new SqlParameter("@StatusFilter", request.StatusFilter));
            }

            void AddArrearsFilter(List<int>? levels, bool exclude)
            {
                var validLevels = levels?.Where(level => level >= 1 && level <= 3).Distinct().ToList() ?? [];
                if (validLevels.Count == 0) return;
                var names = new List<string>();
                foreach (var level in validLevels)
                {
                    var name = $"@{(exclude ? "Excluded" : "Included")}Arrears{level}";
                    names.Add(name);
                    filterParameters.Add(new SqlParameter(name, SqlDbType.VarChar, 30) { Value = $"Moroso Nivel {level}" });
                }
                finalWhereClause.Append($"AND Status {(exclude ? "NOT IN" : "IN")} ({string.Join(",", names)}) ");
            }
            AddArrearsFilter(request.ArrearsLevels, false);
            AddArrearsFilter(request.ExcludedArrearsLevels, true);

            var validWarehouseIds = request.WarehouseIds?.Where(id => id > 0).ToList() ?? new List<int>();
            if (request.WarehouseId.HasValue && request.WarehouseId.Value > 0 && !validWarehouseIds.Contains(request.WarehouseId.Value))
            {
                validWarehouseIds.Add(request.WarehouseId.Value);
            }

            if (validWarehouseIds.Any())
            {
                var paramNames = new List<string>();
                for (int i = 0; i < validWarehouseIds.Count; i++)
                {
                    string pName = $"@WhId_{i}";
                    paramNames.Add(pName);
                    filterParameters.Add(new SqlParameter(pName, validWarehouseIds[i]));
                }
                string inClause = string.Join(", ", paramNames);
                finalWhereClause.Append($@"
                    AND (
                        Id IN (
                            SELECT r.client_id
                            FROM rentals r
                            JOIN lockers l ON r.rental_id = l.rental_id
                            WHERE l.warehouse_id IN ({inClause})
                        )
                        OR Id IN (
                            SELECT clh.client_id
                            FROM client_locker_history clh
                            JOIN lockers l ON clh.locker_id = l.locker_id
                            JOIN clients cl ON clh.client_id = cl.client_id
                            WHERE l.warehouse_id IN ({inClause}) AND cl.active = 0
                        )
                    ) ");
            }

            var validExcludedWarehouseIds = request.ExcludedWarehouseIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            if (validExcludedWarehouseIds.Any())
            {
                var paramNames = new List<string>();
                for (int i = 0; i < validExcludedWarehouseIds.Count; i++)
                {
                    string pName = $"@ExcludedWhId_{i}";
                    paramNames.Add(pName);
                    filterParameters.Add(new SqlParameter(pName, validExcludedWarehouseIds[i]));
                }
                string inClause = string.Join(", ", paramNames);
                finalWhereClause.Append($@"
                    AND NOT (
                        Id IN (
                            SELECT r.client_id
                            FROM rentals r
                            JOIN lockers l ON r.rental_id = l.rental_id
                            WHERE l.warehouse_id IN ({inClause})
                        )
                        OR Id IN (
                            SELECT clh.client_id
                            FROM client_locker_history clh
                            JOIN lockers l ON clh.locker_id = l.locker_id
                            JOIN clients cl ON clh.client_id = cl.client_id
                            WHERE l.warehouse_id IN ({inClause}) AND cl.active = 0
                        )
                    ) ");
            }

            var validAdvancedFilters = request.AdvancedFilters?.Where(f => !string.IsNullOrEmpty(f) && f != "Todos").ToList() ?? new List<string>();
            if (!string.IsNullOrEmpty(request.AdvancedFilter) && request.AdvancedFilter != "Todos" && !validAdvancedFilters.Contains(request.AdvancedFilter))
            {
                validAdvancedFilters.Add(request.AdvancedFilter);
            }

            if (validAdvancedFilters.Any())
            {
                var advClauses = new List<string>();
                foreach (var adv in validAdvancedFilters)
                {
                    switch (adv)
                    {
                        case "pagaron_este_mes":
                            advClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) > (YEAR(DATEADD(hour, -3, GETUTCDATE())) * 100 + MONTH(DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "no_pagaron_este_mes":
                            advClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) <= (YEAR(DATEADD(hour, -3, GETUTCDATE())) * 100 + MONTH(DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "pagaron_meses_futuros":
                            advClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) > (YEAR(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))) * 100 + MONTH(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE())))))");
                            break;
                        case "intereses_impagos":
                            advClauses.Add(@"(ISNULL(InterestAmount, 0) > 0)");
                            break;
                        case "saldo_anterior":
                            advClauses.Add(@"(ISNULL(PreviousBalance, 0) < 0)");
                            break;
                        case "aumento_proximo_mes":
                            advClauses.Add(@"(IncreaseAnchorDate IS NOT NULL AND YEAR(IncreaseAnchorDate) = YEAR(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))) AND MONTH(IncreaseAnchorDate) = MONTH(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "abono_proximo_mes_pendiente":
                            advClauses.Add("(NeedsNextRentPlanning = 1)");
                            break;
                    }
                }
                if (advClauses.Any())
                {
                    finalWhereClause.Append($" AND ({string.Join(" OR ", advClauses)}) ");
                }
            }

            var validExcludedAdvancedFilters = request.ExcludedAdvancedFilters?
                .Where(f => !string.IsNullOrEmpty(f) && f != "Todos")
                .Distinct()
                .ToList() ?? new List<string>();
            if (validExcludedAdvancedFilters.Any())
            {
                var excludedAdvClauses = new List<string>();
                foreach (var adv in validExcludedAdvancedFilters)
                {
                    switch (adv)
                    {
                        case "pagaron_este_mes":
                            excludedAdvClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) > (YEAR(DATEADD(hour, -3, GETUTCDATE())) * 100 + MONTH(DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "no_pagaron_este_mes":
                            excludedAdvClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) <= (YEAR(DATEADD(hour, -3, GETUTCDATE())) * 100 + MONTH(DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "pagaron_meses_futuros":
                            excludedAdvClauses.Add(@"(NextPaymentDay IS NOT NULL AND (YEAR(NextPaymentDay) * 100 + MONTH(NextPaymentDay)) > (YEAR(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))) * 100 + MONTH(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE())))))");
                            break;
                        case "intereses_impagos":
                            excludedAdvClauses.Add(@"(ISNULL(InterestAmount, 0) > 0)");
                            break;
                        case "saldo_anterior":
                            excludedAdvClauses.Add(@"(ISNULL(PreviousBalance, 0) < 0)");
                            break;
                        case "aumento_proximo_mes":
                            excludedAdvClauses.Add(@"(IncreaseAnchorDate IS NOT NULL AND YEAR(IncreaseAnchorDate) = YEAR(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))) AND MONTH(IncreaseAnchorDate) = MONTH(DATEADD(month, 1, DATEADD(hour, -3, GETUTCDATE()))))");
                            break;
                        case "abono_proximo_mes_pendiente":
                            excludedAdvClauses.Add("(NeedsNextRentPlanning = 1)");
                            break;
                    }
                }
                if (excludedAdvClauses.Any())
                {
                    finalWhereClause.Append($" AND NOT ({string.Join(" OR ", excludedAdvClauses)}) ");
                }
            }

            var includedIvaConditions = request.IvaConditions?
                .Where(c => !string.IsNullOrEmpty(c) && c != "Sin asignar")
                .Distinct()
                .ToList() ?? new List<string>();
            var includeUnassignedIva = request.IvaConditions?.Contains("Sin asignar") == true;
            if (includedIvaConditions.Any() || includeUnassignedIva)
            {
                var clauses = new List<string>();
                if (includedIvaConditions.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < includedIvaConditions.Count; i++)
                    {
                        string pName = $"@IvaCond_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, includedIvaConditions[i]));
                    }
                    clauses.Add($"IvaCondition IN ({string.Join(", ", paramNames)})");
                }
                if (includeUnassignedIva)
                {
                    clauses.Add("(IvaCondition IS NULL OR IvaCondition = '' OR IvaCondition = 'Sin asignar')");
                }
                finalWhereClause.Append($" AND ({string.Join(" OR ", clauses)}) ");
            }

            var excludedIvaConditions = request.ExcludedIvaConditions?
                .Where(c => !string.IsNullOrEmpty(c) && c != "Sin asignar")
                .Distinct()
                .ToList() ?? new List<string>();
            var excludeUnassignedIva = request.ExcludedIvaConditions?.Contains("Sin asignar") == true;
            if (excludedIvaConditions.Any() || excludeUnassignedIva)
            {
                var clauses = new List<string>();
                if (excludedIvaConditions.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < excludedIvaConditions.Count; i++)
                    {
                        string pName = $"@ExcludedIvaCond_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, excludedIvaConditions[i]));
                    }
                    clauses.Add($"(IvaCondition IS NULL OR IvaCondition NOT IN ({string.Join(", ", paramNames)}))");
                }
                if (excludeUnassignedIva)
                {
                    clauses.Add("(IvaCondition IS NOT NULL AND IvaCondition <> '' AND IvaCondition <> 'Sin asignar')");
                }
                finalWhereClause.Append($" AND ({string.Join(" AND ", clauses)}) ");
            }

            var includedBillingTypeIds = request.BillingTypeIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var includeUnassignedBillingType = request.BillingTypeIds?.Any(id => id == 0 || id == -1) == true;
            if (includedBillingTypeIds.Any() || includeUnassignedBillingType)
            {
                var clauses = new List<string>();
                if (includedBillingTypeIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < includedBillingTypeIds.Count; i++)
                    {
                        string pName = $"@BillType_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, includedBillingTypeIds[i]));
                    }
                    clauses.Add($"BillingTypeId IN ({string.Join(", ", paramNames)})");
                }
                if (includeUnassignedBillingType)
                {
                    clauses.Add("BillingTypeId IS NULL");
                }
                finalWhereClause.Append($" AND ({string.Join(" OR ", clauses)}) ");
            }

            var excludedBillingTypeIds = request.ExcludedBillingTypeIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var excludeUnassignedBillingType = request.ExcludedBillingTypeIds?.Any(id => id == 0 || id == -1) == true;
            if (excludedBillingTypeIds.Any() || excludeUnassignedBillingType)
            {
                var clauses = new List<string>();
                if (excludedBillingTypeIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < excludedBillingTypeIds.Count; i++)
                    {
                        string pName = $"@ExcludedBillType_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, excludedBillingTypeIds[i]));
                    }
                    clauses.Add($"(BillingTypeId IS NULL OR BillingTypeId NOT IN ({string.Join(", ", paramNames)}))");
                }
                if (excludeUnassignedBillingType)
                {
                    clauses.Add("BillingTypeId IS NOT NULL");
                }
                finalWhereClause.Append($" AND ({string.Join(" AND ", clauses)}) ");
            }

            var includedPaymentMethodIds = request.PreferredPaymentMethodIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var includeUnassignedPaymentMethod = request.PreferredPaymentMethodIds?.Any(id => id == 0 || id == -1) == true;
            if (includedPaymentMethodIds.Any() || includeUnassignedPaymentMethod)
            {
                var clauses = new List<string>();
                if (includedPaymentMethodIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < includedPaymentMethodIds.Count; i++)
                    {
                        string pName = $"@PayMethod_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, includedPaymentMethodIds[i]));
                    }
                    clauses.Add($"PreferredPaymentMethodId IN ({string.Join(", ", paramNames)})");
                }
                if (includeUnassignedPaymentMethod)
                {
                    clauses.Add("PreferredPaymentMethodId IS NULL");
                }
                finalWhereClause.Append($" AND ({string.Join(" OR ", clauses)}) ");
            }

            var excludedPaymentMethodIds = request.ExcludedPreferredPaymentMethodIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var excludeUnassignedPaymentMethod = request.ExcludedPreferredPaymentMethodIds?.Any(id => id == 0 || id == -1) == true;
            if (excludedPaymentMethodIds.Any() || excludeUnassignedPaymentMethod)
            {
                var clauses = new List<string>();
                if (excludedPaymentMethodIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < excludedPaymentMethodIds.Count; i++)
                    {
                        string pName = $"@ExcludedPayMethod_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, excludedPaymentMethodIds[i]));
                    }
                    clauses.Add($"(PreferredPaymentMethodId IS NULL OR PreferredPaymentMethodId NOT IN ({string.Join(", ", paramNames)}))");
                }
                if (excludeUnassignedPaymentMethod)
                {
                    clauses.Add("PreferredPaymentMethodId IS NOT NULL");
                }
                finalWhereClause.Append($" AND ({string.Join(" AND ", clauses)}) ");
            }

            var includedLockerTypeIds = request.LockerTypeIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var includeNoLocker = request.LockerTypeIds?.Any(id => id == 0 || id == -1) == true;
            if (includedLockerTypeIds.Any() || includeNoLocker)
            {
                var clauses = new List<string>();
                if (includedLockerTypeIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < includedLockerTypeIds.Count; i++)
                    {
                        string pName = $"@LockerType_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, includedLockerTypeIds[i]));
                    }
                    clauses.Add($"EXISTS (SELECT 1 FROM lockers l_filt WHERE l_filt.rental_id = RentalId AND l_filt.locker_type_id IN ({string.Join(", ", paramNames)}) AND l_filt.active = 1)");
                    clauses.Add($"EXISTS (SELECT 1 FROM rental_lockers rl_filt INNER JOIN lockers l_rl_filt ON rl_filt.locker_id = l_rl_filt.locker_id WHERE rl_filt.rental_id = RentalId AND l_rl_filt.locker_type_id IN ({string.Join(", ", paramNames)}) AND l_rl_filt.active = 1)");
                }
                if (includeNoLocker)
                {
                    clauses.Add("(RentalId IS NULL OR (NOT EXISTS (SELECT 1 FROM lockers l_filt WHERE l_filt.rental_id = RentalId AND l_filt.active = 1) AND NOT EXISTS (SELECT 1 FROM rental_lockers rl_filt INNER JOIN lockers l_rl_filt ON rl_filt.locker_id = l_rl_filt.locker_id WHERE rl_filt.rental_id = RentalId AND l_rl_filt.active = 1)))");
                }
                finalWhereClause.Append($" AND ({string.Join(" OR ", clauses)}) ");
            }

            var excludedLockerTypeIds = request.ExcludedLockerTypeIds?.Where(id => id > 0).Distinct().ToList() ?? new List<int>();
            var excludeNoLocker = request.ExcludedLockerTypeIds?.Any(id => id == 0 || id == -1) == true;
            if (excludedLockerTypeIds.Any() || excludeNoLocker)
            {
                var clauses = new List<string>();
                if (excludedLockerTypeIds.Any())
                {
                    var paramNames = new List<string>();
                    for (int i = 0; i < excludedLockerTypeIds.Count; i++)
                    {
                        string pName = $"@ExcludedLockerType_{i}";
                        paramNames.Add(pName);
                        filterParameters.Add(new SqlParameter(pName, excludedLockerTypeIds[i]));
                    }
                    clauses.Add($"NOT (EXISTS (SELECT 1 FROM lockers l_filt WHERE l_filt.rental_id = RentalId AND l_filt.locker_type_id IN ({string.Join(", ", paramNames)}) AND l_filt.active = 1) OR EXISTS (SELECT 1 FROM rental_lockers rl_filt INNER JOIN lockers l_rl_filt ON rl_filt.locker_id = l_rl_filt.locker_id WHERE rl_filt.rental_id = RentalId AND l_rl_filt.locker_type_id IN ({string.Join(", ", paramNames)}) AND l_rl_filt.active = 1))");
                }
                if (excludeNoLocker)
                {
                    clauses.Add("(RentalId IS NOT NULL AND (EXISTS (SELECT 1 FROM lockers l_filt WHERE l_filt.rental_id = RentalId AND l_filt.active = 1) OR EXISTS (SELECT 1 FROM rental_lockers rl_filt INNER JOIN lockers l_rl_filt ON rl_filt.locker_id = l_rl_filt.locker_id WHERE rl_filt.rental_id = RentalId AND l_rl_filt.active = 1)))");
                }
                finalWhereClause.Append($" AND ({string.Join(" AND ", clauses)}) ");
            }

            var paymentDays = request.PaymentDays?.Where(day => day is >= 1 and <= 31).Distinct().ToList() ?? new List<int>();
            if (paymentDays.Any())
            {
                var paramNames = new List<string>();
                for (int i = 0; i < paymentDays.Count; i++)
                {
                    string pName = $"@PaymentDay_{i}";
                    paramNames.Add(pName);
                    filterParameters.Add(new SqlParameter(pName, paymentDays[i]));
                }
                finalWhereClause.Append($@"
                    AND EXISTS (
                        SELECT 1
                        FROM payments p_day
                        WHERE p_day.client_id = Id
                          AND p_day.payment_date >= {currentMonthStartExpression}
                          AND p_day.payment_date < {nextMonthStartExpression}
                          AND DAY(p_day.payment_date) IN ({string.Join(", ", paramNames)})
                    ) ");
            }

            var excludedPaymentDays = request.ExcludedPaymentDays?.Where(day => day is >= 1 and <= 31).Distinct().ToList() ?? new List<int>();
            if (excludedPaymentDays.Any())
            {
                var paramNames = new List<string>();
                for (int i = 0; i < excludedPaymentDays.Count; i++)
                {
                    string pName = $"@ExcludedPaymentDay_{i}";
                    paramNames.Add(pName);
                    filterParameters.Add(new SqlParameter(pName, excludedPaymentDays[i]));
                }
                finalWhereClause.Append($@"
                    AND NOT EXISTS (
                        SELECT 1
                        FROM payments p_day_excluded
                        WHERE p_day_excluded.client_id = Id
                          AND p_day_excluded.payment_date >= {currentMonthStartExpression}
                          AND p_day_excluded.payment_date < {nextMonthStartExpression}
                          AND DAY(p_day_excluded.payment_date) IN ({string.Join(", ", paramNames)})
                    ) ");
            }

            string fullQuery = $@"
                WITH CurrentRentalAmount AS (
                    SELECT r_amount.rental_id, r_amount_history.amount AS CurrentRent
                    FROM rentals r_amount
                    CROSS APPLY (
                        SELECT TOP 1 rah.amount
                        FROM rental_amount_history rah
                        WHERE rah.rental_id = r_amount.rental_id
                          AND rah.start_date <= DATEADD(hour, -3, GETUTCDATE())
                        ORDER BY rah.start_date DESC, CASE WHEN rah.end_date IS NULL THEN 1 ELSE 0 END DESC, rah.rental_amount_history_id DESC
                    ) r_amount_history
                ),
                ClientLastHistoryDate AS (
                    SELECT h.client_id, MAX(ISNULL(h.end_date, h.start_date)) AS max_date
                    FROM client_locker_history h
                    INNER JOIN clients inactive_clients ON inactive_clients.client_id = h.client_id AND inactive_clients.active = 0
                    GROUP BY h.client_id
                ),
                ClientHistoricalLockers AS (
                    SELECT DISTINCT clh.client_id, l.locker_id, l.identifier, l.warehouse_id, ISNULL(w.name, 'Sin ubicación') AS warehouse_name
                    FROM client_locker_history clh
                    JOIN lockers l ON clh.locker_id = l.locker_id
                    LEFT JOIN warehouses w ON l.warehouse_id = w.warehouse_id
                    JOIN ClientLastHistoryDate lhd ON clh.client_id = lhd.client_id
                    WHERE ABS(DATEDIFF(day, ISNULL(clh.end_date, clh.start_date), lhd.max_date)) <= 1
                ),
                ClientHistoryDates AS (
                    SELECT h.client_id, MAX(h.end_date) AS last_end_date, MAX(h.start_date) AS last_start_date
                    FROM client_locker_history h
                    INNER JOIN clients inactive_clients ON inactive_clients.client_id = h.client_id AND inactive_clients.active = 0
                    GROUP BY h.client_id
                ),
                ClientData AS (
                    SELECT
                        c.client_id AS Id,
                        r.rental_id AS RentalId,
                        c.payment_identifier AS PaymentIdentifier,
                        c.full_name AS FullName,
                        first_email.address AS Email,

                        step1.UI_PreviousBalance AS PreviousBalance,
                        step1.UI_InterestAmount AS InterestAmount,
                        ISNULL(step1.UI_CurrentRent, CASE 
                            WHEN c.active = 0 THEN COALESCE(
                                cr.CurrentRent, 
                                (SELECT TOP 1 amount FROM rental_amount_history rah WHERE rah.rental_id = r.rental_id ORDER BY start_date DESC, rental_amount_history_id DESC),
                                c.initial_amount,
                                0
                            )
                            ELSE ISNULL(cr.CurrentRent, 0)
                        END) AS CurrentRent,
                        step1.UI_Balance AS Balance,

                        c.preferred_payment_method_id AS PreferredPaymentMethodId,
                        pm.name AS PreferredPaymentMethod,
                        c.iva_condition AS IvaCondition,
                        c.billing_type_id AS BillingTypeId,
                        bt.name AS BillingType,
                        c.dni AS Document,
                        c.cuit AS Cuit,
                        locker_sub.lockers as Lockers,
                        locker_sub.lockers_json as WarehouseLockersJson,
                        c.active AS Active,
                        c.departure_status AS DepartureStatus,
                        ISNULL(r.pending_surcharge, 0) AS PendingSurcharge,
                        c.color AS Color,
                        c.comment AS Comment,
                        c.comment_updated_at AS CommentUpdatedAt,
                        r.increase_anchor_date AS IncreaseAnchorDate,
                        CAST(CASE WHEN c.active = 1
                            AND r.increase_anchor_date >= {nextMonthStartExpression}
                            AND r.increase_anchor_date < DATEADD(month, 1, {nextMonthStartExpression})
                            AND (r.price_lock_end_date IS NULL OR r.price_lock_end_date < r.increase_anchor_date)
                            AND EXISTS (
                                SELECT 1 FROM client_month_balances due_cmb
                                WHERE due_cmb.rental_id = r.rental_id
                                  AND due_cmb.month_year = RIGHT('0' + CONVERT(varchar(2), MONTH({currentMonthStartExpression})), 2) + '/' + CONVERT(varchar(4), YEAR({currentMonthStartExpression}))
                                  AND due_cmb.monthly_debits > 0
                                  AND due_cmb.unpaid_rent >= due_cmb.monthly_debits
                            )
                            AND NOT EXISTS (
                                SELECT 1 FROM account_movements next_debit
                                WHERE next_debit.rental_id = r.rental_id
                                  AND next_debit.movement_type = 'DEBITO'
                                  AND next_debit.concept LIKE 'Alquiler %'
                                  AND next_debit.movement_date >= {nextMonthStartExpression}
                                  AND next_debit.movement_date < DATEADD(month, 1, {nextMonthStartExpression})
                            )
                            AND NOT EXISTS (
                                SELECT 1 FROM rental_amount_history planned_rent
                                WHERE planned_rent.rental_id = r.rental_id
                                  AND planned_rent.start_date >= {nextMonthStartExpression}
                                  AND planned_rent.start_date < DATEADD(month, 1, {nextMonthStartExpression})
                            )
                            THEN 1 ELSE 0 END AS bit) AS NeedsNextRentPlanning,

                        /*
                            
                            
                            THEN DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1) -- Día forzado a 1
                        */
                        nextPayment.NextPaymentDay AS NextPaymentDay,

                        CASE 
                            WHEN c.active = 0 THEN 
                                COALESCE(
                                    r.end_date, 
                                    history_dates.last_end_date,
                                    history_dates.last_start_date,
                                    r.start_date,
                                    c.registration_date
                                ) 
                            ELSE NULL 
                        END AS DeactivationDate,
                        
                        CASE
                            WHEN c.active = 0 THEN 'Baja'
                            WHEN c.departure_status = 'SE_VA' THEN 'SE VA'
                            WHEN ISNULL(months_unpaid_sub.total_months_unpaid, 0) >= 1 THEN 'Moroso Nivel ' +
                                CAST(CASE WHEN months_unpaid_sub.total_months_unpaid >= 3 THEN 3 ELSE months_unpaid_sub.total_months_unpaid END AS varchar(10))
                            WHEN ISNULL(step1.UI_Balance, 0) >= 0 THEN 'Al día' 
                            ELSE 'Pendiente'
                        END AS Status
                        
                    FROM clients c
                    OUTER APPLY ( SELECT TOP 1 e.address FROM emails e WHERE e.client_id = c.client_id AND e.active = 1 ORDER BY e.email_id ) AS first_email
                    LEFT JOIN billing_types bt ON c.billing_type_id = bt.billing_type_id
                    LEFT JOIN payment_methods pm ON c.preferred_payment_method_id = pm.payment_method_id
                    OUTER APPLY (
                        SELECT TOP 1 *
                        FROM rentals r_sub
                        WHERE r_sub.client_id = c.client_id 
                          AND (r_sub.active = 1 OR c.active = 0)
                        ORDER BY r_sub.active DESC, r_sub.start_date DESC, r_sub.rental_id DESC
                    ) r
                    LEFT JOIN CurrentRentalAmount cr ON r.rental_id = cr.rental_id
                    LEFT JOIN ClientHistoryDates history_dates ON history_dates.client_id = c.client_id AND c.active = 0

                    OUTER APPLY (
                        SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id
                          AND ISNULL(cmb.monthly_debits, 0) > 0
                          AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                    ) lastTouchedRent

                    -- BÚSQUEDA DEL ÚLTIMO MES ABSOLUTO (Para fecha de próximo pago)
                    OUTER APPLY (
                        SELECT TOP 1
                            MonthYearDB = cmb.month_year,
                            NetBalance = cmb.balance - cmb.paid - cmb.advanced_payment
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id
                        ORDER BY cmb.id DESC
                    ) latest_cmb

                    -- BÚSQUEDA DEL MES ACTIVO (Con deuda)
                    OUTER APPLY (
                        SELECT TOP 1
                            Id = cmb.id,
                            PrevBalDB = ISNULL(cmb.previous_balance, 0),
                            IntsDB = ISNULL(cmb.interests, 0),
                            -- Un mes con solo intereses no debe heredar el abono vigente como débito.
                            RentDB = CASE
                                WHEN ISNULL(cmb.monthly_debits, 0) = 0 AND ISNULL(cmb.interests, 0) > 0 THEN 0
                                WHEN ISNULL(cmb.monthly_debits, 0) = 0 THEN ISNULL(cr.CurrentRent, 0)
                                ELSE cmb.monthly_debits
                            END,
                            PaidDB = ISNULL(cmb.paid, 0),
                            AdvPayDB = ISNULL(cmb.advanced_payment, 0),
                            MonthYearDB = cmb.month_year
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id
                          AND (cmb.balance - cmb.paid - cmb.advanced_payment) > 0
                        ORDER BY cmb.id DESC
                    ) db

                    OUTER APPLY (
                        SELECT NextPaymentDay = COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), (
                            SELECT MAX(candidate.PaymentMonth)
                            FROM (VALUES
                                (DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)),
                                (DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth))
                            ) candidate(PaymentMonth)
                        ))
                    ) baseNextPayment

                    OUTER APPLY (
                        SELECT NextPaymentDay = CASE
                            WHEN c.active = 0 THEN NULL
                            WHEN dbo.GetPaymentCollectionDisplayMonth(r.rental_id) IS NOT NULL THEN baseNextPayment.NextPaymentDay
                            WHEN baseNextPayment.NextPaymentDay IS NULL
                                 OR baseNextPayment.NextPaymentDay < CAST(DATEADD(hour, -3, GETUTCDATE()) AS DATE)
                            THEN DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)
                            ELSE baseNextPayment.NextPaymentDay
                        END
                    ) nextPayment

                    -- SEPARACIÓN ESTRICTA DE CONCEPTOS
                    OUTER APPLY (
                        SELECT 
                            Raw_PrevBal = ISNULL((
                                SELECT SUM(cmb2.unpaid_rent)
                                FROM client_month_balances cmb2
                                WHERE cmb2.rental_id = r.rental_id AND cmb2.id < db.Id
                            ), 0),
                            
                            Raw_Interest = ISNULL((
                                SELECT SUM(cmb2.unpaid_interests)
                                FROM client_month_balances cmb2
                                WHERE cmb2.rental_id = r.rental_id AND (cmb2.balance - cmb2.paid - cmb2.advanced_payment) > 0
                            ), 0),
                            
                            TotalPaid = ISNULL(db.PaidDB, 0) + ISNULL(db.AdvPayDB, 0)
                    ) rawData

                    -- ASIGNAMOS A LA UI
                    OUTER APPLY (
                        SELECT
                            UI_CurrentRent = ISNULL((
                                SELECT TOP 1 rah.amount
                                FROM rental_amount_history rah
                                WHERE rah.rental_id = r.rental_id
                                  AND nextPayment.NextPaymentDay IS NOT NULL
                                  AND rah.start_date < DATEADD(month, 1, DATEFROMPARTS(YEAR(nextPayment.NextPaymentDay), MONTH(nextPayment.NextPaymentDay), 1))
                                  AND (rah.end_date IS NULL OR rah.end_date >= DATEFROMPARTS(YEAR(nextPayment.NextPaymentDay), MONTH(nextPayment.NextPaymentDay), 1))
                                ORDER BY rah.start_date DESC, rah.rental_amount_history_id DESC
                            ), ISNULL(cr.CurrentRent, 0)),
                            UI_InterestAmount = rawData.Raw_Interest,
                            UI_Balance = COALESCE(-(db.PrevBalDB + db.IntsDB + db.RentDB - db.PaidDB - db.AdvPayDB), -latest_cmb.NetBalance, 0),
                            UI_PreviousBalance = COALESCE(dbo.GetPaymentCollectionPreviousBalance(r.rental_id), CASE
                                WHEN db.Id IS NULL AND latest_cmb.NetBalance < 0 THEN -latest_cmb.NetBalance
                                WHEN ISNULL(db.AdvPayDB, 0) > 0 AND ISNULL(db.AdvPayDB, 0) < db.RentDB THEN ISNULL(db.AdvPayDB, 0)
                                ELSE -rawData.Raw_PrevBal
                            END),
                            LastBalanceDate = CASE 
                                WHEN latest_cmb.MonthYearDB IS NOT NULL AND LEN(latest_cmb.MonthYearDB) = 7 THEN
                                    CASE 
                                        WHEN latest_cmb.NetBalance <= 0 THEN 
                                            DATEADD(month, 1, DATEFROMPARTS(CAST(RIGHT(latest_cmb.MonthYearDB, 4) AS INT), CAST(LEFT(latest_cmb.MonthYearDB, 2) AS INT), 1))
                                        ELSE
                                            DATEFROMPARTS(CAST(RIGHT(ISNULL(db.MonthYearDB, latest_cmb.MonthYearDB), 4) AS INT), CAST(LEFT(ISNULL(db.MonthYearDB, latest_cmb.MonthYearDB), 2) AS INT), 1)
                                    END
                                ELSE NULL 
                            END
                    ) step1

                    OUTER APPLY (
                        SELECT 
                            STRING_AGG(loc.identifier, ', ') AS lockers,
                            (
                                SELECT loc2.warehouse_name AS Warehouse,
                                       STRING_AGG(loc2.identifier, ', ') AS Lockers
                                FROM (
                                    SELECT l_curr.identifier, ISNULL(w_curr.name, 'Sin ubicación') AS warehouse_name
                                    FROM lockers l_curr
                                    LEFT JOIN warehouses w_curr ON l_curr.warehouse_id = w_curr.warehouse_id
                                    WHERE r.rental_id IS NOT NULL AND l_curr.rental_id = r.rental_id AND l_curr.active = 1
                                    UNION ALL
                                    SELECT l_rl.identifier, ISNULL(w_rl.name, 'Sin ubicación') AS warehouse_name
                                    FROM rental_lockers rl
                                    INNER JOIN lockers l_rl ON rl.locker_id = l_rl.locker_id
                                    LEFT JOIN warehouses w_rl ON l_rl.warehouse_id = w_rl.warehouse_id
                                    WHERE r.rental_id IS NOT NULL AND rl.rental_id = r.rental_id AND l_rl.active = 1
                                    UNION ALL
                                    SELECT chl.identifier, chl.warehouse_name
                                    FROM ClientHistoricalLockers chl
                                    WHERE chl.client_id = c.client_id
                                      AND c.active = 0
                                ) loc2
                                GROUP BY loc2.warehouse_name
                                FOR JSON PATH
                            ) AS lockers_json
                        FROM (
                            SELECT l_curr.identifier
                            FROM lockers l_curr
                            WHERE r.rental_id IS NOT NULL AND l_curr.rental_id = r.rental_id AND l_curr.active = 1
                            UNION ALL
                            SELECT l_rl.identifier
                            FROM rental_lockers rl
                            INNER JOIN lockers l_rl ON rl.locker_id = l_rl.locker_id
                            WHERE r.rental_id IS NOT NULL AND rl.rental_id = r.rental_id AND l_rl.active = 1
                            UNION ALL
                            SELECT chl.identifier
                            FROM ClientHistoricalLockers chl
                            WHERE chl.client_id = c.client_id
                              AND c.active = 0
                        ) loc
                    ) locker_sub
                    LEFT JOIN ( SELECT r.client_id, MAX(dbo.GetRentalUnpaidMonths(r.rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE())))) as total_months_unpaid FROM rentals r WHERE r.active = 1 GROUP BY r.client_id ) months_unpaid_sub ON c.client_id = months_unpaid_sub.client_id
                    {clientDataWhereClause}
                ),
                FilteredData AS (
                    SELECT * FROM ClientData
                    {finalWhereClause}
                )
                SELECT FilteredData.*, COUNT(*) OVER() AS TotalRows
                FROM FilteredData
                ORDER BY {GetSortColumn(request.SortField).Replace(", PaymentIdentifier", "")} {GetSortDirection(request.SortDirection)}
                OFFSET @Offset ROWS FETCH NEXT @PageSize ROWS ONLY;
            ";

            var dataParameters = new List<SqlParameter>();
            dataParameters.AddRange(filterParameters);
            dataParameters.Add(new SqlParameter("@Offset", (request.PageNumber - 1) * request.PageSize));
            dataParameters.Add(new SqlParameter("@PageSize", request.PageSize));

            DataTable dataTable = await accessDB.GetTableAsync("Clients", fullQuery, dataParameters.ToArray());
            
            int totalCount = dataTable.Rows.Count > 0 ? Convert.ToInt32(dataTable.Rows[0]["TotalRows"]) : 0;

            return (MapDataTableToDto(dataTable), totalCount);
        }

        private string GetSortColumn(string sortField)
        {
            var validSortFields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) 
            {
                { "FullName", "FullName" },
                { "Baulera", "Lockers" },
                { "PreviousBalance", "PreviousBalance" },
                { "InterestAmount", "InterestAmount" },
                { "CurrentRent", "CurrentRent" },
                { "Estado", "Status" },
                { "Balance", "Balance" },
                { "PaymentIdentifier", "PaymentIdentifier" },
                { "NextPaymentDay", "NextPaymentDay" },
                { "DeactivationDate", "DeactivationDate" }
            };
            
            string primarySort = validSortFields.TryGetValue(sortField, out var dbColumn) ? dbColumn : "Id";
            
            if (primarySort == "PaymentIdentifier") return "PaymentIdentifier";
            
            return $"{primarySort}, PaymentIdentifier";
        }

        private string GetSortDirection(string sortDirection)
        {
            return sortDirection.Equals("desc", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC";
        }

        private List<GetTableClientsDto> MapDataTableToDto(DataTable table)
        {
            var clients = new List<GetTableClientsDto>();
            if (table == null) return clients;

            foreach (DataRow row in table.Rows)
            {
                clients.Add(new GetTableClientsDto
                {
                    Id = Convert.ToInt32(row["Id"]),
                    PaymentIdentifier = row["PaymentIdentifier"] != DBNull.Value ? Convert.ToDecimal(row["PaymentIdentifier"]) : null,
                    FullName = row["FullName"]?.ToString() ?? string.Empty,
                    Status = row["Status"]?.ToString() ?? "Pendiente",
                    DepartureStatus = row["DepartureStatus"] != DBNull.Value ? row["DepartureStatus"].ToString() : null,
                    PreviousBalance = row["PreviousBalance"] != DBNull.Value ? Convert.ToDecimal(row["PreviousBalance"]) : 0m,
                    InterestAmount = row["InterestAmount"] != DBNull.Value ? Convert.ToDecimal(row["InterestAmount"]) : 0m,
                    CurrentRent = row["CurrentRent"] != DBNull.Value ? Convert.ToDecimal(row["CurrentRent"]) : 0m,
                    PendingSurcharge = row["PendingSurcharge"] != DBNull.Value ? Convert.ToDecimal(row["PendingSurcharge"]) : 0m,
                    Balance = row["Balance"] != DBNull.Value ? Convert.ToDecimal(row["Balance"]) : 0m,
                    NextPaymentDay = row["NextPaymentDay"] != DBNull.Value ? Convert.ToDateTime(row["NextPaymentDay"]) : null,
                    NeedsNextRentPlanning = row["NeedsNextRentPlanning"] != DBNull.Value && Convert.ToBoolean(row["NeedsNextRentPlanning"]),
                    DeactivationDate = row["DeactivationDate"] != DBNull.Value ? Convert.ToDateTime(row["DeactivationDate"]) : null,
                    Lockers = row["Lockers"] != DBNull.Value ? row["Lockers"].ToString()!.Split(',').ToList() : null,
                    Active = Convert.ToBoolean(row["Active"]),
                    Color = row["Color"] != DBNull.Value ? row["Color"].ToString() : null,
                    Comment = row["Comment"] != DBNull.Value ? row["Comment"].ToString() : null,
                    CommentUpdatedAt = row["CommentUpdatedAt"] != DBNull.Value ? Convert.ToDateTime(row["CommentUpdatedAt"]) : null,
                    IvaCondition = row["IvaCondition"] != DBNull.Value ? row["IvaCondition"].ToString() : null,
                    BillingTypeId = row["BillingTypeId"] != DBNull.Value ? Convert.ToInt32(row["BillingTypeId"]) : null,
                    BillingType = row["BillingType"] != DBNull.Value ? row["BillingType"].ToString() : null,
                    PreferredPaymentMethodId = row["PreferredPaymentMethodId"] != DBNull.Value ? Convert.ToInt32(row["PreferredPaymentMethodId"]) : null,
                    PreferredPaymentMethod = row["PreferredPaymentMethod"] != DBNull.Value ? row["PreferredPaymentMethod"].ToString() : null,
                    WarehouseLockers = row["WarehouseLockersJson"] != DBNull.Value 
                        ? JsonSerializer.Deserialize<List<WarehouseLockerItem>>(row["WarehouseLockersJson"].ToString()!) 
                        : []
                });
            }
            return clients;
        }

        public async Task<List<string>> GetActiveClientNamesAsync()
        {
            var names = new List<string>();
            string query = "SELECT full_name FROM clients WHERE active = 1 ORDER BY full_name";

            DataTable table = await accessDB.GetTableAsync("ClientNames", query);

            foreach (DataRow row in table.Rows)
            {
                names.Add($"{row["full_name"]}");
            }
            return names;
        }

        public async Task<List<string>> SearchActiveClientNamesAsync(string query)
        {
            var names = new List<string>();

            string sqlQuery = @"
                SELECT full_name 
                FROM clients 
                WHERE active = 1 AND 
                    (full_name LIKE @Query)
                ORDER BY full_name
                OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY; 
            ";

            var parameters = new[] { 
                new SqlParameter("@Query", $"%{query}%")
            };

            DataTable table = await accessDB.GetTableAsync("ClientSearch", sqlQuery, parameters);

            foreach (DataRow row in table.Rows)
            {
                names.Add($"{row["full_name"]}");
            }
            return names;
        }

        public async Task<decimal> GetMaxPaymentIdentifierAsync(SqlConnection connection, SqlTransaction transaction)
        {
             string query = "SELECT ISNULL(MAX(payment_identifier), 0.00) FROM clients";
             using var command = new SqlCommand(query, connection, transaction);
             object result = await command.ExecuteScalarAsync() ?? 0.00m;
             return Convert.ToDecimal(result);
        }
        
        public async Task<Client?> GetClientByIdTransactionAsync(int id, SqlConnection connection, SqlTransaction transaction)
        {
            string query = "SELECT * FROM clients WHERE client_id = @client_id";
            SqlParameter[] parameters = [new SqlParameter("@client_id", SqlDbType.Int) { Value = id }];

            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.AddRange(parameters);
                using (var reader = await command.ExecuteReaderAsync())
                {
                    if (await reader.ReadAsync())
                    {
                        return new Client
                        {
                            Id = Convert.ToInt32(reader["client_id"]),
                            PaymentIdentifier = reader["payment_identifier"] != DBNull.Value ? Convert.ToDecimal(reader["payment_identifier"]) : null,
                            FullName = reader["full_name"].ToString() ?? "",
                            RegistrationDate = Convert.ToDateTime(reader["registration_date"]),
                            Notes = reader["notes"] != DBNull.Value ? reader["notes"].ToString() : null,
                            Dni = reader["dni"] != DBNull.Value ? reader["dni"].ToString() : null,
                            Cuit = reader["cuit"] != DBNull.Value ? reader["cuit"].ToString() : null,
                            PreferredPaymentMethodId = reader["preferred_payment_method_id"] != DBNull.Value ? Convert.ToInt32(reader["preferred_payment_method_id"]) : null,
                            IvaCondition = reader["iva_condition"] != DBNull.Value ? reader["iva_condition"].ToString() : null,
                            Active = Convert.ToBoolean(reader["active"]),
                            BillingTypeId = reader["billing_type_id"] != DBNull.Value ? Convert.ToInt32(reader["billing_type_id"]) : null,
                            IncreaseFrequencyMonths = Convert.ToInt32(reader["increase_frequency_months"]),
                            IsSixMonthPromotion = reader["is_six_month_promotion"] != DBNull.Value && Convert.ToBoolean(reader["is_six_month_promotion"]),
                            InitialAmount = reader["initial_amount"] != DBNull.Value ? Convert.ToDecimal(reader["initial_amount"]) : null,
                            ReceiveCommunications = reader["receive_communications"] != DBNull.Value && Convert.ToBoolean(reader["receive_communications"]),
                            Color = reader["color"] != DBNull.Value ? reader["color"].ToString() : null,
                            Comment = reader["comment"] != DBNull.Value ? reader["comment"].ToString() : null,
                            CommentUpdatedAt = reader["comment_updated_at"] != DBNull.Value ? Convert.ToDateTime(reader["comment_updated_at"]) : null
                        };
                    }
                }
            }
            return null;
        }

        public async Task<bool> ExistsByDniAsync(string dni, int excludeClientId, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE dni = @dni AND client_id != @excludeClientId AND active = 1";
            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.Add(new SqlParameter("@dni", SqlDbType.VarChar) { Value = dni });
                command.Parameters.Add(new SqlParameter("@excludeClientId", SqlDbType.Int) { Value = excludeClientId });
                object result = await command.ExecuteScalarAsync();
                return (result != null && result != DBNull.Value) && Convert.ToInt32(result) > 0;
            }
        }

        public async Task<bool> ExistsByCuitAsync(string cuit, int excludeClientId, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE cuit = @cuit AND client_id != @excludeClientId AND active = 1";
            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.Add(new SqlParameter("@cuit", SqlDbType.VarChar) { Value = cuit });
                command.Parameters.Add(new SqlParameter("@excludeClientId", SqlDbType.Int) { Value = excludeClientId });
                object result = await command.ExecuteScalarAsync();
                return (result != null && result != DBNull.Value) ? Convert.ToInt32(result) > 0 : false;
            }
        }

        public async Task<bool> ExistsByPaymentIdentifierAsync(decimal paymentIdentifier, int excludeClientId, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE payment_identifier = @paymentIdentifier AND client_id != @excludeClientId AND active = 1";
            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.Add(new SqlParameter("@paymentIdentifier", SqlDbType.Decimal) { Value = paymentIdentifier });
                command.Parameters.Add(new SqlParameter("@excludeClientId", SqlDbType.Int) { Value = excludeClientId });
                object result = await command.ExecuteScalarAsync();
                return (result != null && result != DBNull.Value) ? Convert.ToInt32(result) > 0 : false;
            }
        }

        public async Task<bool> ExistsByFullNameAsync(string fullName, int excludeClientId, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = "SELECT COUNT(1) FROM clients WHERE full_name = @fullName AND client_id != @excludeClientId AND active = 1";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@fullName", SqlDbType.VarChar) { Value = fullName });
            command.Parameters.Add(new SqlParameter("@excludeClientId", SqlDbType.Int) { Value = excludeClientId });
            int count = (int)await command.ExecuteScalarAsync();
            return count > 0;
        }

        public async Task<bool> UpdateClientTransactionAsync(Client client, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                UPDATE clients SET
                    payment_identifier = @payment_identifier,
                    full_name = @full_name,
                    registration_date = @registration_date,
                    dni = @dni,
                    cuit = @cuit,
                    preferred_payment_method_id = @preferred_payment_method_id,
                    iva_condition = @iva_condition,
                    notes = @notes,
                    billing_type_id = @billing_type_id,
                    increase_frequency_months = @increase_frequency_months,
                    is_six_month_promotion = @is_six_month_promotion,
                    initial_amount = @initial_amount,
                    receive_communications = @ReceiveCommunications
                    
                WHERE client_id = @client_id";

            SqlParameter[] parameters =
            [
                new("@payment_identifier", SqlDbType.Decimal) { Precision = 10, Scale = 2, Value = (object?)client.PaymentIdentifier ?? DBNull.Value },
                new("@full_name", SqlDbType.VarChar) { Value = (object?)client.FullName?.Trim() ?? DBNull.Value },
                new("@registration_date", SqlDbType.DateTime) { Value = client.RegistrationDate },
                new("@dni", SqlDbType.VarChar) { Value = (object?)client.Dni?.Trim() ?? DBNull.Value },
                new("@cuit", SqlDbType.VarChar) { Value = (object?)client.Cuit?.Trim() ?? DBNull.Value },
                new("@preferred_payment_method_id", SqlDbType.Int) { Value = (object?)client.PreferredPaymentMethodId ?? DBNull.Value },
                new("@iva_condition", SqlDbType.VarChar) { Value = (object?)client.IvaCondition?.Trim() ?? DBNull.Value },
                new("@notes", SqlDbType.VarChar) { Value = (object?)client.Notes?.Trim() ?? DBNull.Value },
                new("@billing_type_id", SqlDbType.Int) { Value = (object?)client.BillingTypeId ?? DBNull.Value },
                new("@increase_frequency_months", SqlDbType.Int) { Value = client.IncreaseFrequencyMonths },
                new("@is_six_month_promotion", SqlDbType.Bit) { Value = client.IsSixMonthPromotion },
                new("@initial_amount", SqlDbType.Decimal) { Precision = 10, Scale = 2, Value = (object?)client.InitialAmount ?? DBNull.Value },
                new("@client_id", SqlDbType.Int) { Value = client.Id },
                new("@ReceiveCommunications", SqlDbType.Bit) { Value = client.ReceiveCommunications }
            ];

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.AddRange(parameters);
            int rowsAffected = await command.ExecuteNonQueryAsync();
            return rowsAffected > 0;
        }

        public async Task<bool> ReactivateClientTransactionAsync(int clientId, decimal newPaymentIdentifier, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                UPDATE clients 
                SET active = 1, 
                    payment_identifier = @newPaymentIdentifier 
                WHERE client_id = @clientId";

            SqlParameter[] parameters =
            [
                new ("@clientId", SqlDbType.Int) { Value = clientId },
                new ("@newPaymentIdentifier", SqlDbType.Decimal) { Value = newPaymentIdentifier }
            ];

            using (var command = new SqlCommand(query, connection, transaction))
            {
                command.Parameters.AddRange(parameters);
                int rowsAffected = await command.ExecuteNonQueryAsync();
                return rowsAffected > 0;
            }
        }

        public async Task<List<ClientLockerHistory>> GetClientLockerHistoryAsync(int clientId)
        {
            var list = new List<ClientLockerHistory>();
            
            string query = @"
                WITH LockerTimeline AS (
                    SELECT
                        h.history_id AS item_id,
                        CAST('locker' AS varchar(20)) AS record_type,
                        l.identifier AS locker_identifier,
                        w.name AS warehouse_name,
                        lt.name AS locker_type,
                        CAST(NULL AS int) AS quantity,
                        CAST(NULL AS decimal(10, 2)) AS requested_m3,
                        h.start_date,
                        h.end_date,
                        h.notes,
                        1 AS type_order
                    FROM client_locker_history h
                    INNER JOIN lockers l ON h.locker_id = l.locker_id
                    INNER JOIN warehouses w ON l.warehouse_id = w.warehouse_id
                    LEFT JOIN locker_types lt ON l.locker_type_id = lt.locker_type_id
                    WHERE h.client_id = @ClientId

                    UNION ALL

                    SELECT
                        rsr.request_id AS item_id,
                        CAST('spaceRequest' AS varchar(20)) AS record_type,
                        CAST(NULL AS varchar(255)) AS locker_identifier,
                        w.name AS warehouse_name,
                        CAST(NULL AS varchar(255)) AS locker_type,
                        rsr.quantity,
                        rsr.m3 AS requested_m3,
                        r.start_date,
                        COALESCE(rsr.removed_at, r.end_date) AS end_date,
                        rsr.comment AS notes,
                        0 AS type_order
                    FROM rental_space_requests rsr
                    INNER JOIN rentals r ON rsr.rental_id = r.rental_id
                    INNER JOIN warehouses w ON rsr.warehouse_id = w.warehouse_id
                    WHERE r.client_id = @ClientId
                )
                SELECT
                    item_id,
                    record_type,
                    locker_identifier,
                    warehouse_name,
                    locker_type,
                    quantity,
                    requested_m3,
                    start_date,
                    end_date,
                    notes
                FROM LockerTimeline
                ORDER BY start_date ASC, type_order ASC, item_id ASC;";

            var dt = await accessDB.GetTableAsync("LockerHistory", query, new[] {
                new SqlParameter("@ClientId", clientId)
            });

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new ClientLockerHistory
                {
                    Id = Convert.ToInt32(row["item_id"]),
                    RecordType = row["record_type"]?.ToString() ?? "locker",
                    LockerIdentifier = row["locker_identifier"] != DBNull.Value ? row["locker_identifier"].ToString() ?? string.Empty : string.Empty,
                    WarehouseName = row["warehouse_name"]?.ToString() ?? string.Empty,
                    LockerType = row["locker_type"] != DBNull.Value ? row["locker_type"].ToString() : "N/A",
                    Quantity = row["quantity"] != DBNull.Value ? Convert.ToInt32(row["quantity"]) : null,
                    RequestedM3 = row["requested_m3"] != DBNull.Value ? Convert.ToDecimal(row["requested_m3"]) : null,
                    StartDate = Convert.ToDateTime(row["start_date"]),
                    EndDate = row["end_date"] != DBNull.Value ? Convert.ToDateTime(row["end_date"]) : null,
                    Notes = row["notes"] != DBNull.Value ? row["notes"].ToString() : null
                });
            }
            return list;
        }

        public async Task DeleteLockerHistoryAsync(int clientId, int historyId)
        {
            string query = "DELETE FROM client_locker_history WHERE history_id = @HistoryId AND client_id = @ClientId";
            using SqlConnection connection = accessDB.GetConnectionClose();
            await connection.OpenAsync();
            using SqlCommand cmd = new SqlCommand(query, connection);
            cmd.Parameters.AddWithValue("@HistoryId", historyId);
            cmd.Parameters.AddWithValue("@ClientId", clientId);
            int rows = await cmd.ExecuteNonQueryAsync();
            if (rows == 0)
                throw new InvalidOperationException("No se encontró el historial o no pertenece a este cliente.");
        }

        public async Task CloseLockerHistoryTransactionAsync(int clientId, List<int> lockerIds, SqlConnection connection, SqlTransaction transaction)
        {
            if (lockerIds == null || lockerIds.Count == 0) return;

            string ids = string.Join(",", lockerIds);
            string query = $@"
                UPDATE client_locker_history 
                SET end_date = DATEADD(hour, -3, GETUTCDATE())
                WHERE client_id = @ClientId AND locker_id IN ({ids}) AND end_date IS NULL";

            using (var cmd = new SqlCommand(query, connection, transaction))
            {
                cmd.Parameters.AddWithValue("@ClientId", clientId);
                await cmd.ExecuteNonQueryAsync();
            }
        }

        public async Task OpenLockerHistoryTransactionAsync(int clientId, List<int> lockerIds, SqlConnection connection, SqlTransaction transaction)
        {
            if (lockerIds == null || lockerIds.Count == 0) return;

            foreach (var lockerId in lockerIds.Distinct().OrderBy(id => id))
            {
                string query = @"
                    IF NOT EXISTS (
                        SELECT 1 FROM client_locker_history WITH (UPDLOCK, HOLDLOCK)
                        WHERE client_id = @ClientId AND locker_id = @LockerId AND end_date IS NULL
                    )
                        INSERT INTO client_locker_history (client_id, locker_id, start_date)
                        VALUES (@ClientId, @LockerId, DATEADD(hour, -3, GETUTCDATE()));
                    EXEC dbo.MergeClientLockerHistory30Days @ClientId, @LockerId;";

                using (var cmd = new SqlCommand(query, connection, transaction))
                {
                    cmd.Parameters.AddWithValue("@ClientId", clientId);
                    cmd.Parameters.AddWithValue("@LockerId", lockerId);
                    await cmd.ExecuteNonQueryAsync();
                }
            }
        }

        public async Task<bool> UpdateClientColorAsync(int clientId, string? color)
        {
            string query = "UPDATE clients SET color = @Color WHERE client_id = @Id";
            SqlParameter[] parameters = [
                new SqlParameter("@Color", SqlDbType.VarChar) { Value = (object?)color ?? DBNull.Value },
                new SqlParameter("@Id", SqlDbType.Int) { Value = clientId }
            ];
            return await accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> UpdateClientCommentAsync(int clientId, string? comment)
        {
            string query = "UPDATE clients SET comment = @Comment, comment_updated_at = GETDATE() WHERE client_id = @Id";
            SqlParameter[] parameters = [
                new SqlParameter("@Comment", SqlDbType.NVarChar) { Value = (object?)comment ?? DBNull.Value },
                new SqlParameter("@Id", SqlDbType.Int) { Value = clientId }
            ];
            return await accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> UpdateClientNotesAsync(int clientId, string? notes)
        {
            string query = "UPDATE clients SET notes = @Notes WHERE client_id = @Id";
            SqlParameter[] parameters = [
                new SqlParameter("@Notes", SqlDbType.NVarChar) { Value = (object?)notes ?? DBNull.Value },
                new SqlParameter("@Id", SqlDbType.Int) { Value = clientId }
            ];
            return await accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> SoftDeleteClientAsync(int clientId)
        {
            string query = "UPDATE clients SET is_deleted = 1 WHERE client_id = @Id";
            SqlParameter[] parameters = [
                new SqlParameter("@Id", SqlDbType.Int) { Value = clientId }
            ];
            return await accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }
    }
}
