namespace GuardeSoftwareAPI.Dtos.Cash
{
    /// <summary>Un cambio de saldo de una cuenta de Caja (tabla financial_account_balance_history).</summary>
    public class AccountBalanceHistoryDto
    {
        public int Id { get; set; }
        public int AccountId { get; set; }
        public string AccountName { get; set; } = string.Empty;
        public string Currency { get; set; } = "ARS";
        public int Month { get; set; }
        public int Year { get; set; }
        public decimal PreviousBalance { get; set; }
        public decimal NewBalance { get; set; }
        public decimal Delta => NewBalance - PreviousBalance;
        public string Source { get; set; } = "edit";
        public int? UserId { get; set; }
        public string UserName { get; set; } = "Sin usuario";
        /// <summary>Momento del cambio en UTC (se serializa con «Z»).</summary>
        public DateTime ChangedAt { get; set; }
    }

    /// <summary>Quién hace un cambio de saldo; se copia al historial.</summary>
    public sealed record BalanceChangeActor(int? UserId, string? DisplayName);

    public static class BalanceChangeSources
    {
        public const string Edit = "edit";
        public const string Clear = "clear";
        public const string Undo = "undo";
        public const string Redo = "redo";
        public const string Create = "create";
        public const string Delete = "delete";

        /// <summary>Normaliza el origen que manda el cliente; sólo acepta los de edición manual.</summary>
        public static string FromClient(string? source) => source?.Trim().ToLowerInvariant() switch
        {
            Clear => Clear,
            Undo => Undo,
            Redo => Redo,
            _ => Edit
        };
    }
}
