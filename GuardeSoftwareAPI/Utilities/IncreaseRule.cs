namespace GuardeSoftwareAPI.Utils
{
    /// <summary>
    /// Porcentaje de aumento que rige un mes. FromDefault indica que el mes no tiene
    /// porcentaje propio y se usa el predeterminado.
    /// </summary>
    public sealed record EffectiveIncrease(decimal Percentage, bool FromDefault);

    /// <summary>
    /// Fuente única del porcentaje efectivo de un mes: la fila del mes (aunque valga 0);
    /// si no hay fila, el predeterminado guardado (aunque valga 0); si no hay predeterminado, 10.
    /// </summary>
    public static class IncreaseRule
    {
        public const decimal DefaultPercentage = 10m;
        public const decimal MaxPercentage = 100m;

        public static EffectiveIncrease Resolve(decimal? monthPercentage, decimal? storedDefault)
        {
            return monthPercentage.HasValue
                ? new EffectiveIncrease(monthPercentage.Value, false)
                : new EffectiveIncrease(storedDefault ?? DefaultPercentage, true);
        }
    }
}
