namespace GuardeSoftwareAPI.Dtos.Cash
{
    public class UpdateAccountRequest
    {
        public decimal Balance { get; set; }

        /// <summary>
        /// Origen del cambio para el historial de saldos: edit (por defecto), clear, undo o redo.
        /// Cualquier otro valor se guarda como edit.
        /// </summary>
        public string? Source { get; set; }
    }
}
