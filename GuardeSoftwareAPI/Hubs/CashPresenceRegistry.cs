using System.Collections.Concurrent;
using System.Data;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using GuardeSoftwareAPI.Dao;

namespace GuardeSoftwareAPI.Hubs
{
    /// <summary>Usuario de la Caja resuelto desde el token (para presencia e historial de saldos).</summary>
    public sealed class CashUser
    {
        public int? BusinessUserId { get; init; }
        public string UserKey { get; init; } = string.Empty;
        public string UserName { get; init; } = string.Empty;
        public string DisplayName { get; init; } = string.Empty;
    }

    /// <summary>Resuelve el usuario del negocio (tabla users) a partir de los claims del token.</summary>
    public sealed class CashUserResolver
    {
        private readonly DaoUser _daoUser;

        public CashUserResolver(DaoUser daoUser)
        {
            _daoUser = daoUser;
        }

        public async Task<CashUser> ResolveAsync(ClaimsPrincipal? principal)
        {
            string? identityUserId = principal?.FindFirst(ClaimTypes.NameIdentifier)?.Value
                ?? principal?.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
            string userName = principal?.FindFirst("username")?.Value
                ?? principal?.Identity?.Name
                ?? "usuario";
            int? businessUserId = int.TryParse(principal?.FindFirst("businessUserId")?.Value, out int parsed) && parsed > 0
                ? parsed
                : null;
            string displayName = userName;

            if (!string.IsNullOrWhiteSpace(identityUserId))
            {
                DataTable table = await _daoUser.GetUserByIdentityUserId(identityUserId);
                if (table.Rows.Count > 0)
                {
                    DataRow row = table.Rows[0];
                    businessUserId ??= Convert.ToInt32(row["user_id"]);
                    userName = row["username"]?.ToString() ?? userName;
                    string fullName = $"{row["first_name"]} {row["last_name"]}".Trim();
                    displayName = string.IsNullOrWhiteSpace(fullName) ? userName : fullName;
                }
            }

            return new CashUser
            {
                BusinessUserId = businessUserId,
                UserKey = businessUserId?.ToString() ?? identityUserId ?? userName,
                UserName = userName,
                DisplayName = displayName
            };
        }
    }

    /// <summary>Una pestaña con la Caja abierta: qué mes mira y qué saldo está editando.</summary>
    public sealed class CashPresenceEntry
    {
        public string ConnectionId { get; init; } = string.Empty;
        public string UserKey { get; init; } = string.Empty;
        public string UserName { get; init; } = string.Empty;
        public string DisplayName { get; init; } = string.Empty;
        public int Month { get; init; }
        public int Year { get; init; }
        /// <summary>Cuenta (fila del mes) cuyo saldo tiene en foco; null si sólo está mirando.</summary>
        public int? EditingAccountId { get; init; }
        public DateTime JoinedAtUtc { get; init; }
        public DateTime? EditingSinceUtc { get; init; }
    }

    /// <summary>
    /// Presencia en memoria de la Caja: quién la tiene abierta y en qué input de saldo está.
    /// Igual que PaymentPresenceRegistry, vive en el proceso (una sola instancia del backend).
    /// </summary>
    public sealed class CashPresenceRegistry
    {
        private readonly ConcurrentDictionary<string, CashPresenceEntry> _entries = new();

        public void Join(string connectionId, CashUser user, int month, int year)
        {
            _entries.AddOrUpdate(
                connectionId,
                _ => new CashPresenceEntry
                {
                    ConnectionId = connectionId,
                    UserKey = user.UserKey,
                    UserName = user.UserName,
                    DisplayName = user.DisplayName,
                    Month = month,
                    Year = year,
                    JoinedAtUtc = DateTime.UtcNow
                },
                (_, current) => Copy(current, month, year, editingAccountId: null, editingSinceUtc: null));
        }

        /// <summary>Marca el input en foco. Devuelve false si la pestaña no se unió antes.</summary>
        public bool Focus(string connectionId, int accountId)
        {
            if (!_entries.TryGetValue(connectionId, out var current)) return false;
            if (current.EditingAccountId == accountId) return false;
            _entries[connectionId] = Copy(current, current.Month, current.Year, accountId, DateTime.UtcNow);
            return true;
        }

        /// <summary>Saca el foco. Con accountId sólo lo saca si es esa cuenta (un blur tardío no borra un foco nuevo).</summary>
        public bool Blur(string connectionId, int? accountId)
        {
            if (!_entries.TryGetValue(connectionId, out var current) || current.EditingAccountId is null) return false;
            if (accountId is not null && current.EditingAccountId != accountId) return false;
            _entries[connectionId] = Copy(current, current.Month, current.Year, null, null);
            return true;
        }

        public bool Remove(string connectionId) => _entries.TryRemove(connectionId, out _);

        public IReadOnlyList<CashPresenceEntry> Snapshot() =>
            _entries.Values.OrderBy(entry => entry.JoinedAtUtc).ToArray();

        private static CashPresenceEntry Copy(CashPresenceEntry current, int month, int year, int? editingAccountId, DateTime? editingSinceUtc) => new()
        {
            ConnectionId = current.ConnectionId,
            UserKey = current.UserKey,
            UserName = current.UserName,
            DisplayName = current.DisplayName,
            Month = month,
            Year = year,
            EditingAccountId = editingAccountId,
            EditingSinceUtc = editingSinceUtc,
            JoinedAtUtc = current.JoinedAtUtc
        };
    }
}
