public class CashFlowItemDto {
    public int Id { get; set; }
    public DateTime? Date { get; set; }
    public string Description { get; set; } = string.Empty;
    public string? Comment { get; set; } = string.Empty;
    public decimal Depo { get; set; }
    public decimal Casa { get; set; }
    public bool IsPaid { get; set; }
    public decimal Retiros { get; set; }
    public decimal Extras { get; set; }
    public decimal Iaia { get; set; }
    // Montos cargados en dólares, por celda. null = la celda está en pesos.
    // Con valor, el monto en pesos de esa columna es UsdX * cotización del mes (lo recalcula el backend).
    public decimal? UsdDepo { get; set; }
    public decimal? UsdCasa { get; set; }
    public decimal? UsdRetiros { get; set; }
    public decimal? UsdIaia { get; set; }
    public int DisplayOrder { get; set; }
    public int ReplicationState { get; set; }
    public string? Color { get; set; }
    public bool HasAdvances { get; set; }
    public decimal TotalAdvances { get; set; }
    public DateTime? CommentUpdatedAt { get; set; }
}