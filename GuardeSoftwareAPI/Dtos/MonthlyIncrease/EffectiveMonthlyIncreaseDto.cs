namespace GuardeSoftwareAPI.Dtos.MonthlyIncrease
{
    public class EffectiveMonthlyIncreaseDto
    {
        /// Mes en formato 'YYYY-MM'.
        public string Month { get; set; } = string.Empty;
        public decimal Percentage { get; set; }
        public bool FromDefault { get; set; }
    }
}
