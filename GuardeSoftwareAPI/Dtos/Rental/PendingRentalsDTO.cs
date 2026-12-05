public class PendingRentalDTO
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string ClientName { get; set; } = string.Empty;
    public decimal PaymentIdentifier {get; set;}
    public int MonthsUnpaid { get; set; }
    public decimal Balance { get; set; }
    public decimal PreviousBalance { get; set; }
    public decimal CurrentRent { get; set; }
    public string LockerIdentifiers { get; set; } = string.Empty;
    public int? PreferredPayment{ get; set; }
    public DateTime? IncreaseAnchorDate { get; set; }
    public int IncreaseFrequencyMonths { get; set; }
    public string? LastGeneratedMonthYear { get; set; }
    public bool? LastRentPending { get; set; }
    public string? FirstOpenRentMonth { get; set; }
    public decimal? PendingSurcharge { get; set; }
    public decimal? InterestAmount { get; set; }
    public DateTime? NextPaymentDay { get; set; }
}
