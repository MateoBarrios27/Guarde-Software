using GuardeSoftwareAPI.Dtos.Communication;
using GuardeSoftwareAPI.Dao;
using Microsoft.Data.SqlClient;
using System.Data;
using System.Text.Json;
using GuardeSoftwareAPI.Dtos.Client;
using GuardeSoftwareAPI.Utils;

namespace GuardeSoftwareAPI.Dao
{
    public class CommunicationDao
    {
        private readonly AccessDB _accessDB;
        private readonly DaoMonthlyIncrease _daoMonthlyIncrease;

        public CommunicationDao(AccessDB accessDB)
        {
            _accessDB = accessDB;
            _daoMonthlyIncrease = new DaoMonthlyIncrease(_accessDB);
        }

        #region 1. Consultas Principales (Grid y Detalles)

        private const string GET_COMMUNICATIONS_QUERY = @"
            SELECT 
                c.communication_id AS Id,
                c.title AS Title,
                (SELECT TOP 1 content FROM communication_channel_content WHERE communication_id = c.communication_id) AS Content,
                FORMAT(c.scheduled_date, 'yyyy-MM-dd') AS SendDate,
                FORMAT(c.scheduled_date, 'HH:mm') AS SendTime,
                c.status AS Status,
                FORMAT(c.creation_date, 'yyyy-MM-dd') AS CreationDate,
                
                -- Nombre de la configuración SMTP usada (si existe)
                (SELECT name FROM smtp_configurations WHERE smtp_id = c.smtp_configuration_id) AS SmtpName,
                c.smtp_configuration_id AS SmtpConfigId,
                c.is_account_statement,
                c.is_next_month_statement,
                c.send_to_all_emails,
                c.error_message AS ErrorMessage,
                ISNULL((
                    SELECT
                        r.recipient_id AS Id,
                        r.name AS Name,
                        r.email AS Email,
                        r.recipient_type AS Type
                    FROM communication_mass_recipients cmr
                    JOIN mass_communication_recipients r
                        ON r.recipient_id = cmr.recipient_id
                    WHERE cmr.communication_id = c.communication_id
                    ORDER BY ISNULL(r.name, ''), r.recipient_id
                    FOR JSON PATH, INCLUDE_NULL_VALUES
                ), '[]') AS ExternalRecipientsJson,

                (SELECT STRING_AGG(chan.name, ' + ') 
                 FROM communication_channel_content ccc
                 JOIN communication_channels chan ON ccc.channel_id = chan.channel_id
                 WHERE ccc.communication_id = c.communication_id) AS Channel,
                
                CASE
                    WHEN c.send_to_all_emails = 1 THEN 'Clientes y receptores externos de la base de datos'
                    ELSE ISNULL(
                        (SELECT STRING_AGG(cl.full_name, ',')
                         FROM communication_recipients cr
                         JOIN clients cl ON cr.client_id = cl.client_id
                         WHERE cr.communication_id = c.communication_id),
                    '')
                END AS RecipientsCsv
            FROM 
                communications c
        ";
        
        public async Task<List<CommunicationDto>> GetCommunicationsAsync()
        {
            var communications = new List<CommunicationDto>();
            string query = $"{GET_COMMUNICATIONS_QUERY} ORDER BY c.creation_date DESC;";
            DataTable table = await _accessDB.GetTableAsync("Communications", query);

            foreach (DataRow row in table.Rows)
            {
                communications.Add(MapDataRowToDto(row));
            }
            return communications;
        }

        public async Task<CommunicationDto> GetCommunicationByIdAsync(int id)
        {
            string query = $"{GET_COMMUNICATIONS_QUERY} WHERE c.communication_id = @Id;";
            var parameters = new[] { new SqlParameter("@Id", id) };
            
            DataTable table = await _accessDB.GetTableAsync("Communication", query, parameters);

            if (table.Rows.Count == 0)
            {
                throw new Exception($"Communication with ID {id} not found.");
            }
            var dto = MapDataRowToDto(table.Rows[0]);
            dto.Dispatches = await GetDispatchesByCommunicationIdAsync(id);
            return dto;
        }

        private CommunicationDto MapDataRowToDto(DataRow row)
        {
            var recipientsCsv = row["RecipientsCsv"].ToString() ?? "";

            return new CommunicationDto
            {
                Id = Convert.ToInt32(row["Id"]),
                Title = row["Title"]?.ToString() ?? "",
                Content = row["Content"] is DBNull ? "" : row["Content"].ToString(),
                SendDate = row["SendDate"] is DBNull ? null : row["SendDate"].ToString(),
                SendTime = row["SendTime"] is DBNull ? null : row["SendTime"].ToString(),
                Status = row["Status"]?.ToString() ?? "Draft",
                CreationDate = row["CreationDate"]?.ToString() ?? "",
                Channel = row["Channel"]?.ToString() ?? "",
                SmtpConfigId = row["SmtpConfigId"] is DBNull ? null : (int?)row["SmtpConfigId"],
                Recipients = string.IsNullOrEmpty(recipientsCsv)
                             ? new List<string>()
                             : recipientsCsv.Split(',').ToList(),
                IsAccountStatement = row["is_account_statement"] is not DBNull && Convert.ToBoolean(row["is_account_statement"]),
                IsNextMonthStatement = row["is_next_month_statement"] is not DBNull && Convert.ToBoolean(row["is_next_month_statement"]),
                SendToAllEmails = row["send_to_all_emails"] is not DBNull && Convert.ToBoolean(row["send_to_all_emails"]),
                ExternalRecipients = DeserializeExternalRecipients(row["ExternalRecipientsJson"]),
                ErrorMessage = row["ErrorMessage"] is DBNull ? null : row["ErrorMessage"].ToString()
            };
        }

        private static List<CommunicationExternalRecipientDto> DeserializeExternalRecipients(object value)
        {
            string json = value is DBNull ? "[]" : value?.ToString() ?? "[]";

            try
            {
                return JsonSerializer.Deserialize<List<CommunicationExternalRecipientDto>>(json) ?? [];
            }
            catch (JsonException)
            {
                return [];
            }
        }

        public async Task<List<CommunicationDispatchDto>> GetDispatchesByCommunicationIdAsync(int communicationId)
        {
            var list = new List<CommunicationDispatchDto>();
            string query = @"
                SELECT 
                    c.client_id AS ClientId,
                    CAST(NULL AS INT) AS ExternalRecipientId,
                    CAST(0 AS BIT) AS IsExternalRecipient,
                    c.full_name AS ClientName,
                    ISNULL(ch.name, 'N/A') AS Channel,
                    ISNULL(d.status, CASE WHEN comm.status IN ('Failed', 'Finished w/ Errors') THEN 'Fallido' ELSE 'Pendiente' END) AS Status,
                    ISNULL(d.provider_response, CASE WHEN comm.status = 'Failed' THEN ISNULL(comm.error_message, 'Error en el envío') ELSE '' END) AS ErrorMessage,
                    ISNULL(FORMAT(d.dispatch_date, 'yyyy-MM-dd HH:mm'), '') AS DispatchDate,
                    d.recipient_phone AS RecipientPhone,
                    CAST(ISNULL(d.is_test, 0) AS BIT) AS IsTest,
                    ISNULL(cr.is_selected_for_retry, 1) AS IsSelected,
                    ISNULL(d.dispatch_id, 0) AS DispatchId,
                    CASE WHEN d.sent_content IS NOT NULL THEN 1 ELSE 0 END AS HasContent
                FROM communication_recipients cr
                JOIN clients c ON cr.client_id = c.client_id
                JOIN communications comm ON cr.communication_id = comm.communication_id
                LEFT JOIN communication_channel_content ccc ON comm.communication_id = ccc.communication_id
                LEFT JOIN communication_channels ch ON ccc.channel_id = ch.channel_id
                LEFT JOIN (
                    SELECT dispatch_id, comm_channel_content_id, client_id, status, provider_response, dispatch_date, sent_content, recipient_phone, is_test,
                           ROW_NUMBER() OVER (PARTITION BY comm_channel_content_id, client_id, recipient_phone ORDER BY dispatch_id DESC) AS rn
                    FROM dispatches
                ) d ON ccc.comm_channel_content_id = d.comm_channel_content_id AND cr.client_id = d.client_id AND d.rn = 1
                WHERE cr.communication_id = @Id
                UNION ALL
                SELECT
                    0 AS ClientId,
                    r.recipient_id AS ExternalRecipientId,
                    CAST(1 AS BIT) AS IsExternalRecipient,
                    ISNULL(NULLIF(LTRIM(RTRIM(r.name)), ''), '(Sin nombre)') AS ClientName,
                    ISNULL(ch.name, 'Email') AS Channel,
                    ISNULL(d.status, CASE WHEN comm.status IN ('Failed', 'Finished w/ Errors') THEN 'Fallido' ELSE 'Pendiente' END) AS Status,
                    ISNULL(d.provider_response, CASE WHEN comm.status = 'Failed' THEN ISNULL(comm.error_message, 'Error en el envío') ELSE '' END) AS ErrorMessage,
                    ISNULL(FORMAT(d.dispatch_date, 'yyyy-MM-dd HH:mm'), '') AS DispatchDate,
                    d.recipient_phone AS RecipientPhone,
                    CAST(ISNULL(d.is_test, 0) AS BIT) AS IsTest,
                    ISNULL(d.is_selected_for_retry, 1) AS IsSelected,
                    ISNULL(CAST(-d.dispatch_id AS INT), 0) AS DispatchId,
                    CASE WHEN d.sent_content IS NOT NULL THEN 1 ELSE 0 END AS HasContent
                FROM mass_communication_recipients r
                JOIN communications comm
                    ON comm.communication_id = @Id
                   AND ISNULL(comm.is_account_statement, 0) = 0
                LEFT JOIN communication_mass_recipients cmr
                    ON cmr.communication_id = comm.communication_id
                   AND cmr.recipient_id = r.recipient_id
                LEFT JOIN communication_channel_content ccc
                    ON ccc.communication_id = comm.communication_id
                   AND EXISTS (
                       SELECT 1
                       FROM communication_channels channel_filter
                       WHERE channel_filter.channel_id = ccc.channel_id
                         AND channel_filter.name = 'Email'
                   )
                LEFT JOIN communication_channels ch ON ccc.channel_id = ch.channel_id
                LEFT JOIN (
                    SELECT dispatch_id, comm_channel_content_id, recipient_id, status, provider_response, dispatch_date, sent_content, recipient_phone, is_selected_for_retry, is_test,
                           ROW_NUMBER() OVER (PARTITION BY comm_channel_content_id, recipient_id ORDER BY dispatch_id DESC) AS rn
                    FROM mass_recipient_dispatches
                ) d ON ccc.comm_channel_content_id = d.comm_channel_content_id
                    AND r.recipient_id = d.recipient_id
                    AND d.rn = 1
                WHERE (
                    (
                        comm.send_to_all_emails = 1
                        AND r.active = 1
                        AND NULLIF(LTRIM(RTRIM(r.email)), '') IS NOT NULL
                    )
                    OR (
                        comm.send_to_all_emails = 0
                        AND cmr.recipient_id IS NOT NULL
                    )
                    OR EXISTS (
                        SELECT 1
                        FROM mass_recipient_dispatches history_dispatch
                        JOIN communication_channel_content history_content
                            ON history_content.comm_channel_content_id = history_dispatch.comm_channel_content_id
                        WHERE history_content.communication_id = @Id
                          AND history_dispatch.recipient_id = r.recipient_id
                    )
                )
                ORDER BY ClientName, Channel;";
                
            var parameters = new[] { new SqlParameter("@Id", communicationId) };
            DataTable table = await _accessDB.GetTableAsync("Dispatches", query, parameters);
            foreach (DataRow row in table.Rows)
            {
                list.Add(new CommunicationDispatchDto
                {
                    DispatchId = Convert.ToInt32(row["DispatchId"]),
                    ClientId = Convert.ToInt32(row["ClientId"]),
                    ExternalRecipientId = row["ExternalRecipientId"] is DBNull
                        ? null
                        : Convert.ToInt32(row["ExternalRecipientId"]),
                    IsExternalRecipient = row["IsExternalRecipient"] is not DBNull
                        && Convert.ToBoolean(row["IsExternalRecipient"]),
                    ClientName = row["ClientName"]?.ToString() ?? "",
                    Channel = row["Channel"]?.ToString() ?? "",
                    Status = row["Status"]?.ToString() ?? "",
                    ErrorMessage = row["ErrorMessage"]?.ToString() ?? "",
                    DispatchDate = row["DispatchDate"]?.ToString() ?? "",
                    RecipientPhone = row["RecipientPhone"] is DBNull ? null : row["RecipientPhone"]?.ToString(),
                    IsTest = row["IsTest"] is not DBNull && Convert.ToBoolean(row["IsTest"]),
                    IsSelected = row["IsSelected"] is not DBNull && Convert.ToBoolean(row["IsSelected"]),
                    HasContent = Convert.ToBoolean(row["HasContent"])
                });
            }
            return list;
        }

        #endregion

        #region 2. Métodos Transaccionales (Insert / Update)

        public async Task<int> InsertCommunicationAsync(UpsertCommunicationRequest request, int userId, DateTime? scheduledAt, string status, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                INSERT INTO communications (creator_user_id, title, creation_date, scheduled_date, status, smtp_configuration_id, is_account_statement, is_next_month_statement, send_to_all_emails)
                OUTPUT INSERTED.communication_id
                VALUES (@CreatorUserId, @Title, GETDATE(), @ScheduledDate, @Status, @SmtpConfigId, @IsAccountStatement, @IsNextMonthStatement, @SendToAllEmails);";

            using (SqlCommand command = new(query, connection, transaction))
            {
                command.Parameters.AddWithValue("@CreatorUserId", userId);
                command.Parameters.AddWithValue("@Title", request.Title);
                command.Parameters.AddWithValue("@ScheduledDate", (object)scheduledAt ?? DBNull.Value);
                command.Parameters.AddWithValue("@Status", status); 
                command.Parameters.AddWithValue("@SmtpConfigId", (object)request.SmtpConfigId ?? DBNull.Value);
                command.Parameters.AddWithValue("@IsAccountStatement", request.IsAccountStatement);
                command.Parameters.AddWithValue("@IsNextMonthStatement", request.IsNextMonthStatement);
                command.Parameters.AddWithValue("@SendToAllEmails", request.SendToAllEmails);

                object result = await command.ExecuteScalarAsync();
                return Convert.ToInt32(result);
            }
        }

        public async Task<bool> InsertCommunicationChannelAsync(int communicationId, string channelName, UpsertCommunicationRequest request, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                INSERT INTO communication_channel_content (communication_id, channel_id, subject, content)
                VALUES (
                    @CommunicationId, 
                    (SELECT channel_id FROM communication_channels WHERE name = @ChannelName), 
                    @Subject, 
                    @Content
                );";

            using (SqlCommand command = new(query, connection, transaction))
            {
                command.Parameters.AddWithValue("@CommunicationId", communicationId);
                command.Parameters.AddWithValue("@ChannelName", channelName); 
                command.Parameters.AddWithValue("@Subject", channelName == "Email" ? (object)request.Title : DBNull.Value);
                command.Parameters.AddWithValue("@Content", request.Content);
                
                int rows = await command.ExecuteNonQueryAsync();
                return rows > 0;
            }
        }

        // Inserta Metadatos de Archivos Adjuntos
        public async Task InsertAttachmentsAsync(int communicationId, List<AttachmentDto> attachments, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                INSERT INTO communication_attachments (communication_id, file_name, file_path, content_type) 
                VALUES (@Id, @Name, @Path, @Type)";
            
            foreach(var att in attachments) 
            {
                using(var cmd = new SqlCommand(query, connection, transaction)) 
                {
                    cmd.Parameters.AddWithValue("@Id", communicationId);
                    cmd.Parameters.AddWithValue("@Name", att.FileName);
                    cmd.Parameters.AddWithValue("@Path", att.FilePath);
                    cmd.Parameters.AddWithValue("@Type", att.ContentType ?? "");
                    await cmd.ExecuteNonQueryAsync();
                }
            }
        }

        public async Task<bool> InsertCommunicationRecipientsAsync(int communicationId, List<string> recipients, SqlConnection connection, SqlTransaction transaction)
        {
            if (recipients == null || recipients.Count == 0) return false;

            string query = @"
                INSERT INTO communication_recipients (communication_id, client_id)
                SELECT DISTINCT @CommunicationId, c.client_id
                FROM clients c
                WHERE c.active = 1 
                AND c.full_name IN (
                    SELECT LTRIM(RTRIM(value)) FROM STRING_SPLIT(@ClientNames, ',')
                )";

            string joinedNames = string.Join(",", recipients);

            using (SqlCommand command = new(query, connection, transaction))
            {
                command.Parameters.AddWithValue("@CommunicationId", communicationId);
                command.Parameters.AddWithValue("@ClientNames", joinedNames);
                await command.ExecuteNonQueryAsync();
            }
            return true;
        }

        public async Task<bool> InsertAllEmailRecipientsAsync(int communicationId, SqlConnection connection, SqlTransaction transaction)
        {
            string query = @"
                INSERT INTO communication_recipients (communication_id, client_id)
                SELECT DISTINCT @CommunicationId, e.client_id
                FROM emails e
                WHERE NULLIF(LTRIM(RTRIM(e.address)), '') IS NOT NULL";

            using (SqlCommand command = new(query, connection, transaction))
            {
                command.Parameters.AddWithValue("@CommunicationId", communicationId);
                await command.ExecuteNonQueryAsync();
            }

            return true;
        }

        public async Task<int> InsertCommunicationMassRecipientsAsync(
            int communicationId,
            List<int> recipientIds,
            SqlConnection connection,
            SqlTransaction transaction)
        {
            var normalizedIds = (recipientIds ?? [])
                .Where(id => id > 0)
                .Distinct()
                .ToList();

            if (normalizedIds.Count == 0)
            {
                return 0;
            }

            const string query = @"
                INSERT INTO communication_mass_recipients (communication_id, recipient_id)
                SELECT @CommunicationId, r.recipient_id
                FROM mass_communication_recipients r
                WHERE r.active = 1
                  AND NULLIF(LTRIM(RTRIM(r.email)), '') IS NOT NULL
                  AND r.recipient_id IN (
                      SELECT TRY_CONVERT(INT, value)
                      FROM STRING_SPLIT(@RecipientIds, ',')
                  );";

            using SqlCommand command = new(query, connection, transaction);
            command.Parameters.AddWithValue("@CommunicationId", communicationId);
            command.Parameters.AddWithValue("@RecipientIds", string.Join(",", normalizedIds));
            return await command.ExecuteNonQueryAsync();
        }

        public async Task<bool> DeleteCommunicationAsync(int communicationId)
        {
            // Borrado en cascada manual por seguridad
            string query = @"
                DELETE FROM dispatches WHERE comm_channel_content_id IN (SELECT comm_channel_content_id FROM communication_channel_content WHERE communication_id = @Id);
                DELETE FROM mass_recipient_dispatches WHERE comm_channel_content_id IN (SELECT comm_channel_content_id FROM communication_channel_content WHERE communication_id = @Id);
                DELETE FROM communication_mass_recipients WHERE communication_id = @Id;
                DELETE FROM communication_recipients WHERE communication_id = @Id;
                DELETE FROM communication_attachments WHERE communication_id = @Id; -- Borra adjuntos
                DELETE FROM communication_channel_content WHERE communication_id = @Id;
                DELETE FROM communications WHERE communication_id = @Id;
            ";
            
            var parameters = new[] { new SqlParameter("@Id", communicationId) };
            int rows = await _accessDB.ExecuteCommandAsync(query, parameters);
            return rows > 0;
        }

        #endregion

        #region 3. Métodos de Soporte para el JOB (Envío)

        public async Task UpdateCommunicationStatusAsync(int communicationId, string status)
        {
            string query = "UPDATE communications SET status = @Status WHERE communication_id = @Id";
            var parameters = new[]
            {
                new SqlParameter("@Status", status),
                new SqlParameter("@Id", communicationId)
            };
            await _accessDB.ExecuteCommandAsync(query, parameters);
        }

        public async Task UpdateCommunicationStatusAndErrorAsync(int communicationId, string status, string? errorMessage)
        {
            string query = "UPDATE communications SET status = @Status, error_message = @Error WHERE communication_id = @Id";
            var parameters = new[]
            {
                new SqlParameter("@Status", status),
                new SqlParameter("@Error", (object)errorMessage ?? DBNull.Value),
                new SqlParameter("@Id", communicationId)
            };
            await _accessDB.ExecuteCommandAsync(query, parameters);
        }
        
        // Usado para "Enviar Ahora" y "Reintentar"
        /// <summary>Ventana en la que un comunicado idéntico se considera el mismo pedido repetido.</summary>
        public const int DuplicateWindowSeconds = 120;

        /// <summary>
        /// Serializa las altas de comunicados dentro de la transacción (se libera al confirmar o revertir), para
        /// que dos pedidos simultáneos no pasen juntos el control de duplicados.
        /// </summary>
        public async Task LockCommunicationCreationAsync(SqlConnection connection, SqlTransaction transaction)
        {
            const string query = @"
                DECLARE @result INT;
                EXEC @result = sp_getapplock @Resource = N'communications:create', @LockMode = N'Exclusive',
                                             @LockOwner = N'Transaction', @LockTimeout = 15000;
                IF @result < 0 THROW 50001, N'No se pudo reservar el alta del comunicado. Intentá de nuevo.', 1;";
            using var command = new SqlCommand(query, connection, transaction);
            await command.ExecuteNonQueryAsync();
        }

        /// <summary>
        /// Un comunicado creado en los últimos <see cref="DuplicateWindowSeconds"/> segundos con el mismo título,
        /// tipo (estado de cuenta, proyectado, todos los emails) y contenido. Devuelve su id o null.
        /// </summary>
        public async Task<int?> FindRecentDuplicateAsync(UpsertCommunicationRequest request, SqlConnection connection, SqlTransaction transaction)
        {
            const string query = @"
                SELECT TOP (1) c.communication_id
                FROM communications c
                WHERE c.title = @Title
                  AND c.creation_date >= DATEADD(SECOND, -@Window, GETDATE())
                  AND c.is_account_statement = @IsAccountStatement
                  AND c.is_next_month_statement = @IsNextMonthStatement
                  AND c.send_to_all_emails = @SendToAllEmails
                  AND (@IsAccountStatement = 1 OR EXISTS (
                        SELECT 1 FROM communication_channel_content ccc
                        WHERE ccc.communication_id = c.communication_id AND ccc.content = @Content))
                ORDER BY c.communication_id DESC";
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@Title", SqlDbType.NVarChar, -1) { Value = request.Title ?? string.Empty });
            command.Parameters.Add(new SqlParameter("@Window", SqlDbType.Int) { Value = DuplicateWindowSeconds });
            command.Parameters.Add(new SqlParameter("@IsAccountStatement", SqlDbType.Bit) { Value = request.IsAccountStatement });
            command.Parameters.Add(new SqlParameter("@IsNextMonthStatement", SqlDbType.Bit) { Value = request.IsNextMonthStatement });
            command.Parameters.Add(new SqlParameter("@SendToAllEmails", SqlDbType.Bit) { Value = request.SendToAllEmails });
            command.Parameters.Add(new SqlParameter("@Content", SqlDbType.NVarChar, -1) { Value = request.Content ?? string.Empty });
            object? result = await command.ExecuteScalarAsync();
            return result == null || result == DBNull.Value ? null : Convert.ToInt32(result);
        }

        /// <summary>
        /// Condición SQL de «ya está en cola o enviándose»: Procesando, o Programado para dentro de 5 minutos o
        /// vencido hace menos de 30 (un programado vencido hace más se considera trabado y se puede volver a enviar).
        /// </summary>
        private const string QueuedForSendingCondition = @"
            (status = 'Procesando'
             OR (status = 'Scheduled' AND scheduled_date IS NOT NULL
                 AND scheduled_date <= DATEADD(MINUTE, 5, GETDATE())
                 AND scheduled_date >= DATEADD(MINUTE, -30, GETDATE())))";

        public async Task<bool> IsQueuedForSendingAsync(int communicationId)
        {
            string query = $"SELECT COUNT(1) FROM communications WHERE communication_id = @Id AND {QueuedForSendingCondition}";
            object result = await _accessDB.ExecuteScalarAsync(query, [new SqlParameter("@Id", SqlDbType.Int) { Value = communicationId }]);
            return result != null && result != DBNull.Value && Convert.ToInt32(result) > 0;
        }

        /// <summary>
        /// Pone el comunicado en cola («Enviar ahora» / reintento) en una sola sentencia, sólo si todavía no lo
        /// está: de dos pedidos simultáneos uno solo modifica la fila. Devuelve false si ya estaba en cola.
        /// </summary>
        public async Task<bool> TryQueueForSendingAsync(int communicationId, DateTime scheduledDate)
        {
            string query = $@"
                UPDATE communications SET status = 'Scheduled', scheduled_date = @Date, error_message = NULL
                WHERE communication_id = @Id AND NOT {QueuedForSendingCondition}";
            var parameters = new[]
            {
                new SqlParameter("@Date", SqlDbType.DateTime) { Value = scheduledDate },
                new SqlParameter("@Id", SqlDbType.Int) { Value = communicationId }
            };
            return await _accessDB.ExecuteCommandAsync(query, parameters) > 0;
        }

        public async Task<bool> UpdateCommunicationStatusAndDateAsync(int communicationId, string status, DateTime scheduledDate)
        {
            string query = "UPDATE communications SET status = @Status, scheduled_date = @Date, error_message = NULL WHERE communication_id = @Id";
            var parameters = new[]
            {
                new SqlParameter("@Status", status),
                new SqlParameter("@Date", scheduledDate),
                new SqlParameter("@Id", communicationId)
            };
            int rows = await _accessDB.ExecuteCommandAsync(query, parameters);
            return rows > 0;
        }

        // Obtener Canales y contenido
        public async Task<List<ChannelForSendingDto>> GetChannelsForSendingAsync(int communicationId)
        {
            var channels = new List<ChannelForSendingDto>();
            string query = @"
                SELECT 
                    ccc.comm_channel_content_id AS IdCommChannelContent,
                    c.name AS ChannelName,
                    ccc.subject AS Subject,
                    ccc.content AS Content
                FROM communication_channel_content ccc
                JOIN communication_channels c ON ccc.channel_id = c.channel_id
                WHERE ccc.communication_id = @Id";
            
            var parameters = new[] { new SqlParameter("@Id", communicationId) };
            DataTable table = await _accessDB.GetTableAsync("Channels", query, parameters);

            foreach (DataRow row in table.Rows)
            {
                channels.Add(new ChannelForSendingDto
                {
                    CommChannelContentId = Convert.ToInt32(row["IdCommChannelContent"]),
                    ChannelName = row["ChannelName"].ToString() ?? "Unknown",
                    Subject = row["Subject"] is DBNull ? null : row["Subject"].ToString(),
                    Content = row["Content"].ToString() ?? ""
                });
            }
            return channels;
        }

        // Obtener Destinatarios (CON LOGICA DE REINTENTO)
        public async Task<List<RecipientForSendingDto>> GetRecipientsForSendingAsync(int communicationId, int commChannelContentId)
        {
            var recipients = new List<RecipientForSendingDto>();
            
            // El reintento se controla por canal. Si Email fue exitoso pero WhatsApp falló
            // (o viceversa), el segundo canal todavía debe poder procesarse.
            string query = @"
                SELECT DISTINCT
                    c.client_id AS Id,
                    c.payment_identifier AS PaymentIdentifier,
                    CASE WHEN c.payment_identifier IS NULL THEN 1 ELSE 0 END AS RecipientGroup,
                    c.full_name AS Name,
                    ISNULL((SELECT STRING_AGG(NULLIF(LTRIM(RTRIM(e.address)), ''), ';')
                    FROM emails e 
                    WHERE e.client_id = c.client_id AND e.active = 1), '') AS Email,
                    (SELECT TOP 1 p.number
                     FROM phones p 
                     WHERE p.client_id = c.client_id AND p.whatsapp = 1 AND p.active = 1
                     ORDER BY p.phone_id) AS Phone,
                    (SELECT STRING_AGG(p.number, ';')
                     FROM phones p
                     WHERE p.client_id = c.client_id
                       AND p.whatsapp = 1
                       AND p.active = 1
                       AND (
                           channel.name <> 'WhatsApp'
                           OR ISNULL(comm.is_account_statement, 0) <> 1
                           OR NOT EXISTS (
                               SELECT 1
                               FROM dispatches d
                               WHERE d.comm_channel_content_id = @CommChannelContentId
                                 AND d.client_id = c.client_id
                                 AND d.status = 'Exitoso'
                                 AND ISNULL(d.is_test, 0) = 0
                                 AND d.recipient_phone = LTRIM(RTRIM(p.number))
                           )
                       )) AS WhatsAppPhones
                FROM clients c
                JOIN communication_recipients cr ON c.client_id = cr.client_id
                JOIN communications comm ON comm.communication_id = cr.communication_id
                JOIN communication_channel_content ccc
                    ON ccc.comm_channel_content_id = @CommChannelContentId
                   AND ccc.communication_id = comm.communication_id
                JOIN communication_channels channel ON channel.channel_id = ccc.channel_id
                WHERE cr.communication_id = @Id AND cr.is_selected_for_retry = 1 AND c.active = 1 AND c.receive_communications = 1
                AND (
                    (
                        channel.name = 'WhatsApp'
                        AND ISNULL(comm.is_account_statement, 0) = 1
                        AND (
                            NOT EXISTS (
                                SELECT 1
                                FROM phones p
                                WHERE p.client_id = c.client_id
                                  AND p.whatsapp = 1
                                  AND p.active = 1
                            )
                            OR EXISTS (
                                SELECT 1
                                FROM phones p
                                WHERE p.client_id = c.client_id
                                  AND p.whatsapp = 1
                                  AND p.active = 1
                                  AND NOT EXISTS (
                                      SELECT 1
                                      FROM dispatches d
                                      WHERE d.comm_channel_content_id = @CommChannelContentId
                                        AND d.client_id = c.client_id
                                        AND d.status = 'Exitoso'
                                        AND ISNULL(d.is_test, 0) = 0
                                        AND d.recipient_phone = LTRIM(RTRIM(p.number))
                                  )
                            )
                        )
                    )
                    OR (
                        (channel.name <> 'WhatsApp' OR ISNULL(comm.is_account_statement, 0) <> 1)
                        AND NOT EXISTS (
                            SELECT 1
                            FROM dispatches d
                            WHERE d.comm_channel_content_id = @CommChannelContentId
                              AND d.client_id = c.client_id
                              AND d.status = 'Exitoso'
                              AND ISNULL(d.is_test, 0) = 0
                        )
                    )
                )
                ORDER BY
                    RecipientGroup ASC,
                    PaymentIdentifier ASC,
                    Id ASC";
            
            var parameters = new[]
            {
                new SqlParameter("@Id", communicationId),
                new SqlParameter("@CommChannelContentId", commChannelContentId)
            };
            DataTable table = await _accessDB.GetTableAsync("Recipients", query, parameters);

            foreach (DataRow row in table.Rows)
            {
                var whatsappPhones = row["WhatsAppPhones"] is DBNull
                    ? new List<string>()
                    : (row["WhatsAppPhones"].ToString() ?? string.Empty)
                        .Split(';', StringSplitOptions.RemoveEmptyEntries)
                        .Select(phone => phone.Trim())
                        .Where(phone => phone.Length > 0)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();

                recipients.Add(new RecipientForSendingDto
                {
                    ClientId = Convert.ToInt32(row["Id"]),
                    Name = row["Name"].ToString() ?? "",
                    Email = row["Email"] is DBNull ? null : row["Email"].ToString(),
                    Phone = row["Phone"] is DBNull ? null : row["Phone"].ToString(),
                    WhatsAppPhones = whatsappPhones
                });
            }
            return recipients;
        }

        public async Task<List<RecipientForSendingDto>> GetSelectedExternalEmailRecipientsForSendingAsync(
            int communicationId,
            int commChannelContentId)
        {
            var recipients = new List<RecipientForSendingDto>();
            const string query = @"
                SELECT
                    0 AS Id,
                    ISNULL(NULLIF(LTRIM(RTRIM(r.name)), ''), '') AS Name,
                    NULLIF(LTRIM(RTRIM(r.email)), '') AS Email,
                    r.recipient_id AS ExternalRecipientId
                FROM communication_mass_recipients cmr
                JOIN mass_communication_recipients r
                    ON r.recipient_id = cmr.recipient_id
                JOIN communications comm
                    ON comm.communication_id = cmr.communication_id
                JOIN communication_channel_content ccc
                    ON ccc.communication_id = comm.communication_id
                   AND ccc.comm_channel_content_id = @CommChannelContentId
                JOIN communication_channels channel
                    ON channel.channel_id = ccc.channel_id
                   AND channel.name = 'Email'
                WHERE cmr.communication_id = @Id
                  AND comm.send_to_all_emails = 0
                  AND ISNULL(comm.is_account_statement, 0) = 0
                  AND r.active = 1
                  AND NULLIF(LTRIM(RTRIM(r.email)), '') IS NOT NULL
                  AND ISNULL((
                      SELECT TOP 1 d.is_selected_for_retry
                      FROM mass_recipient_dispatches d
                      WHERE d.comm_channel_content_id = @CommChannelContentId
                        AND d.recipient_id = r.recipient_id
                      ORDER BY d.dispatch_id DESC
                  ), 1) = 1
                  AND NOT EXISTS (
                      SELECT 1
                      FROM mass_recipient_dispatches d
                      WHERE d.comm_channel_content_id = @CommChannelContentId
                        AND d.recipient_id = r.recipient_id
                        AND d.status = 'Exitoso'
                        AND ISNULL(d.is_test, 0) = 0
                  )
                ORDER BY ISNULL(r.name, ''), r.recipient_id;";

            var parameters = new[]
            {
                new SqlParameter("@Id", communicationId),
                new SqlParameter("@CommChannelContentId", commChannelContentId)
            };
            DataTable table = await _accessDB.GetTableAsync("SelectedExternalEmailRecipients", query, parameters);

            foreach (DataRow row in table.Rows)
            {
                string email = row["Email"] is DBNull ? string.Empty : row["Email"].ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(email)) continue;

                string name = row["Name"] is DBNull ? string.Empty : row["Name"].ToString() ?? string.Empty;
                recipients.Add(new RecipientForSendingDto
                {
                    ClientId = 0,
                    ExternalRecipientId = Convert.ToInt32(row["ExternalRecipientId"]),
                    Name = string.IsNullOrWhiteSpace(name) ? "cliente" : name,
                    Email = email
                });
            }

            return recipients;
        }

        public async Task<List<RecipientForSendingDto>> GetAllEmailRecipientsForSendingAsync(int communicationId, int commChannelContentId)
        {
            var recipients = new List<RecipientForSendingDto>();

            // No se filtra por emails.active, clients.active ni receive_communications:
            // esta modalidad representa todos los registros cargados en emails y en la
            // agenda de receptores externos. Los receptores externos solo participan en
            // comunicados generales por email, nunca en estados de cuenta.
            string query = @"
                WITH ClientRecipients AS (
                    SELECT
                        e.client_id AS Id,
                        c.payment_identifier AS PaymentIdentifier,
                        CASE WHEN c.payment_identifier IS NULL THEN 1 ELSE 0 END AS RecipientGroup,
                        ISNULL(c.full_name, '') AS Name,
                        STRING_AGG(NULLIF(LTRIM(RTRIM(e.address)), ''), ';') AS Email,
                        CAST(NULL AS INT) AS ExternalRecipientId
                    FROM emails e
                    JOIN clients c ON c.client_id = e.client_id
                    WHERE EXISTS (
                        SELECT 1
                        FROM communications comm
                        WHERE comm.communication_id = @Id
                          AND comm.send_to_all_emails = 1
                    )
                    AND NOT EXISTS (
                        SELECT 1
                        FROM dispatches d
                        WHERE d.comm_channel_content_id = @CommChannelContentId
                          AND d.client_id = e.client_id
                          AND d.status = 'Exitoso'
                          AND ISNULL(d.is_test, 0) = 0
                    )
                    GROUP BY e.client_id, c.payment_identifier, c.full_name
                ),
                ExternalRecipients AS (
                    SELECT
                        0 AS Id,
                        CAST(NULL AS DECIMAL(10, 2)) AS PaymentIdentifier,
                        2 AS RecipientGroup,
                        ISNULL(NULLIF(LTRIM(RTRIM(r.name)), ''), '') AS Name,
                        NULLIF(LTRIM(RTRIM(r.email)), '') AS Email,
                        r.recipient_id AS ExternalRecipientId
                    FROM mass_communication_recipients r
                    WHERE r.active = 1
                      AND NULLIF(LTRIM(RTRIM(r.email)), '') IS NOT NULL
                      AND EXISTS (
                          SELECT 1
                          FROM communications comm
                          WHERE comm.communication_id = @Id
                            AND comm.send_to_all_emails = 1
                            AND ISNULL(comm.is_account_statement, 0) = 0
                      )
                      AND ISNULL((
                          SELECT TOP 1 d.is_selected_for_retry
                          FROM mass_recipient_dispatches d
                          WHERE d.comm_channel_content_id = @CommChannelContentId
                            AND d.recipient_id = r.recipient_id
                          ORDER BY d.dispatch_id DESC
                      ), 1) = 1
                      AND NOT EXISTS (
                          SELECT 1
                          FROM mass_recipient_dispatches d
                          WHERE d.comm_channel_content_id = @CommChannelContentId
                            AND d.recipient_id = r.recipient_id
                            AND d.status = 'Exitoso'
                            AND ISNULL(d.is_test, 0) = 0
                      )
                )
                SELECT Id, PaymentIdentifier, RecipientGroup, Name, Email, ExternalRecipientId FROM ClientRecipients
                UNION ALL
                SELECT Id, PaymentIdentifier, RecipientGroup, Name, Email, ExternalRecipientId FROM ExternalRecipients
                ORDER BY
                    RecipientGroup ASC,
                    PaymentIdentifier ASC,
                    Id ASC,
                    ExternalRecipientId ASC";

            var parameters = new[]
            {
                new SqlParameter("@Id", communicationId),
                new SqlParameter("@CommChannelContentId", commChannelContentId)
            };
            DataTable table = await _accessDB.GetTableAsync("AllEmailRecipients", query, parameters);

            foreach (DataRow row in table.Rows)
            {
                string email = row["Email"] is DBNull ? string.Empty : row["Email"].ToString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(email)) continue;
                string name = row["Name"] is DBNull ? string.Empty : row["Name"].ToString() ?? string.Empty;

                recipients.Add(new RecipientForSendingDto
                {
                    ClientId = Convert.ToInt32(row["Id"]),
                    ExternalRecipientId = row["ExternalRecipientId"] is DBNull
                        ? null
                        : Convert.ToInt32(row["ExternalRecipientId"]),
                    Name = string.IsNullOrWhiteSpace(name) ? "cliente" : name,
                    Email = email
                });
            }

            return recipients;
        }

        public async Task<CommunicationExtensionSourceData?> GetCommunicationExtensionSourceDataAsync(
            int communicationId,
            string recipientType,
            SqlConnection? existingConnection = null,
            SqlTransaction? transaction = null)
        {
            SqlConnection? ownedConnection = null;
            SqlConnection connection;

            if (existingConnection is null)
            {
                ownedConnection = _accessDB.GetConnectionClose();
                connection = ownedConnection;
                await connection.OpenAsync();
            }
            else
            {
                connection = existingConnection;
                if (connection.State != ConnectionState.Open)
                {
                    await connection.OpenAsync();
                }
            }

            try
            {
                const string metadataQuery = @"
                    SELECT
                        c.communication_id AS CommunicationId,
                        c.title AS Title,
                        c.status AS Status,
                        c.send_to_all_emails AS SendToAllEmails,
                        c.is_account_statement AS IsAccountStatement,
                        MAX(CASE WHEN ch.name = 'Email' THEN ccc.comm_channel_content_id END) AS EmailChannelContentId,
                        CAST(MAX(CASE WHEN ch.name = 'WhatsApp' THEN 1 ELSE 0 END) AS BIT) AS HasWhatsAppChannel,
                        (
                            SELECT COUNT(*)
                            FROM communication_recipients cr
                            WHERE cr.communication_id = c.communication_id
                        ) AS ClientRecipientCount
                    FROM communications c
                    LEFT JOIN communication_channel_content ccc
                        ON ccc.communication_id = c.communication_id
                    LEFT JOIN communication_channels ch
                        ON ch.channel_id = ccc.channel_id
                    WHERE c.communication_id = @CommunicationId
                    GROUP BY
                        c.communication_id,
                        c.title,
                        c.status,
                        c.send_to_all_emails,
                        c.is_account_statement;";

                var metadataParameters = new[]
                {
                    new SqlParameter("@CommunicationId", SqlDbType.Int) { Value = communicationId }
                };
                DataTable metadataTable = await ExecuteTableAsync(
                    connection,
                    transaction,
                    metadataQuery,
                    metadataParameters,
                    "CommunicationExtensionMetadata");

                if (metadataTable.Rows.Count == 0) return null;

                DataRow metadataRow = metadataTable.Rows[0];
                var source = new CommunicationExtensionSourceData
                {
                    CommunicationId = Convert.ToInt32(metadataRow["CommunicationId"]),
                    Title = metadataRow["Title"]?.ToString() ?? string.Empty,
                    Status = metadataRow["Status"]?.ToString() ?? string.Empty,
                    SendToAllEmails = metadataRow["SendToAllEmails"] is not DBNull
                        && Convert.ToBoolean(metadataRow["SendToAllEmails"]),
                    IsAccountStatement = metadataRow["IsAccountStatement"] is not DBNull
                        && Convert.ToBoolean(metadataRow["IsAccountStatement"]),
                    HasWhatsAppChannel = metadataRow["HasWhatsAppChannel"] is not DBNull
                        && Convert.ToBoolean(metadataRow["HasWhatsAppChannel"]),
                    ClientRecipientCount = Convert.ToInt32(metadataRow["ClientRecipientCount"]),
                    EmailChannelContentId = metadataRow["EmailChannelContentId"] is DBNull
                        ? null
                        : Convert.ToInt32(metadataRow["EmailChannelContentId"])
                };

                if (!source.EmailChannelContentId.HasValue)
                {
                    return source;
                }

                const string recipientsQuery = @"
                    SELECT
                        r.recipient_id AS Id,
                        ISNULL(NULLIF(LTRIM(RTRIM(r.name)), ''), '') AS Name,
                        ISNULL(NULLIF(LTRIM(RTRIM(r.email)), ''), '') AS Email,
                        NULLIF(LTRIM(RTRIM(r.recipient_type)), '') AS Type,
                        r.active AS Active,
                        CAST(CASE WHEN EXISTS (
                            SELECT 1
                            FROM communication_mass_recipients cmr
                            WHERE cmr.communication_id = @CommunicationId
                              AND cmr.recipient_id = r.recipient_id
                        ) THEN 1 ELSE 0 END AS BIT) AS IsAssociated,
                        CAST(CASE WHEN EXISTS (
                            SELECT 1
                            FROM mass_recipient_dispatches d
                            WHERE d.comm_channel_content_id = @EmailChannelContentId
                              AND d.recipient_id = r.recipient_id
                              AND ISNULL(d.is_test, 0) = 0
                        ) THEN 1 ELSE 0 END AS BIT) AS HasRealAttempt,
                        CAST(CASE WHEN EXISTS (
                            SELECT 1
                            FROM mass_recipient_dispatches d
                            WHERE d.comm_channel_content_id = @EmailChannelContentId
                              AND d.recipient_id = r.recipient_id
                              AND d.status = 'Exitoso'
                              AND ISNULL(d.is_test, 0) = 0
                        ) THEN 1 ELSE 0 END AS BIT) AS HasRealSuccess,
                        last_dispatch.status AS LastStatus,
                        CAST(ISNULL(last_dispatch.is_test, 0) AS BIT) AS LastAttemptWasTest
                    FROM mass_communication_recipients r
                    OUTER APPLY (
                        SELECT TOP (1)
                            d.status,
                            d.is_test
                        FROM mass_recipient_dispatches d
                        WHERE d.comm_channel_content_id = @EmailChannelContentId
                          AND d.recipient_id = r.recipient_id
                        ORDER BY d.dispatch_id DESC
                    ) last_dispatch
                    WHERE LOWER(LTRIM(RTRIM(ISNULL(r.recipient_type, '')))) = LOWER(@RecipientType)
                    ORDER BY ISNULL(r.name, ''), r.recipient_id;";

                var recipientParameters = new[]
                {
                    new SqlParameter("@CommunicationId", SqlDbType.Int) { Value = communicationId },
                    new SqlParameter("@EmailChannelContentId", SqlDbType.Int) { Value = source.EmailChannelContentId.Value },
                    new SqlParameter("@RecipientType", SqlDbType.NVarChar, 100) { Value = recipientType }
                };
                DataTable recipientTable = await ExecuteTableAsync(
                    connection,
                    transaction,
                    recipientsQuery,
                    recipientParameters,
                    "CommunicationExtensionRecipients");

                foreach (DataRow row in recipientTable.Rows)
                {
                    source.Recipients.Add(new CommunicationExtensionRecipientDto
                    {
                        Id = Convert.ToInt32(row["Id"]),
                        Name = row["Name"]?.ToString() ?? string.Empty,
                        Email = row["Email"]?.ToString() ?? string.Empty,
                        Type = row["Type"] is DBNull ? null : row["Type"]?.ToString(),
                        IsActive = row["Active"] is not DBNull && Convert.ToBoolean(row["Active"]),
                        IsAssociated = Convert.ToBoolean(row["IsAssociated"]),
                        HasRealAttempt = Convert.ToBoolean(row["HasRealAttempt"]),
                        HasRealSuccess = Convert.ToBoolean(row["HasRealSuccess"]),
                        LastStatus = row["LastStatus"] is DBNull ? null : row["LastStatus"]?.ToString(),
                        LastAttemptWasTest = row["LastAttemptWasTest"] is not DBNull
                            && Convert.ToBoolean(row["LastAttemptWasTest"])
                    });
                }

                return source;
            }
            finally
            {
                ownedConnection?.Dispose();
            }
        }

        public async Task<int> AddExternalRecipientsToCommunicationAsync(
            int communicationId,
            int commChannelContentId,
            IReadOnlyCollection<int> recipientIds,
            SqlConnection connection,
            SqlTransaction transaction)
        {
            var normalizedIds = recipientIds
                .Where(id => id > 0)
                .Distinct()
                .ToList();

            if (normalizedIds.Count == 0) return 0;

            const string query = @"
                INSERT INTO communication_mass_recipients (communication_id, recipient_id)
                SELECT @CommunicationId, r.recipient_id
                FROM mass_communication_recipients r
                WHERE r.active = 1
                  AND NULLIF(LTRIM(RTRIM(r.email)), '') IS NOT NULL
                  AND r.recipient_id IN (
                      SELECT TRY_CONVERT(INT, value)
                      FROM STRING_SPLIT(@RecipientIds, ',')
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM communication_mass_recipients existing
                      WHERE existing.communication_id = @CommunicationId
                        AND existing.recipient_id = r.recipient_id
                  );";

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@CommunicationId", SqlDbType.Int) { Value = communicationId });
            command.Parameters.Add(new SqlParameter("@RecipientIds", SqlDbType.NVarChar, -1)
            {
                Value = string.Join(',', normalizedIds)
            });
            return await command.ExecuteNonQueryAsync();
        }

        public async Task SetExternalRecipientRetryScopeAsync(
            int commChannelContentId,
            IReadOnlyCollection<int> selectedRecipientIds,
            SqlConnection connection,
            SqlTransaction transaction)
        {
            var normalizedIds = selectedRecipientIds
                .Where(id => id > 0)
                .Distinct()
                .ToList();

            const string query = @"
                UPDATE d
                SET is_selected_for_retry = CASE
                    WHEN d.recipient_id IN (
                        SELECT TRY_CONVERT(INT, value)
                        FROM STRING_SPLIT(@RecipientIds, ',')
                    ) THEN 1
                    ELSE 0
                END
                FROM mass_recipient_dispatches d
                WHERE d.comm_channel_content_id = @CommChannelContentId
                  AND (d.status <> 'Exitoso' OR ISNULL(d.is_test, 0) = 1);";

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@CommChannelContentId", SqlDbType.Int) { Value = commChannelContentId });
            command.Parameters.Add(new SqlParameter("@RecipientIds", SqlDbType.NVarChar, -1)
            {
                Value = normalizedIds.Count == 0 ? "0" : string.Join(',', normalizedIds)
            });
            await command.ExecuteNonQueryAsync();
        }

        public async Task<bool> ScheduleExternalCommunicationExtensionAsync(
            int communicationId,
            DateTime scheduledDate,
            SqlConnection connection,
            SqlTransaction transaction)
        {
            const string query = @"
                UPDATE communications
                SET status = 'Scheduled',
                    scheduled_date = @ScheduledDate,
                    error_message = NULL
                WHERE communication_id = @CommunicationId
                  AND status IN ('Finished', 'Finished w/ Errors', 'Failed');";

            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.Add(new SqlParameter("@CommunicationId", SqlDbType.Int) { Value = communicationId });
            command.Parameters.Add(new SqlParameter("@ScheduledDate", SqlDbType.DateTime) { Value = scheduledDate });
            return await command.ExecuteNonQueryAsync() > 0;
        }

        private static async Task<DataTable> ExecuteTableAsync(
            SqlConnection connection,
            SqlTransaction? transaction,
            string query,
            IEnumerable<SqlParameter> parameters,
            string tableName)
        {
            using var command = new SqlCommand(query, connection, transaction);
            command.Parameters.AddRange(parameters.ToArray());
            using SqlDataReader reader = await command.ExecuteReaderAsync();
            var table = new DataTable(tableName);
            table.Load(reader);
            return table;
        }

        public async Task<bool> IsSendToAllEmailsAsync(int communicationId)
        {
            const string query = @"
                SELECT ISNULL(send_to_all_emails, 0) AS SendToAllEmails
                FROM communications
                WHERE communication_id = @Id";

            var table = await _accessDB.GetTableAsync(
                "CommunicationEmailScope",
                query,
                new[] { new SqlParameter("@Id", communicationId) });

            return table.Rows.Count > 0
                && table.Rows[0]["SendToAllEmails"] is not DBNull
                && Convert.ToBoolean(table.Rows[0]["SendToAllEmails"]);
        }

        public async Task UpdateRecipientsRetrySelectionAsync(
            int communicationId,
            List<int> selectedClientIds,
            List<int>? selectedExternalRecipientIds = null)
        {
            string resetQuery = @"
                UPDATE cr
                SET is_selected_for_retry = CASE
                    WHEN EXISTS (
                        SELECT 1
                        FROM communication_channel_content ccc
                        JOIN communication_channels channel ON channel.channel_id = ccc.channel_id
                        WHERE ccc.communication_id = cr.communication_id
                          AND (
                              (
                                  channel.name = 'WhatsApp'
                                  AND ISNULL(comm.is_account_statement, 0) = 1
                                  AND (
                                      NOT EXISTS (
                                          SELECT 1
                                          FROM phones p
                                          WHERE p.client_id = cr.client_id
                                            AND p.whatsapp = 1
                                            AND p.active = 1
                                      )
                                      OR EXISTS (
                                          SELECT 1
                                          FROM phones p
                                          WHERE p.client_id = cr.client_id
                                            AND p.whatsapp = 1
                                            AND p.active = 1
                                            AND NOT EXISTS (
                                                SELECT 1
                                                FROM dispatches d
                                                WHERE d.comm_channel_content_id = ccc.comm_channel_content_id
                                                  AND d.client_id = cr.client_id
                                                  AND d.status = 'Exitoso'
                                                  AND ISNULL(d.is_test, 0) = 0
                                                  AND d.recipient_phone = LTRIM(RTRIM(p.number))
                                            )
                                      )
                                  )
                              )
                              OR (
                                  (channel.name <> 'WhatsApp' OR ISNULL(comm.is_account_statement, 0) <> 1)
                                  AND NOT EXISTS (
                                      SELECT 1
                                      FROM dispatches d
                                      WHERE d.comm_channel_content_id = ccc.comm_channel_content_id
                                        AND d.client_id = cr.client_id
                                        AND d.status = 'Exitoso'
                                        AND ISNULL(d.is_test, 0) = 0
                                  )
                              )
                          )
                    ) THEN 1
                    ELSE 0
                END
                FROM communication_recipients cr
                JOIN communications comm ON comm.communication_id = cr.communication_id
                WHERE cr.communication_id = @Id;";
            await _accessDB.ExecuteCommandAsync(resetQuery, new[] { new SqlParameter("@Id", communicationId) });

            if (selectedClientIds != null && selectedClientIds.Count > 0)
            {
                string joinedIds = string.Join(",", selectedClientIds.Distinct());
                string enableQuery = $@"
                    UPDATE cr SET is_selected_for_retry = 1
                    FROM communication_recipients cr
                    WHERE cr.communication_id = @Id
                    AND cr.client_id IN ({joinedIds});";
                await _accessDB.ExecuteCommandAsync(enableQuery, new[] { new SqlParameter("@Id", communicationId) });
            }

            // Los receptores externos no tienen fila en communication_recipients porque
            // esa tabla exige un client_id real. Su selección de reintento se guarda en
            // el último intento de mass_recipient_dispatches.
            string externalRetryQuery;
            if (selectedExternalRecipientIds is null)
            {
                externalRetryQuery = @"
                    UPDATE d
                    SET is_selected_for_retry = 1
                    FROM mass_recipient_dispatches d
                    JOIN communication_channel_content ccc
                        ON ccc.comm_channel_content_id = d.comm_channel_content_id
                    WHERE ccc.communication_id = @Id
                      AND (d.status <> 'Exitoso' OR ISNULL(d.is_test, 0) = 1);";
            }
            else
            {
                var externalIds = selectedExternalRecipientIds
                    .Where(id => id > 0)
                    .Distinct()
                    .ToList();
                string externalIdList = externalIds.Count == 0
                    ? "0"
                    : string.Join(",", externalIds);

                externalRetryQuery = $@"
                    UPDATE d
                    SET is_selected_for_retry =
                        CASE WHEN d.recipient_id IN ({externalIdList}) THEN 1 ELSE 0 END
                    FROM mass_recipient_dispatches d
                    JOIN communication_channel_content ccc
                        ON ccc.comm_channel_content_id = d.comm_channel_content_id
                    WHERE ccc.communication_id = @Id
                      AND (d.status <> 'Exitoso' OR ISNULL(d.is_test, 0) = 1);";
            }

            await _accessDB.ExecuteCommandAsync(
                externalRetryQuery,
                new[] { new SqlParameter("@Id", communicationId) });
        }

        // Obtener Configuración SMTP Específica (incluye datos de BCC)
        public async Task<SmtpSettingsModel?> GetSmtpSettingsAsync(int communicationId)
        {
            string query = @"
                SELECT s.host, s.port, s.email, s.password, s.use_ssl, s.enable_bcc, s.bcc_email
                FROM smtp_configurations s
                JOIN communications c ON c.smtp_configuration_id = s.smtp_id
                WHERE c.communication_id = @Id AND s.is_active = 1";
            
            var dt = await _accessDB.GetTableAsync("Smtp", query, new[] { new SqlParameter("@Id", communicationId) });
            
            if (dt.Rows.Count > 0) {
                var row = dt.Rows[0];
                return new SmtpSettingsModel {
                    Host = row["host"].ToString(),
                    Port = Convert.ToInt32(row["port"]),
                    Email = row["email"].ToString(),
                    Password = row["password"].ToString(),
                    UseSsl = Convert.ToBoolean(row["use_ssl"]),
                    EnableBcc = row["enable_bcc"] != DBNull.Value && Convert.ToBoolean(row["enable_bcc"]),
                    BccEmail = row["bcc_email"]?.ToString() ?? ""
                };
            }
            return null;
        }

        // Obtener Archivos Adjuntos para el Job
        public async Task<List<AttachmentDto>> GetAttachmentsAsync(int communicationId)
        {
            string query = "SELECT file_name, file_path, content_type FROM communication_attachments WHERE communication_id = @Id";
            var dt = await _accessDB.GetTableAsync("Att", query, new[] { new SqlParameter("@Id", communicationId) });
            var list = new List<AttachmentDto>();
            foreach(DataRow row in dt.Rows) {
                list.Add(new AttachmentDto {
                    FileName = row["file_name"].ToString(),
                    FilePath = row["file_path"].ToString(),
                    ContentType = row["content_type"].ToString()
                });
            }
            return list;
        }

        // Loggear intento de envío
        public async Task LogSendAttemptAsync(
            int idCommChannelContent,
            int idCliente,
            string status,
            string response,
            string? sentContent = null,
            string? recipientPhone = null,
            bool isTest = false)
        {
            string query = @"
                INSERT INTO dispatches (comm_channel_content_id, client_id, dispatch_date, status, provider_response, sent_content, recipient_phone, is_test)
                VALUES (@IdCommChannelContent, @IdCliente, GETDATE(), @Status, @Response, @SentContent, @RecipientPhone, @IsTest)";

            if (!string.IsNullOrEmpty(response) && response.Length > 500)
            {
                response = response.Substring(0, 500);
            }

            var parameters = new[]
            {
                new SqlParameter("@IdCommChannelContent", idCommChannelContent),
                new SqlParameter("@IdCliente", idCliente),
                new SqlParameter("@Status", status), 
                new SqlParameter("@Response", response ?? ""),
                new SqlParameter("@SentContent", (object?)sentContent ?? DBNull.Value),
                new SqlParameter("@RecipientPhone", (object?)recipientPhone ?? DBNull.Value),
                new SqlParameter("@IsTest", SqlDbType.Bit) { Value = isTest }
            };
            await _accessDB.ExecuteCommandAsync(query, parameters);
        }

        public async Task LogMassRecipientSendAttemptAsync(
            int idCommChannelContent,
            int recipientId,
            string status,
            string response,
            string? sentContent = null,
            string? recipientPhone = null,
            bool isTest = false)
        {
            if (!string.IsNullOrEmpty(response) && response.Length > 500)
            {
                response = response.Substring(0, 500);
            }

            const string query = @"
                INSERT INTO mass_recipient_dispatches
                    (comm_channel_content_id, recipient_id, dispatch_date, status, provider_response, sent_content, recipient_phone, is_test)
                VALUES
                    (@IdCommChannelContent, @RecipientId, GETDATE(), @Status, @Response, @SentContent, @RecipientPhone, @IsTest)";

            var parameters = new[]
            {
                new SqlParameter("@IdCommChannelContent", idCommChannelContent),
                new SqlParameter("@RecipientId", recipientId),
                new SqlParameter("@Status", status),
                new SqlParameter("@Response", response ?? ""),
                new SqlParameter("@SentContent", (object?)sentContent ?? DBNull.Value),
                new SqlParameter("@RecipientPhone", (object?)recipientPhone ?? DBNull.Value),
                new SqlParameter("@IsTest", SqlDbType.Bit) { Value = isTest }
            };

            await _accessDB.ExecuteCommandAsync(query, parameters);
        }

        #endregion

        #region 4. Historial Cliente (Client Detail)

        public async Task<List<ClientCommunicationDto>> GetCommunicationsByClientIdAsync(int clientId, bool excludeStatements = false)
        {
            var communications = new List<ClientCommunicationDto>();
            string query = @"
                SELECT 
                    d.dispatch_id AS Id,
                    d.dispatch_date AS Date,
                    LOWER(ch.name) AS Type, 
                    ccc.subject AS Subject,
                    ISNULL(d.sent_content, ccc.content) AS RawContent,
                    CASE WHEN d.sent_content IS NOT NULL THEN 1 ELSE 0 END AS HasContent
                FROM dispatches d
                JOIN communication_channel_content ccc ON d.comm_channel_content_id = ccc.comm_channel_content_id
                JOIN communication_channels ch ON ccc.channel_id = ch.channel_id
                JOIN communications c ON c.communication_id = ccc.communication_id
                WHERE d.client_id = @ClientId
                  AND d.status = 'Exitoso'
                  AND ISNULL(d.is_test, 0) = 0
                  AND (@ExcludeStatements = 0
                       OR (ISNULL(c.is_account_statement, 0) = 0 AND ISNULL(c.is_next_month_statement, 0) = 0))
                ORDER BY d.dispatch_date DESC;";

            var parameters = new[]
            {
                new SqlParameter("@ClientId", clientId),
                new SqlParameter("@ExcludeStatements", SqlDbType.Bit) { Value = excludeStatements }
            };
            DataTable table = await _accessDB.GetTableAsync("ClientCommunications", query, parameters);

            foreach (DataRow row in table.Rows)
            {
                string rawContent = row["RawContent"] is DBNull ? "" : row["RawContent"].ToString() ?? "";
                string cleanText = System.Text.RegularExpressions.Regex.Replace(rawContent, "<.*?>", " ");
                cleanText = System.Net.WebUtility.HtmlDecode(cleanText);
                cleanText = System.Text.RegularExpressions.Regex.Replace(cleanText, @"\s+", " ").Trim();
                
                string snippet = cleanText.Length > 200 ? cleanText.Substring(0, 200) + "..." : cleanText;

                communications.Add(new ClientCommunicationDto
                {
                    Id = Convert.ToInt32(row["Id"]),
                    Date = Convert.ToDateTime(row["Date"]),
                    Type = row["Type"]?.ToString() ?? "system",
                    Subject = row["Subject"] is DBNull ? "" : row["Subject"].ToString(),
                    Snippet = snippet,
                    HasContent = Convert.ToBoolean(row["HasContent"])
                });
            }
            return communications;
        }

        #endregion

        #region 4.1 Contenido de Dispatch Individual

        public async Task<string?> GetDispatchContentAsync(int dispatchId, bool excludeStatements = false)
        {
            // Negative ids belong to external (mass) recipients.
            string table = dispatchId < 0 ? "mass_recipient_dispatches" : "dispatches";
            string query = $@"
                SELECT d.sent_content
                FROM {table} d
                WHERE d.dispatch_id = @Id
                  AND (@ExcludeStatements = 0 OR EXISTS (
                      SELECT 1
                      FROM communication_channel_content ccc
                      JOIN communications c ON c.communication_id = ccc.communication_id
                      WHERE ccc.comm_channel_content_id = d.comm_channel_content_id
                        AND ISNULL(c.is_account_statement, 0) = 0
                        AND ISNULL(c.is_next_month_statement, 0) = 0))";

            var result = await _accessDB.ExecuteScalarAsync(
                query,
                new[]
                {
                    new SqlParameter("@Id", Math.Abs(dispatchId)),
                    new SqlParameter("@ExcludeStatements", SqlDbType.Bit) { Value = excludeStatements }
                });
            return result != null && result != DBNull.Value ? result.ToString() : null;
        }

        #endregion

        #region 5. ABML de Configuraciones SMTP (Settings)

        public async Task<List<SmtpConfigurationDto>> GetAllSmtpConfigsAsync()
        {
            var list = new List<SmtpConfigurationDto>();
            string query = @"
                SELECT smtp_id, name, host, port, email, password, use_ssl,
                       enable_bcc, bcc_email, is_receipt_default
                FROM smtp_configurations
                WHERE is_active = 1
                ORDER BY smtp_id ASC";
            var dt = await _accessDB.GetTableAsync("SmtpList", query);
            
            foreach (DataRow row in dt.Rows)
            {
                list.Add(new SmtpConfigurationDto
                {
                    Id = Convert.ToInt32(row["smtp_id"]),
                    Name = row["name"].ToString(),
                    Host = row["host"].ToString(),
                    Port = Convert.ToInt32(row["port"]),
                    Email = row["email"].ToString(),
                    Password = row["password"].ToString(),
                    UseSsl = Convert.ToBoolean(row["use_ssl"]),
                    EnableBcc = row["enable_bcc"] != DBNull.Value && Convert.ToBoolean(row["enable_bcc"]),
                    BccEmail = row["bcc_email"]?.ToString() ?? "",
                    IsReceiptDefault = row["is_receipt_default"] != DBNull.Value
                        && Convert.ToBoolean(row["is_receipt_default"])
                });
            }
            return list;
        }

        public async Task<int> CreateSmtpConfigAsync(SmtpConfigurationDto dto)
        {
            await using var connection = _accessDB.GetConnectionClose();
            await connection.OpenAsync();
            await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync();
            try
            {
                if (dto.IsReceiptDefault)
                {
                    await _accessDB.ExecuteCommandTransactionAsync(
                        "UPDATE smtp_configurations SET is_receipt_default = 0 WHERE is_receipt_default = 1",
                        null,
                        connection,
                        transaction);
                }

                const string query = @"
                    INSERT INTO smtp_configurations
                        (name, host, port, email, password, use_ssl, enable_bcc, bcc_email, is_receipt_default, is_active)
                    OUTPUT INSERTED.smtp_id
                    VALUES
                        (@Name, @Host, @Port, @Email, @Password, @UseSsl, @EnableBcc, @BccEmail, @IsReceiptDefault, 1)";

                await using var command = new SqlCommand(query, connection, transaction);
                command.Parameters.AddRange(CreateSmtpParameters(dto, includeId: false));
                int newId = Convert.ToInt32(await command.ExecuteScalarAsync());
                await transaction.CommitAsync();
                return newId;
            }
            catch
            {
                await transaction.RollbackAsync();
                throw;
            }
        }

        public async Task UpdateSmtpConfigAsync(SmtpConfigurationDto dto)
        {
            await using var connection = _accessDB.GetConnectionClose();
            await connection.OpenAsync();
            await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync();
            try
            {
                if (dto.IsReceiptDefault)
                {
                    await _accessDB.ExecuteCommandTransactionAsync(
                        "UPDATE smtp_configurations SET is_receipt_default = 0 WHERE is_receipt_default = 1",
                        null,
                        connection,
                        transaction);
                }

                const string query = @"
                    UPDATE smtp_configurations
                    SET name = @Name, host = @Host, port = @Port, email = @Email, password = @Password,
                        use_ssl = @UseSsl, enable_bcc = @EnableBcc, bcc_email = @BccEmail,
                        is_receipt_default = @IsReceiptDefault
                    WHERE smtp_id = @Id";

                await _accessDB.ExecuteCommandTransactionAsync(
                    query,
                    CreateSmtpParameters(dto, includeId: true),
                    connection,
                    transaction);
                await transaction.CommitAsync();
            }
            catch
            {
                await transaction.RollbackAsync();
                throw;
            }
        }

        private static SqlParameter[] CreateSmtpParameters(SmtpConfigurationDto dto, bool includeId)
        {
            var parameters = new List<SqlParameter>
            {
                new("@Name", dto.Name),
                new("@Host", dto.Host),
                new("@Port", dto.Port),
                new("@Email", dto.Email),
                new("@Password", dto.Password),
                new("@UseSsl", dto.UseSsl),
                new("@EnableBcc", dto.EnableBcc),
                new("@BccEmail", string.IsNullOrWhiteSpace(dto.BccEmail) ? DBNull.Value : dto.BccEmail),
                new("@IsReceiptDefault", dto.IsReceiptDefault)
            };
            if (includeId)
                parameters.Insert(0, new SqlParameter("@Id", dto.Id));
            return parameters.ToArray();
        }

        public async Task DeleteSmtpConfigAsync(int id)
        {
            // Soft delete para no romper integridad referencial con historial
            string query = "UPDATE smtp_configurations SET is_active = 0 WHERE smtp_id = @Id";
            await _accessDB.ExecuteCommandAsync(query, [new SqlParameter("@Id", id)]);
        }

        #endregion
        public async Task<List<ClientRecipientDto>> GetClientsForSelectorAsync()
        {
            var list = new List<ClientRecipientDto>();
            
            string query = @"
                SELECT 
                    c.client_id AS Id,
                    c.full_name AS FullName,
                    ISNULL((SELECT STRING_AGG(NULLIF(LTRIM(RTRIM(address)), ''), ';')
                            FROM emails
                            WHERE client_id = c.client_id AND active = 1), '') AS Email,
                    c.payment_identifier AS PaymentIdentifier,
                    
                    ISNULL((
                        SELECT SUM(CASE WHEN am.movement_type = 'DEBITO' THEN -am.amount ELSE am.amount END)
                        FROM account_movements am
                        JOIN rentals r_mov ON am.rental_id = r_mov.rental_id
                        WHERE r_mov.client_id = c.client_id
                    ), 0) AS Balance,

                    ISNULL((
                        SELECT MAX(dbo.GetRentalUnpaidMonths(rental_id, CONVERT(date, DATEADD(hour, -3, GETUTCDATE())))) 
                        FROM rentals 
                        WHERE client_id = c.client_id AND active = 1
                    ), 0) AS MaxUnpaidMonths,

                    ISNULL((
                        SELECT SUM(h.amount) 
                        FROM rentals r2 
                        JOIN rental_amount_history h ON r2.rental_id = h.rental_id AND h.end_date IS NULL 
                        WHERE r2.client_id = c.client_id AND r2.active = 1
                    ), 0) AS CurrentRentAmount,

                    nextPayment.NextPaymentDate

                FROM clients c
                -- Vinculamos el alquiler activo principal para alimentar las relaciones temporales
                OUTER APPLY (
                    SELECT TOP 1 rental_id 
                    FROM rentals 
                    WHERE client_id = c.client_id AND active = 1
                ) r
                OUTER APPLY (
                    SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND ISNULL(cmb.monthly_debits, 0) > 0
                      AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                ) lastTouchedRent
                OUTER APPLY (
                    SELECT NextPaymentDate = COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), (
                        SELECT MAX(candidate.PaymentMonth)
                        FROM (VALUES
                            (DATEFROMPARTS(YEAR(DATEADD(hour, -3, GETUTCDATE())), MONTH(DATEADD(hour, -3, GETUTCDATE())), 1)),
                            (DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth))
                        ) candidate(PaymentMonth)
                    ))
                ) nextPayment
                WHERE c.active = 1
                ORDER BY c.full_name ASC";

            var dt = await _accessDB.GetTableAsync("ClientsSelector", query);

            foreach (DataRow row in dt.Rows)
            {
                list.Add(new ClientRecipientDto
                {
                    Id = Convert.ToInt32(row["Id"]),
                    FullName = row["FullName"].ToString() ?? "",
                    Email = row["Email"]?.ToString() ?? "",
                    Balance = Convert.ToDecimal(row["Balance"]),
                    MaxUnpaidMonths = Convert.ToInt32(row["MaxUnpaidMonths"]),
                    CurrentRentAmount = Convert.ToDecimal(row["CurrentRentAmount"]),
                    NextPaymentDate = row["NextPaymentDate"] != DBNull.Value ? Convert.ToDateTime(row["NextPaymentDate"]) : null,
                    PaymentIdentifier = row["PaymentIdentifier"] != DBNull.Value ? Convert.ToDecimal(row["PaymentIdentifier"]) : null
                });
            }
            return list;
        }

        public async Task<ClientFinancialDto> GetClientFinancialData(int clientId, bool isNextMonth = false)
        {
            string query = @"
                WITH CurrentRentalAmount AS (
                    SELECT h.rental_id, h.amount AS CurrentRent
                    FROM (
                        SELECT rental_id, amount,
                               ROW_NUMBER() OVER (PARTITION BY rental_id ORDER BY start_date DESC, CASE WHEN end_date IS NULL THEN 1 ELSE 0 END DESC, rental_amount_history_id DESC) as rn
                        FROM rental_amount_history WHERE start_date <= DATEADD(hour, -3, GETUTCDATE())
                    ) h WHERE h.rn = 1
                )
                SELECT
                    ISNULL(step1.UI_PreviousBalance, 0) AS UI_PreviousBalance,
                    ISNULL(step1.UI_InterestAmount, 0) AS UI_InterestAmount,
                    ISNULL(step1.UI_CurrentRent, ISNULL(cr.CurrentRent, 0)) AS UI_CurrentRent,
                    ISNULL(step1.UI_Balance, 0) AS UI_Balance,
                    
                    ISNULL(c.payment_identifier, 0) AS PaymentIdentifier,
                    ISNULL((SELECT SUM(pending_surcharge) FROM rentals WHERE client_id = c.client_id AND active = 1), 0) AS PendingSurcharge
                FROM clients c
                LEFT JOIN rentals r ON c.client_id = r.client_id AND r.active = 1
                LEFT JOIN CurrentRentalAmount cr ON r.rental_id = cr.rental_id

                OUTER APPLY (
                    SELECT TOP 1
                        MonthYearDB = cmb.month_year,
                        NetBalance = cmb.balance - cmb.paid - cmb.advanced_payment
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                    ORDER BY cmb.id DESC
                ) latest_cmb

                OUTER APPLY (
                    SELECT TOP 1
                        Id = cmb.id,
                        PrevBalDB = ISNULL(cmb.previous_balance, 0),
                        IntsDB = ISNULL(cmb.interests, 0),
                        RentDB = CASE
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 AND ISNULL(cmb.interests, 0) > 0 THEN 0
                            WHEN ISNULL(cmb.monthly_debits, 0) = 0 THEN ISNULL(cr.CurrentRent, 0)
                            ELSE cmb.monthly_debits END,
                        PaidDB = ISNULL(cmb.paid, 0),
                        AdvPayDB = ISNULL(cmb.advanced_payment, 0),
                        MonthYearDB = cmb.month_year
                    FROM client_month_balances cmb
                    WHERE cmb.rental_id = r.rental_id
                      AND (cmb.balance - cmb.paid - cmb.advanced_payment) > 0
                    ORDER BY cmb.id DESC
                ) db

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

OUTER APPLY (
                    SELECT
                        UI_CurrentRent = db.RentDB,
                        UI_InterestAmount = rawData.Raw_Interest,
                        UI_Balance = COALESCE(-(db.PrevBalDB + db.IntsDB + db.RentDB - db.PaidDB - db.AdvPayDB), -latest_cmb.NetBalance, 0),
                        UI_PreviousBalance = COALESCE(dbo.GetPaymentCollectionPreviousBalance(r.rental_id), CASE
                            WHEN db.Id IS NULL AND latest_cmb.NetBalance < 0 THEN -latest_cmb.NetBalance
                            WHEN ISNULL(db.AdvPayDB, 0) > 0 AND ISNULL(db.AdvPayDB, 0) < db.RentDB THEN ISNULL(db.AdvPayDB, 0)
                            ELSE -rawData.Raw_PrevBal
                        END)
                ) step1
                WHERE c.client_id = @ClientId;";

            var dt = await _accessDB.GetTableAsync("Financial", query, [new SqlParameter("@ClientId", clientId)]);
            var data = new ClientFinancialDto();

            if (dt.Rows.Count == 0) return data;

            decimal uiPreviousBalance = Convert.ToDecimal(dt.Rows[0]["UI_PreviousBalance"]);
            decimal uiInterestAmount = Convert.ToDecimal(dt.Rows[0]["UI_InterestAmount"]);
            decimal uiCurrentRent = Convert.ToDecimal(dt.Rows[0]["UI_CurrentRent"]);
            decimal uiBalance = Convert.ToDecimal(dt.Rows[0]["UI_Balance"]);
            
            // CORRECCIÓN 1: ToDecimal en lugar de ToInt32 para mantener los ceros y centavos
            decimal paymentIdentifier = Convert.ToDecimal(dt.Rows[0]["PaymentIdentifier"]);
            decimal pendingSurcharge = Convert.ToDecimal(dt.Rows[0]["PendingSurcharge"]);

            data.PaymentIdentifier = paymentIdentifier;
            data.Rent = uiCurrentRent;
            data.NetDebt = -uiBalance;

            // --- ESCENARIO 1: MES ACTUAL ---
            decimal currentMonthBaseDebt = uiBalance < 0 ? Math.Abs(uiBalance) : 0;
            
            // CORRECCIÓN 2: Invertimos el signo del saldo anterior. 
            // Si la UI mandaba negativo (Deuda), ahora es positivo. Si mandaba positivo (A favor), ahora es negativo.
            decimal currentMonthPrevBal = -uiPreviousBalance;

            if (!isNextMonth) 
            {
                data.PreviousBalance = currentMonthPrevBal;
                // The waiting bag is a calculation for a later debit, not posted debt.
                // Keep the normal statement aligned with the balance shown in Clients.
                data.Surcharge = uiInterestAmount;
                data.CurrentBalance = currentMonthBaseDebt > 0 ? currentMonthBaseDebt + paymentIdentifier : 0;
                return data;
            }

            // --- ESCENARIO 2: PROYECCIÓN MES SIGUIENTE ---
            DateTime argentinaNow = DateTime.UtcNow.AddHours(-3);
            DateTime currentMonthDate = new(argentinaNow.Year, argentinaNow.Month, 1);
            DateTime nextMonthDate = currentMonthDate.AddMonths(1);
            string nextMonthString = nextMonthDate.ToString("MM/yyyy");

            string checkQuery = @"
                WITH RentalProjection AS (
                    SELECT
                        TargetPreviousBalance = ISNULL(targetBalance.previous_balance, 0)
                            - ISNULL(targetBalance.advanced_payment, 0),
                        TargetInterests = ISNULL(targetBalance.interests, 0),
                        TargetRent = ISNULL(targetBalance.monthly_debits, 0),
                        TargetNetBalance = ISNULL(targetBalance.balance, 0)
                            - ISNULL(targetBalance.paid, 0)
                            - ISNULL(targetBalance.advanced_payment, 0),
                        PlannedNetBalance = plannedBalance.NetBalance,
                        NextPaymentDate = COALESCE(dbo.GetPaymentCollectionDisplayMonth(r.rental_id), CASE
                            WHEN DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth) > @CurrentMonth
                                THEN DATEADD(month, 1, lastTouchedRent.LastTouchedRentMonth)
                            ELSE @CurrentMonth
                        END)
                    FROM rentals r
                    JOIN client_month_balances targetBalance
                        ON targetBalance.rental_id = r.rental_id
                       AND targetBalance.month_year = @MonthYear
                    OUTER APPLY (
                        SELECT LastTouchedRentMonth = MAX(TRY_CONVERT(date, '01/' + cmb.month_year, 103))
                        FROM client_month_balances cmb
                        WHERE cmb.rental_id = r.rental_id
                          AND ISNULL(cmb.monthly_debits, 0) > 0
                          AND ISNULL(cmb.unpaid_rent, 0) < ISNULL(cmb.monthly_debits, 0)
                    ) lastTouchedRent
                    OUTER APPLY (
                        SELECT TOP 1
                            NetBalance = ISNULL(planMonth.balance, 0)
                                - ISNULL(planMonth.paid, 0)
                                - ISNULL(planMonth.advanced_payment, 0)
                        FROM account_movements plannedMovement
                        JOIN client_month_balances planMonth
                            ON planMonth.rental_id = plannedMovement.rental_id
                           AND TRY_CONVERT(date, '01/' + planMonth.month_year, 103)
                               = DATEFROMPARTS(YEAR(plannedMovement.movement_date), MONTH(plannedMovement.movement_date), 1)
                        WHERE plannedMovement.rental_id = r.rental_id
                          AND plannedMovement.movement_type = 'DEBITO'
                          AND plannedMovement.concept LIKE 'Alquiler % (Planificado)'
                          AND plannedMovement.movement_date >= @TargetMonth
                        ORDER BY plannedMovement.movement_date DESC,
                                 plannedMovement.movement_id DESC,
                                 planMonth.id DESC
                    ) plannedBalance
                    WHERE r.client_id = @ClientId
                      AND r.active = 1
                )
                SELECT
                    SUM(TargetPreviousBalance) AS PrevBal,
                    SUM(TargetInterests) AS Ints,
                    SUM(TargetRent) AS Rent,
                    SUM(CASE
                        WHEN NextPaymentDate <= @TargetMonth AND PlannedNetBalance IS NOT NULL
                            THEN PlannedNetBalance
                        ELSE TargetNetBalance
                    END) AS NetBalance
                FROM RentalProjection;";

            var dtNext = await _accessDB.GetTableAsync("NextMonth", checkQuery, new[] { 
                new SqlParameter("@ClientId", clientId),
                new SqlParameter("@MonthYear", nextMonthString),
                new SqlParameter("@CurrentMonth", currentMonthDate),
                new SqlParameter("@TargetMonth", nextMonthDate)
            });

            bool nextMonthExists = dtNext.Rows.Count > 0 && dtNext.Rows[0]["PrevBal"] != DBNull.Value;

            if (nextMonthExists)
            {
                data.PreviousBalance = Convert.ToDecimal(dtNext.Rows[0]["PrevBal"]);
                data.Surcharge = Convert.ToDecimal(dtNext.Rows[0]["Ints"]) + pendingSurcharge;
                
                decimal netBalanceNextMonth = Convert.ToDecimal(dtNext.Rows[0]["NetBalance"]);
                decimal nextMonthDebt = Math.Max(netBalanceNextMonth, 0) + pendingSurcharge;
                
                data.CurrentBalance = nextMonthDebt > 0 ? nextMonthDebt + paymentIdentifier : 0;
                data.Rent = Convert.ToDecimal(dtNext.Rows[0]["Rent"]);
                data.NetDebt = nextMonthDebt > 0 ? nextMonthDebt : netBalanceNextMonth;
            }
            else
            {
                var projectedRent = await CalculateProjectedNextMonthRentAsync(clientId, nextMonthDate);
                decimal projectedNextMonthRent = projectedRent.Amount;
                decimal totalProjectedDebt = 0;

                if (uiBalance < 0) 
                {
                    data.PreviousBalance = currentMonthPrevBal + uiCurrentRent;
                    data.Surcharge = uiInterestAmount + pendingSurcharge;
                    
                    totalProjectedDebt = data.PreviousBalance + data.Surcharge + projectedNextMonthRent;
                    data.NetDebt = totalProjectedDebt;
                }
                else 
                {
                    // Como uiBalance es positivo (Saldo a Favor), le ponemos un menos adelante 
                    // para que se muestre en negativo en el comprobante del mes siguiente.
                    data.PreviousBalance = -uiBalance; 
                    data.Surcharge = pendingSurcharge;
                    
                    totalProjectedDebt = projectedNextMonthRent + pendingSurcharge - uiBalance;
                    data.NetDebt = totalProjectedDebt;
                    if (totalProjectedDebt < 0) totalProjectedDebt = 0;
                }

                data.Rent = projectedNextMonthRent;
                data.RentIncreasePercentage = projectedRent.IncreasePercentage;
                data.RentIncreaseFromDefault = projectedRent.IncreaseFromDefault;
                data.CurrentBalance = totalProjectedDebt > 0 ? totalProjectedDebt + paymentIdentifier : 0;
            }

            return data;
        }

        private sealed record ProjectedRent(decimal Amount, decimal? IncreasePercentage, bool IncreaseFromDefault);

        /// <summary>
        /// Rent of the projected month for a client whose next-month balance does not exist yet.
        /// The increase follows the Finanzas rule (see <see cref="RentIncreaseRule"/>): the effective
        /// percentage of that month (see <see cref="IncreaseRule"/>), rounded up to the payment method's
        /// unit. It is applied only when the increase anchor is due, the price is not frozen, the client
        /// is not leaving (SE VA) and the month has no amount already planned. An increase that comes
        /// from the default percentage is flagged.
        /// </summary>
        private async Task<ProjectedRent> CalculateProjectedNextMonthRentAsync(int clientId, DateTime targetMonth)
        {
            decimal totalProjectedRent = 0;
            decimal? appliedPercentage = null;
            bool increaseFromDefault = false;
            EffectiveIncrease? increase = null;
            DateTime afterTargetMonth = targetMonth.AddMonths(1);

            // The amount in force during the target month; a history row that starts inside it was planned
            // ahead and already carries the increase.
            string query = @"
                SELECT
                    r.rental_id,
                    h.amount AS BaseAmount,
                    h.start_date AS HistoryStart,
                    r.increase_anchor_date AS NextIncreaseDate,
                    r.price_lock_end_date AS PriceLockEndDate,
                    ISNULL(c.departure_status, '') AS DepartureStatus,
                    ISNULL(pm.name, '') AS PaymentMethodName
                FROM rentals r
                JOIN clients c ON r.client_id = c.client_id
                CROSS APPLY (
                    SELECT TOP 1 amount, start_date
                    FROM rental_amount_history
                    WHERE rental_id = r.rental_id
                      AND start_date < @AfterTargetMonth
                      AND (end_date IS NULL OR end_date >= @TargetMonth)
                    ORDER BY start_date DESC, rental_amount_history_id DESC
                ) h
                LEFT JOIN payment_methods pm ON c.preferred_payment_method_id = pm.payment_method_id
                WHERE r.client_id = @ClientId AND r.active = 1";

            var dt = await _accessDB.GetTableAsync("ActiveRentals", query, new[]
            {
                new SqlParameter("@ClientId", clientId),
                new SqlParameter("@TargetMonth", targetMonth),
                new SqlParameter("@AfterTargetMonth", afterTargetMonth)
            });

            foreach (DataRow row in dt.Rows)
            {
                decimal baseAmount = Convert.ToDecimal(row["BaseAmount"]);
                DateTime historyStart = Convert.ToDateTime(row["HistoryStart"]);
                DateTime? anchor = row["NextIncreaseDate"] != DBNull.Value ? Convert.ToDateTime(row["NextIncreaseDate"]) : null;
                DateTime? priceLockEnd = row["PriceLockEndDate"] != DBNull.Value ? Convert.ToDateTime(row["PriceLockEndDate"]) : null;
                bool isLeaving = string.Equals(row["DepartureStatus"].ToString(), "SE_VA", StringComparison.OrdinalIgnoreCase);

                // Like Finanzas, an anchor that already passed still owes its increase in the first month charged.
                bool increaseDue = anchor.HasValue
                    && anchor.Value.Year * 12 + anchor.Value.Month <= targetMonth.Year * 12 + targetMonth.Month;
                bool priceFrozen = priceLockEnd.HasValue && priceLockEnd.Value.Date > targetMonth.Date;
                bool alreadyPlanned = historyStart >= targetMonth;

                if (!increaseDue || priceFrozen || isLeaving || alreadyPlanned)
                {
                    totalProjectedRent += baseAmount;
                    continue;
                }

                increase ??= await _daoMonthlyIncrease.GetEffectiveIncreaseForMonthAsync(targetMonth);
                decimal increased = RentIncreaseRule.Apply(baseAmount, increase.Percentage, row["PaymentMethodName"].ToString());
                if (increased > baseAmount)
                {
                    appliedPercentage ??= increase.Percentage;
                    increaseFromDefault = increase.FromDefault;
                }
                totalProjectedRent += increased;
            }

            return new ProjectedRent(totalProjectedRent, appliedPercentage, increaseFromDefault);
        }

        private decimal RoundToNearest1000(decimal amount)
        {
            if (amount == 0) return 0;

            // Math.Round con MidpointRounding.AwayFromZero asegura que los .5 suban.
            // Ej: 12500 / 1000 = 12.5 -> Round da 13 -> 13 * 1000 = 13000
            // Ej: 12499 / 1000 = 12.499 -> Round da 12 -> 12 * 1000 = 12000
            return Math.Round(amount / 1000m, MidpointRounding.AwayFromZero) * 1000m;
        }

        public async Task<bool> IsNextMonthStatementAsync(int communicationId)
        {
            string q = "SELECT is_next_month_statement FROM communications WHERE communication_id = @Id";
            var res = await _accessDB.ExecuteScalarAsync(q, [new SqlParameter("@Id", communicationId)]);
            return res != null && Convert.ToBoolean(res);
        }

        public async Task<bool> IsAccountStatementAsync(int communicationId) {
            string q = "SELECT is_account_statement FROM communications WHERE communication_id = @Id";
            var res = await _accessDB.ExecuteScalarAsync(q, [new SqlParameter("@Id", communicationId)]);
            return res != null && Convert.ToBoolean(res);
        }

        public async Task<bool> IsTestCommunicationAsync(int communicationId)
        {
            const string q = @"
                SELECT CASE
                    WHEN LEFT(LTRIM(RTRIM(title)), 8) = '[PRUEBA]' THEN 1
                    ELSE 0
                END
                FROM communications
                WHERE communication_id = @Id";

            var res = await _accessDB.ExecuteScalarAsync(q, [new SqlParameter("@Id", communicationId)]);
            return res != null && res != DBNull.Value && Convert.ToBoolean(res);
        }
    }
}
