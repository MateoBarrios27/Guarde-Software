using GuardeSoftwareAPI.Dtos.Cash;
using Microsoft.Data.SqlClient;
using System.Data;

namespace GuardeSoftwareAPI.Dao
{
    public class CashDao
    {
        private readonly AccessDB _accessDB;

        public CashDao(AccessDB accessDB)
        {
            _accessDB = accessDB;
        }

        #region 1. Items de Caja (Tabla Manual)

        // Celdas cargadas en dólares (usd_* con valor): su monto en pesos (amount_*) es
        // usd * cotización del mes. Se recalcula para el mes @Month/@Year y los siguientes,
        // cada uno con su propia cotización; un mes sin cotización usa la de @Month/@Year.
        // Es idempotente. Los totales y resúmenes siguen leyendo amount_* en pesos.
        private const string RecomputeUsdAmountsSql = @"
                DECLARE @UsdBaseRate DECIMAL(18,2) = ISNULL(NULLIF((SELECT TOP 1 usd_exchange_rate FROM monthly_cash_settings WHERE month = @Month AND year = @Year), 0), 1);

                UPDATE cfi
                SET amount_depo = CASE WHEN cfi.usd_depo IS NULL THEN cfi.amount_depo ELSE ROUND(cfi.usd_depo * r.rate, 2) END,
                    amount_casa = CASE WHEN cfi.usd_casa IS NULL THEN cfi.amount_casa ELSE ROUND(cfi.usd_casa * r.rate, 2) END,
                    amount_retiros = CASE WHEN cfi.usd_retiros IS NULL THEN cfi.amount_retiros ELSE ROUND(cfi.usd_retiros * r.rate, 2) END,
                    amount_iaia = CASE WHEN cfi.usd_iaia IS NULL THEN cfi.amount_iaia ELSE ROUND(cfi.usd_iaia * r.rate, 2) END
                FROM cash_flow_items cfi
                CROSS APPLY (
                    SELECT ISNULL(NULLIF((SELECT TOP 1 s.usd_exchange_rate FROM monthly_cash_settings s WHERE s.month = cfi.month AND s.year = cfi.year), 0), @UsdBaseRate) AS rate
                ) r
                WHERE (cfi.year > @Year OR (cfi.year = @Year AND cfi.month >= @Month))
                AND (cfi.usd_depo IS NOT NULL OR cfi.usd_casa IS NOT NULL OR cfi.usd_retiros IS NOT NULL OR cfi.usd_iaia IS NOT NULL);";

        private static SqlParameter UsdParameter(string name, decimal? value) =>
            new SqlParameter(name, SqlDbType.Decimal) { Precision = 18, Scale = 2, Value = (object?)value ?? DBNull.Value };

        private static decimal? ReadNullableDecimal(DataRow row, string column) =>
            row[column] != DBNull.Value ? Convert.ToDecimal(row[column]) : null;

        public async Task<List<CashFlowItemDto>> GetItemsAsync(int month, int year)
        {
            var list = new List<CashFlowItemDto>();
            string query = @"
                SELECT cfi.item_id, cfi.movement_date, cfi.description, cfi.comment, cfi.comment_updated_at, cfi.amount_depo, cfi.amount_casa, cfi.is_paid, cfi.amount_retiros, cfi.amount_extras, cfi.amount_iaia, cfi.usd_depo, cfi.usd_casa, cfi.usd_retiros, cfi.usd_iaia, cfi.display_order, cfi.replication_state, cfi.color,
                       ISNULL(adv.advance_count, 0) AS advance_count,
                       ISNULL(adv.total_advances, 0) AS total_advances
                FROM cash_flow_items cfi
                LEFT JOIN (
                    SELECT item_id, COUNT(*) AS advance_count, SUM(amount) AS total_advances
                    FROM cash_flow_item_advances
                    GROUP BY item_id
                ) adv ON cfi.item_id = adv.item_id
                WHERE cfi.month = @Month AND cfi.year = @Year
                ORDER BY cfi.display_order ASC, cfi.movement_date ASC";

            var parameters = new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            };

            var dt = await _accessDB.GetTableAsync("CashFlowItems", query, parameters);

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new CashFlowItemDto
                {
                    Id = Convert.ToInt32(row["item_id"]),
                    Date = row["movement_date"] != DBNull.Value ? Convert.ToDateTime(row["movement_date"]) : null,
                    Description = row["description"].ToString(),
                    Comment = row["comment"] != DBNull.Value ? row["comment"].ToString() : null,
                    CommentUpdatedAt = row["comment_updated_at"] != DBNull.Value ? Convert.ToDateTime(row["comment_updated_at"]) : null,
                    Depo = Convert.ToDecimal(row["amount_depo"]),
                    Casa = Convert.ToDecimal(row["amount_casa"]),
                    IsPaid = Convert.ToBoolean(row["is_paid"]),
                    Retiros = Convert.ToDecimal(row["amount_retiros"]),
                    Extras = Convert.ToDecimal(row["amount_extras"]),
                    Iaia = Convert.ToDecimal(row["amount_iaia"]),
                    UsdDepo = ReadNullableDecimal(row, "usd_depo"),
                    UsdCasa = ReadNullableDecimal(row, "usd_casa"),
                    UsdRetiros = ReadNullableDecimal(row, "usd_retiros"),
                    UsdIaia = ReadNullableDecimal(row, "usd_iaia"),
                    DisplayOrder = row["display_order"] != DBNull.Value ? Convert.ToInt32(row["display_order"]) : 0,
                    ReplicationState = row["replication_state"] != DBNull.Value ? Convert.ToInt32(row["replication_state"]) : 0,
                    Color = row["color"] != DBNull.Value ? row["color"].ToString() : null,
                    HasAdvances = Convert.ToInt32(row["advance_count"]) > 0,
                    TotalAdvances = Convert.ToDecimal(row["total_advances"])
                });
            }
            return list;
        }

        public async Task<int> UpsertItemAsync(CashFlowItemDto item, int month, int year)
        {
            string query = "";
            
            if (item.Id == null || item.Id == 0)
            {
                query = @"
                    DECLARE @InsertedId TABLE (Id INT);
                    DECLARE @NewDisplayOrder INT;

                    IF @DisplayOrder > 0
                        SET @NewDisplayOrder = @DisplayOrder;
                    ELSE
                        SELECT @NewDisplayOrder = ISNULL(MAX(display_order), 0) + 1 FROM cash_flow_items;

                    INSERT INTO cash_flow_items (month, year, movement_date, description, comment, comment_updated_at, amount_depo, amount_casa, amount_iaia, is_paid, amount_retiros, amount_extras, display_order, replication_state, color, usd_depo, usd_casa, usd_retiros, usd_iaia)
                    OUTPUT INSERTED.item_id INTO @InsertedId
                    VALUES (@Month, @Year, @Date, @Desc, @Comment, CASE WHEN @Comment IS NOT NULL THEN GETDATE() ELSE NULL END, @Depo, @Casa, @Iaia, @IsPaid, @Retiros, @Extras, @NewDisplayOrder, @RepState, @color, @UsdDepo, @UsdCasa, @UsdRetiros, @UsdIaia);

                    IF @RepState IN (1, 2)
                    BEGIN
                        UPDATE cash_flow_items
                        SET comment = @Comment,
                            replication_state = @RepState,
                            color = @color, -- Mantenemos el color sincronizado
                            movement_date = CASE WHEN @RepState = 2 THEN CASE WHEN @Date IS NULL THEN NULL ELSE DATEFROMPARTS(year, month, CASE WHEN DAY(@Date) > DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) THEN DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) ELSE DAY(@Date) END) END ELSE NULL END,
                            amount_depo = CASE WHEN @RepState = 2 THEN @Depo ELSE 0 END,
                            amount_casa = CASE WHEN @RepState = 2 THEN @Casa ELSE 0 END,
                            amount_iaia = CASE WHEN @RepState = 2 THEN @Iaia ELSE 0 END,
                            amount_retiros = CASE WHEN @RepState = 2 THEN @Retiros ELSE 0 END,
                            amount_extras = CASE WHEN @RepState = 2 THEN @Extras ELSE 0 END,
                            usd_depo = CASE WHEN @RepState = 2 THEN @UsdDepo ELSE NULL END,
                            usd_casa = CASE WHEN @RepState = 2 THEN @UsdCasa ELSE NULL END,
                            usd_retiros = CASE WHEN @RepState = 2 THEN @UsdRetiros ELSE NULL END,
                            usd_iaia = CASE WHEN @RepState = 2 THEN @UsdIaia ELSE NULL END
                        WHERE description = @Desc
                        AND (year > @Year OR (year = @Year AND month > @Month));

                        INSERT INTO cash_flow_items (month, year, movement_date, description, comment, amount_depo, amount_casa, amount_iaia, is_paid, amount_retiros, amount_extras, display_order, replication_state, color, usd_depo, usd_casa, usd_retiros, usd_iaia)
                        SELECT DISTINCT 
                            month, 
                            year, 
                            CASE WHEN @RepState = 2 THEN CASE WHEN @Date IS NULL THEN NULL ELSE DATEFROMPARTS(year, month, CASE WHEN DAY(@Date) > DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) THEN DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) ELSE DAY(@Date) END) END ELSE NULL END,
                            @Desc, 
                            @Comment, 
                            CASE WHEN @RepState = 2 THEN @Depo ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Casa ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Iaia ELSE 0 END,
                            0, -- is_paid independiente para cada mes
                            CASE WHEN @RepState = 2 THEN @Retiros ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Extras ELSE 0 END, 
                            @NewDisplayOrder, 
                            @RepState,
                            @color, -- ¡ACA ESTABA EL ERROR! Faltaba inyectar el color en el SELECT
                            CASE WHEN @RepState = 2 THEN @UsdDepo ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdCasa ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdRetiros ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdIaia ELSE NULL END
                        FROM cash_flow_items
                        WHERE (year > @Year OR (year = @Year AND month > @Month))
                        AND NOT EXISTS (SELECT 1 FROM cash_flow_items c2 WHERE c2.description = @Desc AND c2.month = cash_flow_items.month AND c2.year = cash_flow_items.year);
                    END

                    " + RecomputeUsdAmountsSql + @"

                    SELECT Id FROM @InsertedId;";
            }
            else
            {
                query = @"
                    DECLARE @CurrentDisplayOrder INT;
                    DECLARE @OldDesc NVARCHAR(255);
                    
                    SELECT @CurrentDisplayOrder = display_order, @OldDesc = description 
                    FROM cash_flow_items 
                    WHERE item_id = @Id;

                    UPDATE cash_flow_items 
                    SET movement_date = @Date, description = @Desc, comment = @Comment, comment_updated_at = CASE WHEN ISNULL(comment, '') <> ISNULL(@Comment, '') THEN GETDATE() ELSE comment_updated_at END, amount_depo = @Depo, amount_casa = @Casa, amount_iaia = @Iaia, is_paid = @IsPaid, amount_retiros = @Retiros, amount_extras = @Extras, replication_state = @RepState, color = @color, usd_depo = @UsdDepo, usd_casa = @UsdCasa, usd_retiros = @UsdRetiros, usd_iaia = @UsdIaia
                    WHERE item_id = @Id;

                    IF @RepState IN (1, 2)
                    BEGIN
                        UPDATE cash_flow_items
                        SET description = @Desc,
                            comment = @Comment,
                            replication_state = @RepState,
                            color = @color, -- Mantenemos el color sincronizado
                            movement_date = CASE WHEN @RepState = 2 THEN CASE WHEN @Date IS NULL THEN NULL ELSE DATEFROMPARTS(year, month, CASE WHEN DAY(@Date) > DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) THEN DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) ELSE DAY(@Date) END) END ELSE NULL END,
                            amount_depo = CASE WHEN @RepState = 2 THEN @Depo ELSE 0 END,
                            amount_casa = CASE WHEN @RepState = 2 THEN @Casa ELSE 0 END,
                            amount_iaia = CASE WHEN @RepState = 2 THEN @Iaia ELSE 0 END,
                            amount_retiros = CASE WHEN @RepState = 2 THEN @Retiros ELSE 0 END,
                            amount_extras = CASE WHEN @RepState = 2 THEN @Extras ELSE 0 END,
                            usd_depo = CASE WHEN @RepState = 2 THEN @UsdDepo ELSE NULL END,
                            usd_casa = CASE WHEN @RepState = 2 THEN @UsdCasa ELSE NULL END,
                            usd_retiros = CASE WHEN @RepState = 2 THEN @UsdRetiros ELSE NULL END,
                            usd_iaia = CASE WHEN @RepState = 2 THEN @UsdIaia ELSE NULL END
                        WHERE description = @OldDesc
                        AND (year > @Year OR (year = @Year AND month > @Month));

                        INSERT INTO cash_flow_items (month, year, movement_date, description, comment, amount_depo, amount_casa, amount_iaia, is_paid, amount_retiros, amount_extras, display_order, replication_state, color, usd_depo, usd_casa, usd_retiros, usd_iaia)
                        SELECT DISTINCT 
                            month, 
                            year, 
                            CASE WHEN @RepState = 2 THEN CASE WHEN @Date IS NULL THEN NULL ELSE DATEFROMPARTS(year, month, CASE WHEN DAY(@Date) > DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) THEN DAY(EOMONTH(DATEFROMPARTS(year, month, 1))) ELSE DAY(@Date) END) END ELSE NULL END,
                            @Desc, 
                            @Comment, 
                            CASE WHEN @RepState = 2 THEN @Depo ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Casa ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Iaia ELSE 0 END,
                            0, -- is_paid independiente para cada mes
                            CASE WHEN @RepState = 2 THEN @Retiros ELSE 0 END, 
                            CASE WHEN @RepState = 2 THEN @Extras ELSE 0 END, 
                            @CurrentDisplayOrder, 
                            @RepState,
                            @color, -- Faltaba inyectar el color también en la actualización
                            CASE WHEN @RepState = 2 THEN @UsdDepo ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdCasa ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdRetiros ELSE NULL END,
                            CASE WHEN @RepState = 2 THEN @UsdIaia ELSE NULL END
                        FROM cash_flow_items
                        WHERE (year > @Year OR (year = @Year AND month > @Month))
                        AND NOT EXISTS (SELECT 1 FROM cash_flow_items c2 WHERE c2.description = @Desc AND c2.month = cash_flow_items.month AND c2.year = cash_flow_items.year);
                    END
                    ELSE IF @RepState = 0
                    BEGIN
                        DELETE FROM cash_flow_items 
                        WHERE description = @OldDesc 
                        AND (year > @Year OR (year = @Year AND month > @Month));
                    END

                    " + RecomputeUsdAmountsSql + @"

                    SELECT @Id;";
            }

            var parameters = new[] {
                new SqlParameter("@Id", item.Id),
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year),
                new SqlParameter("@Date", (object?)item.Date ?? DBNull.Value),
                new SqlParameter("@Desc", item.Description ?? ""),
                new SqlParameter("@Comment", (object?)item.Comment ?? DBNull.Value),
                new SqlParameter("@Depo", item.Depo),
                new SqlParameter("@Casa", item.Casa),
                new SqlParameter("@IsPaid", item.IsPaid),
                new SqlParameter("@Retiros", item.Retiros),
                new SqlParameter("@Extras", item.Extras),
                new SqlParameter("@Iaia", item.Iaia),
                new SqlParameter("@RepState", item.ReplicationState) ,
                new SqlParameter("@color", SqlDbType.VarChar, 10) { Value = (object?)item.Color ?? DBNull.Value },
                new SqlParameter("@DisplayOrder", item.DisplayOrder),
                UsdParameter("@UsdDepo", item.UsdDepo),
                UsdParameter("@UsdCasa", item.UsdCasa),
                UsdParameter("@UsdRetiros", item.UsdRetiros),
                UsdParameter("@UsdIaia", item.UsdIaia)
            };


            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToInt32(result);
        }

        public async Task DeleteItemAsync(int id)
        {
            string query = @"
                DECLARE @Desc NVARCHAR(255);
                DECLARE @ItemMonth INT;
                DECLARE @ItemYear INT;

                SELECT @Desc = description, @ItemMonth = month, @ItemYear = year 
                FROM cash_flow_items 
                WHERE item_id = @Id;

                DELETE FROM cash_flow_items WHERE item_id = @Id;

                IF (@ItemYear > YEAR(GETDATE()) OR (@ItemYear = YEAR(GETDATE()) AND @ItemMonth >= MONTH(GETDATE())))
                BEGIN
                    DELETE FROM cash_flow_items 
                    WHERE description = @Desc 
                    AND (year > @ItemYear OR (year = @ItemYear AND month > @ItemMonth))
                END";

            await _accessDB.ExecuteCommandAsync(query, [new SqlParameter("@Id", id)]);
        }

        #endregion

        #region 2. Cuentas Financieras

        public async Task<List<FinancialAccountDto>> GetAccountsAsync(int month, int year)
        {
            var list = new List<FinancialAccountDto>();
            string query = @"
                SELECT account_id, name, type, current_balance, currency, display_order, color, comment, comment_updated_at
                FROM financial_accounts
                WHERE month = @Month AND year = @Year
                ORDER BY display_order ASC, name ASC";

            var parameters = new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            };

            var dt = await _accessDB.GetTableAsync("Accounts", query, parameters);

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new FinancialAccountDto
                {
                    Id = Convert.ToInt32(row["account_id"]),
                    Name = row["name"].ToString(),
                    Type = row["type"].ToString(),
                    Currency = row["currency"].ToString(),
                    Balance = Convert.ToDecimal(row["current_balance"]),
                    Color = row["color"] != DBNull.Value ? row["color"].ToString() : null,
                    Comment = row["comment"] != DBNull.Value ? row["comment"].ToString() : null,
                    CommentUpdatedAt = row["comment_updated_at"] != DBNull.Value ? Convert.ToDateTime(row["comment_updated_at"]) : null,
                });
            }
            return list;
        }

        /// <summary>
        /// Guarda la nota de una cuenta. La nota pertenece a la fila del mes (igual que el comentario de un movimiento) y
        /// se copia al mes siguiente cuando éste se genera; no pisa las filas de otros meses. La fecha de modificación
        /// sólo cambia si el texto cambió. Found = false si la cuenta no existe; UpdatedAt es null si la cuenta nunca
        /// tuvo una nota.
        /// </summary>
        public async Task<(bool Found, DateTime? UpdatedAt)> UpdateAccountCommentAsync(int id, string? comment)
        {
            string query = @"
                UPDATE financial_accounts
                SET comment = @Comment,
                    comment_updated_at = CASE WHEN ISNULL(comment, '') <> ISNULL(@Comment, '') THEN GETDATE() ELSE comment_updated_at END
                WHERE account_id = @Id;

                IF @@ROWCOUNT = 0
                    SELECT CAST(0 AS BIT) AS found, CAST(NULL AS DATETIME) AS updated_at;
                ELSE
                    SELECT CAST(1 AS BIT) AS found, comment_updated_at AS updated_at FROM financial_accounts WHERE account_id = @Id;";

            var parameters = new[] {
                new SqlParameter("@Id", id),
                new SqlParameter("@Comment", SqlDbType.NVarChar, -1) { Value = string.IsNullOrWhiteSpace(comment) ? DBNull.Value : comment.Trim() }
            };

            var dt = await _accessDB.GetTableAsync("AccountComment", query, parameters);
            if (dt.Rows.Count == 0 || !Convert.ToBoolean(dt.Rows[0]["found"])) return (false, null);

            var updated = dt.Rows[0]["updated_at"];
            return (true, updated != DBNull.Value ? Convert.ToDateTime(updated) : null);
        }

        /// <summary>
        /// SQL que agrega una fila al historial de saldos con las variables de la consulta que lo incluye
        /// (@HistAccountId, @AccName, @AccCurrency, @AccMonth, @AccYear, @Previous, @NewBal) y los parámetros
        /// @Source, @ActorUserId y @ActorName. Sólo escribe si el saldo cambió y la migración
        /// Update_Add_FinancialAccountBalanceHistory.sql ya corrió (si no, la cuenta se guarda igual).
        /// </summary>
        private const string InsertBalanceHistorySql = @"
                IF @AccName IS NOT NULL AND @Previous <> @NewBal
                   AND OBJECT_ID(N'dbo.financial_account_balance_history', N'U') IS NOT NULL
                BEGIN
                    INSERT INTO dbo.financial_account_balance_history
                        (account_id, account_name, currency, month, year, previous_balance, new_balance, change_source, user_id, user_display_name)
                    VALUES
                        (@HistAccountId, @AccName, ISNULL(NULLIF(@AccCurrency, ''), 'ARS'), @AccMonth, @AccYear, @Previous, @NewBal, @Source, @ActorUserId, @ActorName);
                END";

        private static SqlParameter[] ActorParameters(BalanceChangeActor? actor, string source) => new[]
        {
            new SqlParameter("@Source", SqlDbType.VarChar, 20) { Value = source },
            new SqlParameter("@ActorUserId", SqlDbType.Int) { Value = actor?.UserId is int userId ? userId : DBNull.Value },
            new SqlParameter("@ActorName", SqlDbType.NVarChar, 200) { Value = string.IsNullOrWhiteSpace(actor?.DisplayName) ? DBNull.Value : actor!.DisplayName!.Trim() }
        };

        /// <summary>
        /// Cambia el saldo de la cuenta (y lo propaga a los meses siguientes, como siempre) y deja el cambio en el
        /// historial, todo en una transacción. El saldo anterior se captura en el propio UPDATE (sin bloqueos extra).
        /// </summary>
        public async Task UpdateAccountBalanceAsync(int id, decimal balance, BalanceChangeActor? actor = null, string source = BalanceChangeSources.Edit)
        {
            string query = @"
                SET XACT_ABORT ON;
                BEGIN TRANSACTION;

                DECLARE @AccMonth INT;
                DECLARE @AccYear INT;
                DECLARE @AccName NVARCHAR(255);
                DECLARE @AccCurrency NVARCHAR(3);
                DECLARE @Previous DECIMAL(18,2);
                DECLARE @NewBal DECIMAL(18,2) = @Balance;
                DECLARE @HistAccountId INT = @Id;

                SELECT @AccMonth = month, @AccYear = year, @AccName = name, @AccCurrency = currency
                FROM financial_accounts
                WHERE account_id = @Id;

                -- El saldo anterior se toma en el mismo UPDATE: dos ediciones simultáneas no registran el mismo «antes».
                UPDATE financial_accounts
                SET @Previous = ISNULL(current_balance, 0), current_balance = @NewBal, last_updated = GETDATE()
                WHERE account_id = @Id;

                IF (@AccYear > YEAR(GETDATE()) OR (@AccYear = YEAR(GETDATE()) AND @AccMonth >= MONTH(GETDATE())))
                BEGIN
                    UPDATE financial_accounts SET current_balance = @NewBal, last_updated = GETDATE()
                    WHERE name = @AccName AND (year > @AccYear OR (year = @AccYear AND month > @AccMonth));
                END
" + InsertBalanceHistorySql + @"

                COMMIT TRANSACTION;";

            var parameters = new List<SqlParameter> {
                new SqlParameter("@Balance", SqlDbType.Decimal) { Precision = 18, Scale = 2, Value = balance },
                new SqlParameter("@Id", id)
            };
            parameters.AddRange(ActorParameters(actor, source));
            await _accessDB.ExecuteCommandAsync(query, parameters.ToArray());
        }

        /// <summary>
        /// Historial de saldos, del más nuevo al más viejo. Con accountName trae los cambios de esa cuenta en todos los
        /// meses (las cuentas se repiten por mes con el mismo nombre); sin él, los del mes/año pedido.
        /// Devuelve una lista vacía si la migración todavía no corrió.
        /// </summary>
        public async Task<List<AccountBalanceHistoryDto>> GetAccountBalanceHistoryAsync(int month, int year, string? accountName, int take)
        {
            string query = @"
                IF OBJECT_ID(N'dbo.financial_account_balance_history', N'U') IS NULL
                BEGIN
                    SELECT CAST(NULL AS INT) AS history_id WHERE 1 = 0;
                    RETURN;
                END

                SELECT TOP (@Take)
                       h.history_id, h.account_id, h.account_name, h.currency, h.month, h.year,
                       h.previous_balance, h.new_balance, h.change_source, h.user_id, h.changed_at,
                       COALESCE(
                           NULLIF(LTRIM(RTRIM(CONCAT(u.first_name, ' ', u.last_name))), ''),
                           u.username,
                           h.user_display_name) AS user_name
                FROM dbo.financial_account_balance_history h
                LEFT JOIN users u ON u.user_id = h.user_id
                WHERE (@AccountName IS NULL AND h.month = @Month AND h.year = @Year)
                   OR (@AccountName IS NOT NULL AND (
                           h.account_name = @AccountName
                           -- Si la cuenta se renombró, sus cambios anteriores quedaron con el nombre viejo: se reconocen por la fila.
                           OR h.account_id IN (SELECT fa.account_id FROM financial_accounts fa WHERE fa.name = @AccountName)))
                ORDER BY h.changed_at DESC, h.history_id DESC;";

            var parameters = new[] {
                new SqlParameter("@Take", SqlDbType.Int) { Value = take },
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year),
                new SqlParameter("@AccountName", SqlDbType.NVarChar, 100) { Value = string.IsNullOrWhiteSpace(accountName) ? DBNull.Value : accountName.Trim() }
            };

            var dt = await _accessDB.GetTableAsync("AccountBalanceHistory", query, parameters);
            var list = new List<AccountBalanceHistoryDto>();
            if (!dt.Columns.Contains("account_id")) return list;

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new AccountBalanceHistoryDto
                {
                    Id = Convert.ToInt32(row["history_id"]),
                    AccountId = Convert.ToInt32(row["account_id"]),
                    AccountName = row["account_name"].ToString() ?? string.Empty,
                    Currency = row["currency"].ToString() ?? "ARS",
                    Month = Convert.ToInt32(row["month"]),
                    Year = Convert.ToInt32(row["year"]),
                    PreviousBalance = Convert.ToDecimal(row["previous_balance"]),
                    NewBalance = Convert.ToDecimal(row["new_balance"]),
                    Source = row["change_source"].ToString() ?? BalanceChangeSources.Edit,
                    UserId = row["user_id"] != DBNull.Value ? Convert.ToInt32(row["user_id"]) : null,
                    UserName = row["user_name"] != DBNull.Value && !string.IsNullOrWhiteSpace(row["user_name"].ToString())
                        ? row["user_name"].ToString()!
                        : "Sin usuario",
                    ChangedAt = DateTime.SpecifyKind(Convert.ToDateTime(row["changed_at"]), DateTimeKind.Utc)
                });
            }
            return list;
        }

        #endregion

        #region 3. Cálculos para Resumen (Automático)
        public async Task<decimal> GetSystemIncomeAsync(int month, int year)
        {
            string monthYear = $"{month:D2}/{year}";
            string query = @"
                SELECT ISNULL(SUM(ISNULL(paid, 0) + ISNULL(advanced_payment, 0)), 0)
                FROM client_month_balances
                WHERE month_year = @MonthYear"; 

            var result = await _accessDB.ExecuteScalarAsync(query, new[] { 
                new SqlParameter("@MonthYear", SqlDbType.VarChar, 7) { Value = monthYear }
            });
            return Convert.ToDecimal(result);
        }

        public async Task<decimal> GetTotalAbonosAsync(int month, int year)
        {
            string query = @"
                DECLARE @StartDate DATE = DATEFROMPARTS(@Year, @Month, 1);
                DECLARE @EndDate DATE = EOMONTH(@StartDate);

                SELECT ISNULL(SUM(filtered.amount), 0)
                FROM (
                    SELECT 
                        h.amount,
                        ROW_NUMBER() OVER (
                            PARTITION BY h.rental_id 
                            ORDER BY 
                                h.start_date DESC, 
                                CASE WHEN h.end_date IS NULL THEN 1 ELSE 0 END DESC, 
                                h.rental_amount_history_id DESC
                        ) as rn
                    FROM rental_amount_history h
                    INNER JOIN rentals r ON h.rental_id = r.rental_id
                    WHERE 
                        r.active = 1
                        AND h.start_date <= @EndDate
                        AND (h.end_date IS NULL OR h.end_date >= @StartDate)
                ) filtered
                WHERE filtered.rn = 1;";

            var parameters = new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            };

            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToDecimal(result);
        }

        public async Task<decimal> GetPendingCollectionAsync(int month, int year)
        {
            string query = @"
                WITH CurrentRentalAmount AS (
                    SELECT h.rental_id, h.amount AS CurrentRent
                    FROM (
                        SELECT rental_id, amount,
                               ROW_NUMBER() OVER (PARTITION BY rental_id ORDER BY start_date DESC, CASE WHEN end_date IS NULL THEN 1 ELSE 0 END DESC, rental_amount_history_id DESC) as rn
                        FROM rental_amount_history WHERE start_date <= DATEADD(hour, -3, GETUTCDATE())
                    ) h WHERE h.rn = 1
                ),
                ClientData AS (
                    SELECT 
                        c.client_id,
                        -db.NetBalance AS Balance,
                        COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), CASE
                            WHEN step1.LastBalanceDate IS NULL OR step1.LastBalanceDate < CAST(DATEADD(hour, -3, GETUTCDATE()) AS DATE)
                            THEN DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)
                            ELSE step1.LastBalanceDate
                        END) AS NextPaymentDay
                    FROM clients c
                    LEFT JOIN rentals r ON c.client_id = r.client_id AND r.active = 1
                    LEFT JOIN CurrentRentalAmount cr ON r.rental_id = cr.rental_id
                    OUTER APPLY (
                        SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id
                          AND ISNULL(cmb.monthly_debits, 0) > 0
                          AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                    ) lastTouchedRent
                    OUTER APPLY (
                        SELECT TOP 1
                            Id = cmb.id,
                            NetBalance = cmb.balance - cmb.paid - cmb.advanced_payment,
                            PrevBalDB = ISNULL(cmb.previous_balance, 0),
                            IntsDB = ISNULL(cmb.interests, 0),
                            RentDB = CASE WHEN ISNULL(cmb.monthly_debits, 0) = 0 THEN ISNULL(cr.CurrentRent, 0) ELSE cmb.monthly_debits END,
                            PaidDB = ISNULL(cmb.paid, 0),
                            AdvPayDB = ISNULL(cmb.advanced_payment, 0),
                            MonthYearDB = cmb.month_year
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id 
                        ORDER BY cmb.id DESC
                    ) db
                    OUTER APPLY (
                        SELECT 
                            LastBalanceDate = COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), (
                                SELECT MAX(candidate.PaymentMonth)
                                FROM (VALUES
                                    (DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)),
                                    (DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth))
                                ) candidate(PaymentMonth)
                            ))
                    ) step1
                    WHERE c.active = 1
                )
                SELECT ISNULL(SUM(ABS(Balance)), 0) 
                FROM ClientData 
                WHERE MONTH(NextPaymentDay) = @Month 
                  AND YEAR(NextPaymentDay) = @Year 
                  AND Balance < 0;";

            var parameters = new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            };

            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToDecimal(result);
        }

        public async Task<decimal> GetManualExpensesTotalAsync(int month, int year)
        {
            string query = @"
                SELECT ISNULL(SUM(amount_casa + amount_pagado + amount_retiros + amount_extras), 0)
                FROM cash_flow_items
                WHERE month = @Month AND year = @Year";

            var result = await _accessDB.ExecuteScalarAsync(query, [
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            ]);
            return Convert.ToDecimal(result);
        }

        #endregion


        public async Task CopyConceptsFromPreviousMonthAsync(int currentMonth, int currentYear)
        {
            var date = new DateTime(currentYear, currentMonth, 1).AddMonths(-1);
            int prevMonth = date.Month;
            int prevYear = date.Year;

            string queryItems = @"
                INSERT INTO cash_flow_items (
                    month, year, movement_date, description, comment, 
                    amount_depo, amount_casa, amount_iaia, is_paid, amount_retiros, amount_extras, 
                    display_order, replication_state, color,
                    usd_depo, usd_casa, usd_retiros, usd_iaia
                )
                SELECT 
                    @CurrentMonth, @CurrentYear, 
                    
                    CASE 
                        WHEN replication_state = 2 THEN 
                            CASE WHEN movement_date IS NULL THEN NULL 
                            ELSE DATEFROMPARTS(@CurrentYear, @CurrentMonth, CASE WHEN DAY(movement_date) > DAY(EOMONTH(DATEFROMPARTS(@CurrentYear, @CurrentMonth, 1))) THEN DAY(EOMONTH(DATEFROMPARTS(@CurrentYear, @CurrentMonth, 1))) ELSE DAY(movement_date) END) END
                        ELSE NULL 
                    END, 
                    
                    description, 
                    comment, 
                    
                    CASE WHEN replication_state = 2 THEN amount_depo ELSE 0 END, 
                    CASE WHEN replication_state = 2 THEN amount_casa ELSE 0 END, 
                    
                    CASE WHEN replication_state = 2 THEN amount_iaia ELSE 0 END,
                    0, -- is_paid independiente en cada mes
                    CASE WHEN replication_state = 2 THEN amount_retiros ELSE 0 END, 
                    CASE WHEN replication_state = 2 THEN amount_extras ELSE 0 END, 
                    
                    display_order,
                    replication_state,
                    color, -- Hereda el color del mes pasado
                    CASE WHEN replication_state = 2 THEN usd_depo ELSE NULL END,
                    CASE WHEN replication_state = 2 THEN usd_casa ELSE NULL END,
                    CASE WHEN replication_state = 2 THEN usd_retiros ELSE NULL END,
                    CASE WHEN replication_state = 2 THEN usd_iaia ELSE NULL END
                FROM cash_flow_items
                WHERE month = @PrevMonth AND year = @PrevYear
                AND replication_state IN (1, 2)
                AND NOT EXISTS (
                    SELECT 1 FROM cash_flow_items c2 
                    WHERE c2.description = cash_flow_items.description 
                    AND c2.month = @CurrentMonth AND c2.year = @CurrentYear
                )";

            string queryAccounts = @"
                INSERT INTO financial_accounts (
                    name, type, current_balance, currency, display_order, month, year, color, comment, comment_updated_at
                )
                SELECT
                    name, type, current_balance, currency, display_order, @CurrentMonth, @CurrentYear, color, comment, comment_updated_at
                FROM financial_accounts
                WHERE month = @PrevMonth AND year = @PrevYear
                AND NOT EXISTS (
                    SELECT 1 FROM financial_accounts f2 
                    WHERE f2.name = financial_accounts.name 
                    AND f2.month = @CurrentMonth AND f2.year = @CurrentYear
                )";

            string querySettings = @"
                INSERT INTO monthly_cash_settings (month, year, usd_exchange_rate)
                SELECT @CurrentMonth, @CurrentYear, usd_exchange_rate
                FROM monthly_cash_settings
                WHERE month = @PrevMonth AND year = @PrevYear
                AND NOT EXISTS (
                    SELECT 1 FROM monthly_cash_settings 
                    WHERE month = @CurrentMonth AND year = @CurrentYear
                )";

            var parametersSettings = new[] {
                new SqlParameter("@CurrentMonth", currentMonth),
                new SqlParameter("@CurrentYear", currentYear),
                new SqlParameter("@PrevMonth", prevMonth),
                new SqlParameter("@PrevYear", prevYear)
            };

            var parametersItems = new[] {
                new SqlParameter("@CurrentMonth", currentMonth),
                new SqlParameter("@CurrentYear", currentYear),
                new SqlParameter("@PrevMonth", prevMonth),
                new SqlParameter("@PrevYear", prevYear)
            };

            var parametersAccounts = new[] {
                new SqlParameter("@CurrentMonth", currentMonth),
                new SqlParameter("@CurrentYear", currentYear),
                new SqlParameter("@PrevMonth", prevMonth),
                new SqlParameter("@PrevYear", prevYear)
            };

            await _accessDB.ExecuteCommandAsync(queryItems, parametersItems);
            await _accessDB.ExecuteCommandAsync(queryAccounts, parametersAccounts);
            await _accessDB.ExecuteCommandAsync(querySettings, parametersSettings);

            // Las celdas en dólares copiadas toman los pesos con la cotización del mes nuevo.
            await _accessDB.ExecuteCommandAsync(RecomputeUsdAmountsSql, new[] {
                new SqlParameter("@Month", currentMonth),
                new SqlParameter("@Year", currentYear)
            });
        }

        public async Task<int> CreateAccountAsync(FinancialAccountDto account, int month, int year, BalanceChangeActor? actor = null)
        {
            string query = @"
                SET XACT_ABORT ON;
                BEGIN TRANSACTION;

                DECLARE @NewOrder INT;
                SELECT @NewOrder = ISNULL(MAX(display_order), 0) + 1 FROM financial_accounts WHERE month = @Month AND year = @Year;

                INSERT INTO financial_accounts (name, type, current_balance, currency, display_order, month, year, color, comment, comment_updated_at)
                VALUES (@Name, @Type, @Balance, @Currency, @NewOrder, @Month, @Year, @Color, @Comment, CASE WHEN @Comment IS NULL THEN NULL ELSE GETDATE() END);

                DECLARE @InsertedId INT = SCOPE_IDENTITY();

                -- Historial: una cuenta que nace con saldo cuenta como cambio desde 0.
                DECLARE @HistAccountId INT = @InsertedId;
                DECLARE @AccName NVARCHAR(255) = @Name;
                DECLARE @AccCurrency NVARCHAR(3) = @Currency;
                DECLARE @AccMonth INT = @Month;
                DECLARE @AccYear INT = @Year;
                DECLARE @Previous DECIMAL(18,2) = 0;
                DECLARE @NewBal DECIMAL(18,2) = @Balance;
" + InsertBalanceHistorySql + @"

                IF (@Year > YEAR(GETDATE()) OR (@Year = YEAR(GETDATE()) AND @Month >= MONTH(GETDATE())))
                BEGIN
                    INSERT INTO financial_accounts (name, type, current_balance, currency, display_order, month, year, color, comment, comment_updated_at)
                    SELECT DISTINCT @Name, @Type, @Balance, @Currency, @NewOrder, month, year, @Color, @Comment, CASE WHEN @Comment IS NULL THEN NULL ELSE GETDATE() END
                    FROM financial_accounts
                    WHERE (year > @Year OR (year = @Year AND month > @Month))
                    AND NOT EXISTS (
                        SELECT 1 FROM financial_accounts f2 
                        WHERE f2.name = @Name AND f2.month = financial_accounts.month AND f2.year = financial_accounts.year
                    );
                END

                COMMIT TRANSACTION;

                SELECT @InsertedId;";

            var parameters = new[] {
                new SqlParameter("@Name", SqlDbType.NVarChar) { Value = account.Name },
                new SqlParameter("@Type", SqlDbType.NVarChar) { Value = account.Type },
                new SqlParameter("@Balance", SqlDbType.Decimal) { Value = account.Balance != null ? account.Balance : 0 },
                new SqlParameter("@Currency", SqlDbType.NVarChar) { Value = account.Currency ?? "" },
                new SqlParameter("@Color", SqlDbType.VarChar) { Value = !string.IsNullOrEmpty(account.Color) ? account.Color : "#1f2937" },
                // Al recrear una cuenta borrada (deshacer) la nota vuelve con ella; una cuenta nueva no trae nota.
                new SqlParameter("@Comment", SqlDbType.NVarChar, -1) { Value = string.IsNullOrWhiteSpace(account.Comment) ? DBNull.Value : account.Comment.Trim() },
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            }.Concat(ActorParameters(actor, BalanceChangeSources.Create)).ToArray();

            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return result != DBNull.Value && result != null ? Convert.ToInt32(result) : 0;
        }

        public async Task DeleteAccountAsync(int id, BalanceChangeActor? actor = null)
        {
            string query = @"
                SET XACT_ABORT ON;
                BEGIN TRANSACTION;

                DECLARE @AccMonth INT;
                DECLARE @AccYear INT;
                DECLARE @AccName NVARCHAR(255);

                DECLARE @AccCurrency NVARCHAR(3);
                DECLARE @Previous DECIMAL(18,2);
                DECLARE @NewBal DECIMAL(18,2) = 0;
                DECLARE @HistAccountId INT = @Id;

                SELECT @AccMonth = month, @AccYear = year, @AccName = name, @AccCurrency = currency,
                       @Previous = ISNULL(current_balance, 0)
                FROM financial_accounts WHERE account_id = @Id;

                DELETE FROM financial_accounts WHERE account_id = @Id;

                -- Historial: borrar una cuenta con saldo lo lleva a 0.
" + InsertBalanceHistorySql + @"

                IF (@AccYear > YEAR(GETDATE()) OR (@AccYear = YEAR(GETDATE()) AND @AccMonth >= MONTH(GETDATE())))
                BEGIN
                    DELETE FROM financial_accounts 
                    WHERE name = @AccName AND (year > @AccYear OR (year = @AccYear AND month > @AccMonth));
                END

                COMMIT TRANSACTION;";
            
            var parameters = new[] { new SqlParameter("@Id", id) }
                .Concat(ActorParameters(actor, BalanceChangeSources.Delete)).ToArray();
            await _accessDB.ExecuteCommandAsync(query, parameters);
        }

        public async Task<decimal> GetCalculatedIvaAsync(int month, int year)
        {
            string query = @"
                SELECT ISNULL(SUM(amount), 0)
                FROM payments
                WHERE payment_method_id = 2
                AND MONTH(payment_date) = @Month 
                AND YEAR(payment_date) = @Year";

            var result = await _accessDB.ExecuteScalarAsync(query, new[] { 
                new SqlParameter("@Month", month), 
                new SqlParameter("@Year", year) 
            });
            
            decimal totalTransfers = Convert.ToDecimal(result);
            return totalTransfers * 0.21m;
        }

        public async Task<decimal> GetTotalAdvancePaymentsAsync(int month, int year)
        {
            string monthYear = $"{month:D2}/{year}";
            string query = @"
                SELECT ISNULL(SUM(ISNULL(advanced_payment, 0)), 0)
                FROM client_month_balances
                WHERE month_year = @MonthYear";

            var parameters = new[] {
                new SqlParameter("@MonthYear", SqlDbType.VarChar, 7) { Value = monthYear }
            };

            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToDecimal(result);
        }

        public async Task UpdateItemsOrderAsync(List<CashItemOrderDto> itemsOrder)
        {
            using (var connection = _accessDB.GetConnectionClose())
            {
                await connection.OpenAsync();
                using (var transaction = connection.BeginTransaction())
                {
                    string query = @"
                        DECLARE @Desc NVARCHAR(255);
                        DECLARE @ItemMonth INT;
                        DECLARE @ItemYear INT;
                        
                        SELECT @Desc = description, @ItemMonth = month, @ItemYear = year
                        FROM cash_flow_items 
                        WHERE item_id = @Id;

                        -- La identidad de una fila es item_id. Dos conceptos del
                        -- mismo mes pueden compartir nombre y deben conservar
                        -- posiciones independientes.
                        UPDATE cash_flow_items
                        SET display_order = @DisplayOrder
                        WHERE item_id = @Id;

                        IF @Desc IS NOT NULL AND @Desc <> ''
                        BEGIN
                            -- Mantener el orden del concepto replicado únicamente
                            -- en meses posteriores. Incluir el mes de origen hacía
                            -- que las filas homónimas se pisaran entre sí.
                            UPDATE cash_flow_items 
                            SET display_order = @DisplayOrder 
                            WHERE description = @Desc
                            AND (year > @ItemYear OR (year = @ItemYear AND month > @ItemMonth));
                        END";
                    
                    foreach (var item in itemsOrder)
                    {
                        await _accessDB.ExecuteCommandTransactionAsync(query, new[] {
                            new SqlParameter("@DisplayOrder", item.DisplayOrder),
                            new SqlParameter("@Id", item.Id)
                        }, connection, transaction);
                    }
                    
                    await transaction.CommitAsync();
                }
            }
        }

        public async Task UpdateAccountsOrderAsync(List<AccountOrderDto> accountsOrder)
        {
            using (var connection = _accessDB.GetConnectionClose())
            {
                await connection.OpenAsync();
                using (var transaction = connection.BeginTransaction())
                {
                    string query = @"
                        DECLARE @AccMonth INT;
                        DECLARE @AccYear INT;
                        DECLARE @AccName NVARCHAR(255);

                        SELECT @AccMonth = month, @AccYear = year, @AccName = name 
                        FROM financial_accounts WHERE account_id = @Id;

                        IF @AccName IS NOT NULL
                        BEGIN
                            UPDATE financial_accounts SET display_order = @DisplayOrder WHERE account_id = @Id;

                            IF (@AccYear > YEAR(GETDATE()) OR (@AccYear = YEAR(GETDATE()) AND @AccMonth >= MONTH(GETDATE())))
                            BEGIN
                                UPDATE financial_accounts SET display_order = @DisplayOrder 
                                WHERE name = @AccName AND (year > @AccYear OR (year = @AccYear AND month > @AccMonth));
                            END
                        END";
                    
                    foreach (var item in accountsOrder)
                    {
                        await _accessDB.ExecuteCommandTransactionAsync(query, new[] {
                            new SqlParameter("@DisplayOrder", item.DisplayOrder),
                            new SqlParameter("@Id", item.Id)
                        }, connection, transaction);
                    }
                    await transaction.CommitAsync();
                }
            }
        }

        public async Task<decimal> GetUsdRateAsync(int month, int year)
        {
            string query = "SELECT usd_exchange_rate FROM monthly_cash_settings WHERE month = @Month AND year = @Year";
            var result = await _accessDB.ExecuteScalarAsync(query, new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            });
            return result != null && result != DBNull.Value ? Convert.ToDecimal(result) : 1m;
        }

        public async Task UpdateUsdRateAsync(decimal rate, int month, int year)
        {
            string query = @"
                IF EXISTS (SELECT 1 FROM monthly_cash_settings WHERE month = @Month AND year = @Year)
                BEGIN
                    UPDATE monthly_cash_settings SET usd_exchange_rate = @Rate WHERE month = @Month AND year = @Year
                END
                ELSE
                BEGIN
                    INSERT INTO monthly_cash_settings (month, year, usd_exchange_rate) VALUES (@Month, @Year, @Rate)
                END

                IF (@Year > YEAR(GETDATE()) OR (@Year = YEAR(GETDATE()) AND @Month >= MONTH(GETDATE())))
                BEGIN
                    UPDATE monthly_cash_settings 
                    SET usd_exchange_rate = @Rate 
                    WHERE (year > @Year OR (year = @Year AND month > @Month));
                END

                " + RecomputeUsdAmountsSql;
            
            var parameters = new[] {
                new SqlParameter("@Rate", rate),
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            };
            
            await _accessDB.ExecuteCommandAsync(query, parameters);
        }

        public async Task<bool> UpdateAccountColorAsync(int accountId, string newColor)
        {
            using (var connection = _accessDB.GetConnectionClose())
            {
                await connection.OpenAsync();
                using (var transaction = connection.BeginTransaction())
                {
                    try
                    {
                        string selectQuery = "SELECT name, type, currency, month, year FROM financial_accounts WHERE account_id = @Id";
                        string name = "";
                        string type = "";
                        string currency = "";
                        int month = 0;
                        int year = 0;

                        using (var selectCmd = new SqlCommand(selectQuery, connection, transaction))
                        {
                            selectCmd.Parameters.AddWithValue("@Id", accountId);
                            using (var reader = await selectCmd.ExecuteReaderAsync())
                            {
                                if (await reader.ReadAsync())
                                {
                                    name = reader["name"].ToString();
                                    type = reader["type"].ToString();
                                    currency = reader["currency"].ToString();
                                    month = Convert.ToInt32(reader["month"]);
                                    year = Convert.ToInt32(reader["year"]);
                                }
                                else return false;
                            }
                        }

                        DateTime now = DateTime.Now;
                        bool isPastMonth = (year < now.Year) || (year == now.Year && month < now.Month);

                        string updateQuery;
                        if (isPastMonth)
                        {
                            updateQuery = "UPDATE financial_accounts SET color = @Color WHERE account_id = @Id";
                        }
                        else
                        {
                            updateQuery = @"
                                UPDATE financial_accounts 
                                SET color = @Color 
                                WHERE name = @Name 
                                AND type = @Type 
                                AND currency = @Currency
                                AND (year > @Year OR (year = @Year AND month >= @Month))";
                        }

                        using (var updateCmd = new SqlCommand(updateQuery, connection, transaction))
                        {
                            updateCmd.Parameters.AddWithValue("@Color", (object?)newColor ?? DBNull.Value);
                            updateCmd.Parameters.AddWithValue("@Id", accountId);

                            if (!isPastMonth)
                            {
                                updateCmd.Parameters.AddWithValue("@Name", name);
                                updateCmd.Parameters.AddWithValue("@Type", type);
                                updateCmd.Parameters.AddWithValue("@Currency", currency);
                                updateCmd.Parameters.AddWithValue("@Month", month);
                                updateCmd.Parameters.AddWithValue("@Year", year);
                            }

                            await updateCmd.ExecuteNonQueryAsync();
                        }

                        await transaction.CommitAsync();
                        return true;
                    }
                    catch
                    {
                        await transaction.RollbackAsync();
                        throw;
                    }
                }
            }
        }

        public async Task<bool> UpdateAccountNameAsync(int accountId, string newName)
        {
            using (var connection = _accessDB.GetConnectionClose()) 
            {
                await connection.OpenAsync();
                using (var transaction = connection.BeginTransaction())
                {
                    try
                    {
                        string selectQuery = "SELECT name, type, currency, month, year FROM financial_accounts WHERE account_id = @Id";
                        string oldName = "";
                        string type = "";
                        string currency = "";
                        int month = 0;
                        int year = 0;

                        using (var selectCmd = new SqlCommand(selectQuery, connection, transaction))
                        {
                            selectCmd.Parameters.AddWithValue("@Id", accountId);
                            using (var reader = await selectCmd.ExecuteReaderAsync())
                            {
                                if (await reader.ReadAsync())
                                {
                                    oldName = reader["name"].ToString();
                                    type = reader["type"].ToString();
                                    currency = reader["currency"].ToString();
                                    month = Convert.ToInt32(reader["month"]);
                                    year = Convert.ToInt32(reader["year"]);
                                }
                                else
                                {
                                    return false;
                                }
                            }
                        }

                        DateTime now = DateTime.Now;
                        bool isPastMonth = (year < now.Year) || (year == now.Year && month < now.Month);

                        string updateQuery;

                        if (isPastMonth)
                        {
                            updateQuery = "UPDATE financial_accounts SET name = @NewName WHERE account_id = @Id";
                        }
                        else
                        {
                            updateQuery = @"
                                UPDATE financial_accounts 
                                SET name = @NewName 
                                WHERE name = @OldName 
                                AND type = @Type 
                                AND currency = @Currency
                                AND (year > @Year OR (year = @Year AND month >= @Month))";
                        }

                        using (var updateCmd = new SqlCommand(updateQuery, connection, transaction))
                        {
                            updateCmd.Parameters.AddWithValue("@NewName", newName.Trim());
                            updateCmd.Parameters.AddWithValue("@Id", accountId);

                            if (!isPastMonth)
                            {
                                updateCmd.Parameters.AddWithValue("@OldName", oldName);
                                updateCmd.Parameters.AddWithValue("@Type", type);
                                updateCmd.Parameters.AddWithValue("@Currency", currency);
                                updateCmd.Parameters.AddWithValue("@Month", month);
                                updateCmd.Parameters.AddWithValue("@Year", year);
                            }

                            await updateCmd.ExecuteNonQueryAsync();
                        }

                        await transaction.CommitAsync();
                        return true;
                    }
                    catch
                    {
                        await transaction.RollbackAsync();
                        throw;
                    }
                }
            }
        }

        public async Task<(decimal IvaFacturaA, decimal IvaFacturaB)> GetIvaStatisticsAsync(int month, int year)
        {
            string query = @"
                SELECT 
                    ISNULL(SUM(CASE 
                        WHEN bt.name LIKE 'Factura A%' 
                        THEN am.amount * 0.21 
                        ELSE 0 
                    END), 0) AS IvaFacturaA,
                    
                    ISNULL(SUM(CASE 
                        WHEN bt.name LIKE 'Factura B%' 
                        THEN am.amount * 0.21 
                        ELSE 0 
                    END), 0) AS IvaFacturaB

                FROM account_movements am
                LEFT JOIN payments p ON am.payment_id = p.payment_id
                LEFT JOIN payment_methods pm ON p.payment_method_id = pm.payment_method_id
                LEFT JOIN clients c_pay ON p.client_id = c_pay.client_id
                LEFT JOIN rentals r ON am.rental_id = r.rental_id
                LEFT JOIN clients c_rent ON r.client_id = c_rent.client_id
                
                LEFT JOIN billing_types bt ON bt.billing_type_id = ISNULL(c_pay.billing_type_id, c_rent.billing_type_id)
                
                WHERE 
                    am.movement_type = 'CREDITO' 
                    AND MONTH(am.movement_date) = @Month 
                    AND YEAR(am.movement_date) = @Year
                    AND ISNULL(pm.name, '') <> 'Efectivo'";

            using SqlConnection connection = _accessDB.GetConnectionClose();
            await connection.OpenAsync();
            using SqlCommand cmd = new SqlCommand(query, connection);
            cmd.Parameters.Add(new SqlParameter("@Month", month));
            cmd.Parameters.Add(new SqlParameter("@Year", year));

            using SqlDataReader reader = await cmd.ExecuteReaderAsync();
            if (await reader.ReadAsync())
            {
                return (
                    Convert.ToDecimal(reader["IvaFacturaA"]),
                    Convert.ToDecimal(reader["IvaFacturaB"])
                );
            }

            return (0m, 0m);
        }

        #region IVA COMPRAS

        public async Task<DataTable> GetIvaComprasAsync(int month, int year)
        {
            string query = "SELECT id, month, year, purchase_date as Date, amount as Amount, comment as Comment FROM iva_compras WHERE month = @Month AND year = @Year ORDER BY purchase_date DESC";
            return await _accessDB.GetTableAsync("IvaCompras", query, new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year)
            });
        }

        public async Task<int> AddIvaCompraAsync(int month, int year, DateTime date, decimal amount, string comment)
        {
            string query = "INSERT INTO iva_compras (month, year, purchase_date, amount, comment) OUTPUT INSERTED.id VALUES (@Month, @Year, @Date, @Amount, @Comment)";
            var parameters = new[] {
                new SqlParameter("@Month", month),
                new SqlParameter("@Year", year),
                new SqlParameter("@Date", date),
                new SqlParameter("@Amount", amount),
                new SqlParameter("@Comment", (object?)comment ?? DBNull.Value)
            };
            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToInt32(result);
        }

        public async Task DeleteIvaCompraAsync(int id)
        {
            string query = "DELETE FROM iva_compras WHERE id = @Id";
            await _accessDB.ExecuteCommandAsync(query, new[] { new SqlParameter("@Id", id) });
        }

        public async Task<List<CashFlowItemDto>> GetHistoricalGroupedItemsAsync(DateTime fromDate, DateTime toDate)
        {
            var list = new List<CashFlowItemDto>();
            
            string query = @"
                SELECT 
                    description, 
                    SUM(ISNULL(amount_depo, 0)) AS total_depo, 
                    SUM(ISNULL(amount_casa, 0)) AS total_casa, 
                    SUM(ISNULL(amount_retiros, 0)) AS total_retiros, 
                    SUM(ISNULL(amount_extras, 0)) AS total_extras, 
                    SUM(ISNULL(amount_iaia, 0)) AS total_iaia,
                    MAX(ISNULL(display_order, 0)) AS sort_order
                FROM cash_flow_items
                WHERE ISNULL(movement_date, DATEFROMPARTS(year, month, 1)) >= @FromDate 
                  AND ISNULL(movement_date, DATEFROMPARTS(year, month, 1)) <= @ToDate
                GROUP BY description
                -- Mantenemos el orden visual que el usuario configuró en la planilla
                ORDER BY sort_order ASC, description ASC";

            var parameters = new[] {
                new SqlParameter("@FromDate", fromDate.Date),
                new SqlParameter("@ToDate", toDate.Date.AddDays(1).AddSeconds(-1)) 
            };

            var dt = await _accessDB.GetTableAsync("HistoricalGroupedItems", query, parameters);

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new CashFlowItemDto
                {
                    Id = 0, 
                    Date = null, 
                    Description = row["description"].ToString(),
                    Comment = $"Acumulado del {fromDate:dd/MM/yy} al {toDate:dd/MM/yy}",
                    Depo = Convert.ToDecimal(row["total_depo"]),
                    Casa = Convert.ToDecimal(row["total_casa"]),
                    IsPaid = true, 
                    Retiros = Convert.ToDecimal(row["total_retiros"]),
                    Extras = Convert.ToDecimal(row["total_extras"]),
                    Iaia = Convert.ToDecimal(row["total_iaia"]),
                    DisplayOrder = Convert.ToInt32(row["sort_order"]),
                    ReplicationState = 0
                });
            }
            
            return list;
        }

        #endregion

        #region Adelantos (Pagos Parciales)

        public async Task<DataTable> GetAdvancesAsync(int itemId)
        {
            string query = @"
                SELECT id, item_id, advance_date, amount, comment
                FROM cash_flow_item_advances
                WHERE item_id = @ItemId
                ORDER BY advance_date DESC";

            return await _accessDB.GetTableAsync("Advances", query, new[] {
                new SqlParameter("@ItemId", itemId)
            });
        }

        public async Task<int> AddAdvanceAsync(int itemId, DateTime date, decimal amount, string? comment)
        {
            string query = @"
                INSERT INTO cash_flow_item_advances (item_id, advance_date, amount, comment)
                OUTPUT INSERTED.id
                VALUES (@ItemId, @Date, @Amount, @Comment)";

            var parameters = new[] {
                new SqlParameter("@ItemId", itemId),
                new SqlParameter("@Date", date),
                new SqlParameter("@Amount", amount),
                new SqlParameter("@Comment", (object?)comment ?? DBNull.Value)
            };
            var result = await _accessDB.ExecuteScalarAsync(query, parameters);
            return Convert.ToInt32(result);
        }

        public async Task DeleteAdvanceAsync(int id)
        {
            string query = "DELETE FROM cash_flow_item_advances WHERE id = @Id";
            await _accessDB.ExecuteCommandAsync(query, new[] { new SqlParameter("@Id", id) });
        }

        #endregion
    }
}
