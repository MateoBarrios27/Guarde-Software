namespace GuardeSoftwareAPI.Dtos.MonthlyIncrease
{
    public class MonthlyIncreaseDefaultDto
    {
        public decimal Percentage { get; set; }
        /// Falso cuando no hay un predeterminado guardado y se informa el 10 % de siempre.
        public bool IsStored { get; set; }
    }
}
