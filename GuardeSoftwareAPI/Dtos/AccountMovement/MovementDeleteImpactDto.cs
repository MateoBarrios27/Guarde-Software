namespace GuardeSoftwareAPI.Dtos.AccountMovement
{
    /// <summary>Qué pasa si se borra un movimiento. Solo lectura, calculado con la cascada actual.</summary>
    public class MovementDeleteImpactDto
    {
        public int MovementId { get; set; }
        public string MovementType { get; set; } = string.Empty;
        public string Concept { get; set; } = string.Empty;
        public decimal Amount { get; set; }
        public bool IsRentDebit { get; set; }
        public bool IsPlanned { get; set; }
        public bool IsPaymentCredit { get; set; }
        /// <summary>Parte del débito que ya cubren los pagos; al borrarlo queda a favor del cliente.</summary>
        public decimal CoveredAmount { get; set; }
    }
}
