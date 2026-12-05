namespace GuardeSoftwareAPI.Entities
{
    public class Client
    {
        public int? Id { get; set; }
        public decimal? PaymentIdentifier { get; set; }
        public string FullName { get; set; } = string.Empty;
        public DateTime RegistrationDate { get; set; }
        public string? Notes { get; set; } = string.Empty;
        public string? Dni { get; set; } = string.Empty;
        public string? Cuit { get; set; } = string.Empty;
        public int? PreferredPaymentMethodId { get; set; }
        public string? IvaCondition { get; set; } = string.Empty;
        public int? BillingTypeId { get; set; }
        public int IncreaseFrequencyMonths { get; set; }
        public bool IsSixMonthPromotion { get; set; }
        public decimal? InitialAmount { get; set; }
        public bool ReceiveCommunications { get; set; } = true;
        public bool? Active { get; set; }
        public string? DepartureStatus { get; set; }
        public decimal? Balance {get; set;}
        public decimal? PreviousBalance { get; set; }
        public decimal? CurrentRent { get; set; }
        public DateTime? IncreaseAnchorDate { get; set; }
        public decimal? PendingSurcharge { get; set; }
        public decimal? InterestAmount { get; set; }
        public string? LastGeneratedMonthYear { get; set; }
        public bool? LastRentPending { get; set; }
        public string? FirstOpenRentMonth { get; set; }
        public DateTime? NextPaymentDay { get; set; }
        public decimal? PlannedPaymentAmount { get; set; }
        public bool HasPlannedPayment { get; set; }
        public string? Color { get; set; }
        public string? Comment { get; set; }
        public DateTime? CommentUpdatedAt { get; set; }
    }
}
