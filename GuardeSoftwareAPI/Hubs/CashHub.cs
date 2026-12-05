using Microsoft.AspNetCore.SignalR;

namespace GuardeSoftwareAPI.Hubs
{
    /// <summary>
    /// Hub de SignalR para la sincronización en tiempo real de la Caja (Cash).
    /// Además de avisar cambios (CashUpdated), lleva la presencia: quién tiene la Caja abierta y quién está
    /// editando el saldo de cada cuenta (CashPresenceChanged, con la foto completa).
    /// </summary>
    public class CashHub : Hub
    {
        private readonly ILogger<CashHub> _logger;
        private readonly CashPresenceRegistry _registry;
        private readonly CashUserResolver _userResolver;

        public CashHub(ILogger<CashHub> logger, CashPresenceRegistry registry, CashUserResolver userResolver)
        {
            _logger = logger;
            _registry = registry;
            _userResolver = userResolver;
        }

        public override async Task OnConnectedAsync()
        {
            _logger.LogInformation("Cliente de Caja conectado: {ConnectionId}", Context.ConnectionId);
            await base.OnConnectedAsync();
        }

        public override async Task OnDisconnectedAsync(Exception? exception)
        {
            _logger.LogInformation("Cliente de Caja desconectado: {ConnectionId}", Context.ConnectionId);
            if (_registry.Remove(Context.ConnectionId))
            {
                await BroadcastPresenceAsync();
            }
            await base.OnDisconnectedAsync(exception);
        }

        /// <summary>La pestaña abre (o cambia) el mes de la Caja. Devuelve la presencia actual.</summary>
        public async Task<IReadOnlyList<CashPresenceEntry>> JoinCash(int month, int year)
        {
            if (month < 1 || month > 12 || year < 2000)
            {
                throw new HubException("El período de la Caja no es válido.");
            }

            var user = await _userResolver.ResolveAsync(Context.User);
            _registry.Join(Context.ConnectionId, user, month, year);
            await BroadcastPresenceAsync();
            return _registry.Snapshot();
        }

        public async Task LeaveCash()
        {
            if (_registry.Remove(Context.ConnectionId))
            {
                await BroadcastPresenceAsync();
            }
        }

        /// <summary>El usuario hizo foco en el input de saldo de una cuenta.</summary>
        public async Task FocusAccount(int accountId)
        {
            if (accountId > 0 && _registry.Focus(Context.ConnectionId, accountId))
            {
                await BroadcastPresenceAsync();
            }
        }

        /// <summary>El usuario dejó el input de saldo (accountId opcional para ignorar blurs tardíos).</summary>
        public async Task BlurAccount(int? accountId)
        {
            if (_registry.Blur(Context.ConnectionId, accountId))
            {
                await BroadcastPresenceAsync();
            }
        }

        private Task BroadcastPresenceAsync()
        {
            return Clients.All.SendAsync("CashPresenceChanged", _registry.Snapshot());
        }
    }
}
