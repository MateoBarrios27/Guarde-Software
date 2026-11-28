using System;

namespace GuardeSoftwareAPI.Dtos.Payment
{
    public class PaymentIncreaseDto
    {
        public int Year { get; set; }
        public int Month { get; set; }
        public decimal Percentage { get; set; }
        public decimal NewRentAmount { get; set; }
    }
    public class CreatePaymentTransaction{

        //payment
        public int PaymentMethodId { get; set; }
        public int ClientId { get; set; }
        //account movements 
        // public int RentalId {get; set;} Para mayor sostenibilidad a largo plazo el rentalId correspondiente al cliente se obtiene en el back
        public String MovementType { get; set; } = string.Empty;
        public String? Concept { get; set; } = string.Empty;
        //for payment and acc movements
        public Decimal Amount { get; set; }
        public DateTime Date { get; set; }

        //for logical of advance payments
        public bool IsAdvancePayment { get; set; }
        public int? AdvanceMonths { get; set; }

        //for commission
        public decimal? CommissionAmount { get; set; }
        public string? CommissionConcept { get; set; }
        public decimal? IncreasePercentage { get; set; }
        public decimal? NewRentAmount { get; set; }
        public string? FutureDebitAction { get; set; }
        public string? PaymentDecisionToken { get; set; }
        public bool SkipFutureProjection { get; set; } = false;
        public List<PaymentIncreaseDto> AppliedIncreases { get; set; } = new List<PaymentIncreaseDto>();
        public string? SurchargeAction { get; set; }
        public decimal? SurchargeAmount { get; set; }
        public bool SurchargeAmountWasOverridden { get; set; }
        public string? ExpectedPaymentStateToken { get; set; }
        // Internal sync metadata; direct payment requests cannot supply these properties.
        [System.Text.Json.Serialization.JsonIgnore]
        public Guid? OfflineLocalId { get; set; }
        [System.Text.Json.Serialization.JsonIgnore]
        public string? OfflineRequestHash { get; set; }
        [System.Text.Json.Serialization.JsonIgnore]
        public int? RegisteredPaymentId { get; set; }
        // Detalle completo de la imputación para el recibo (el concepto guardado puede abreviarse).
        [System.Text.Json.Serialization.JsonIgnore]
        public List<PaymentReceiptLine>? ReceiptLines { get; set; }
    }

    public sealed record PaymentReceiptLine(string Description, decimal Amount);
}
