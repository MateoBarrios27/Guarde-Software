using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;

namespace GuardeSoftwareAPI.Dtos.MonthlyIncrease
{
    public class UpdateMonthlyIncreaseDefaultDto
    {
        // Obligatorio: sin él, un body incompleto guardaría 0.
        [JsonRequired]
        [Range(0.0, 100.0, ErrorMessage = "El porcentaje debe estar entre 0 y 100.")]
        public decimal Percentage { get; set; }
    }
}
