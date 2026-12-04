using GuardeSoftwareAPI.Dtos.Cash;
using GuardeSoftwareAPI.Services.cash;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;

namespace GuardeSoftwareAPI.Controllers
{
    [Authorize]
    [Route("api/[controller]")]
    [ApiController]
    public class CashFlowController : ControllerBase
    {
        private readonly ICashService _service;
        private readonly Microsoft.AspNetCore.SignalR.IHubContext<GuardeSoftwareAPI.Hubs.CashHub> _hubContext;
        private readonly GuardeSoftwareAPI.Hubs.CashUserResolver _userResolver;

        public CashFlowController(
            ICashService service,
            Microsoft.AspNetCore.SignalR.IHubContext<GuardeSoftwareAPI.Hubs.CashHub> hubContext,
            GuardeSoftwareAPI.Hubs.CashUserResolver userResolver)
        {
            _service = service;
            _hubContext = hubContext;
            _userResolver = userResolver;
        }

        /// <summary>Quién está haciendo el pedido, para el historial de saldos.</summary>
        private async Task<BalanceChangeActor> GetActorAsync()
        {
            var user = await _userResolver.ResolveAsync(User);
            return new BalanceChangeActor(user.BusinessUserId, user.DisplayName);
        }

        [HttpGet("items")]
        public async Task<IActionResult> GetItems([FromQuery] int month, [FromQuery] int year)
        {
            var items = await _service.GetItemsAsync(month, year);
            return Ok(items);
        }

        [HttpPost("items")]
        public async Task<IActionResult> UpsertItem([FromBody] CashFlowItemDto item, [FromQuery] int month, [FromQuery] int year)
        {
            try
            {
                int id = await _service.UpsertItemAsync(item, month, year);
                await NotifyCashUpdateAsync();
                return Ok(id);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error guardando item de caja", details = ex.Message });
            }
        }

        [HttpDelete("items/{id}")]
        public async Task<IActionResult> DeleteItem(int id)
        {
            await _service.DeleteItemAsync(id);
            await NotifyCashUpdateAsync();
            return NoContent();
        }

        [HttpGet("summary")]
        public async Task<IActionResult> GetSummary([FromQuery] int month, [FromQuery] int year)
        {
            var summary = await _service.GetMonthlySummaryAsync(month, year);
            return Ok(summary);
        }

        [HttpGet("accounts")]
        public async Task<IActionResult> GetAccounts([FromQuery] int month, [FromQuery] int year)
        {
            var accounts = await _service.GetAccountsAsync(month, year);
            return Ok(accounts);
        }

        [HttpPut("accounts/{id}")]
        public async Task<IActionResult> UpdateAccount(int id, [FromBody] UpdateAccountRequest request)
        {
            await _service.UpdateAccountBalanceAsync(id, request.Balance, await GetActorAsync(), BalanceChangeSources.FromClient(request.Source));
            await NotifyCashUpdateAsync();
            return NoContent();
        }

        /// <summary>
        /// Historial de saldos. Sin accountName: los cambios del mes/año. Con accountName: los de esa cuenta en todos
        /// los meses. Del más nuevo al más viejo, hasta take filas (máx. 500).
        /// </summary>
        [HttpGet("accounts/balance-history")]
        public async Task<IActionResult> GetAccountBalanceHistory([FromQuery] int month, [FromQuery] int year, [FromQuery] string? accountName, [FromQuery] int take = 300)
        {
            if (string.IsNullOrWhiteSpace(accountName) && (month < 1 || month > 12 || year < 2000))
                return BadRequest("Mes o año inválido.");

            var history = await _service.GetAccountBalanceHistoryAsync(month, year, accountName, take);
            return Ok(history);
        }

        [HttpPost("accounts")]
        public async Task<IActionResult> CreateAccount([FromBody] FinancialAccountDto account, [FromQuery] int month, [FromQuery] int year)
        {
            int id = await _service.CreateAccountAsync(account, month, year, await GetActorAsync());
            await NotifyCashUpdateAsync();
            return Ok(id);
        }

        [HttpDelete("accounts/{id}")]
        public async Task<IActionResult> DeleteAccount(int id)
        {
            await _service.DeleteAccountAsync(id, await GetActorAsync());
            await NotifyCashUpdateAsync();
            return NoContent();
        }

        [HttpPost("update-order")]
        public async Task<IActionResult> UpdateOrder([FromBody] List<CashItemOrderDto> itemsOrder)
        {
            if (itemsOrder == null || itemsOrder.Count == 0)
                return BadRequest("La lista de ordenamiento está vacía.");

            try
            {
                await _service.UpdateItemsOrderAsync(itemsOrder);
                await NotifyCashUpdateAsync();
                return Ok(new { message = "Orden actualizado correctamente" });
            }
            catch (Exception ex)
            {
                return StatusCode(500, "Ocurrió un error interno al guardar el orden.");
            }
        }

        [HttpPost("update-accounts-order")]
        public async Task<IActionResult> UpdateAccountOrder([FromBody] List<AccountOrderDto> accountsOrder)
        {
            if (accountsOrder == null || accountsOrder.Count == 0)
                return BadRequest("La lista de ordenamiento está vacía.");

            try
            {
                await _service.UpdateAccountsOrderAsync(accountsOrder);
                await NotifyCashUpdateAsync();
                return Ok(new { message = "Orden de cuentas actualizado correctamente" });
            }
            catch (Exception ex)
            {
                return StatusCode(500, "Ocurrió un error interno al guardar el orden de cuentas.");
            }
        }

        [HttpGet("usd-rate")]
        public async Task<IActionResult> GetUsdRate([FromQuery] int month, [FromQuery] int year)
        {
            var rate = await _service.GetUsdRateAsync(month, year);
            return Ok(rate);
        }

        [HttpPost("usd-rate")]
        public async Task<IActionResult> UpdateUsdRate([FromBody] UpdateAccountRequest request, [FromQuery] int month, [FromQuery] int year)
        {
            await _service.UpdateUsdRateAsync(request.Balance, month, year);
            await NotifyCashUpdateAsync();
            return Ok();
        }

        [HttpPut("{id}/color")]
        public async Task<IActionResult> UpdateAccountColor(int id, [FromBody] UpdateAccountColorDto request)
        {
            try
            {
                // Permitimos que request.Color sea null o vacío para resetearlo a nulo
                string? newColor = string.IsNullOrWhiteSpace(request?.Color) ? null : request.Color;

                await _service.UpdateAccountColorAsync(id, newColor);
                await NotifyCashUpdateAsync();
                
                return NoContent();
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error interno al actualizar el color: {ex.Message}");
            }
        }

        // Creamos un DTO chiquito para recibir el string
        public class UpdateAccountNameDto { public string? Name { get; set; } }

        [HttpPut("accounts/{id}/name")]
        public async Task<IActionResult> UpdateAccountName(int id, [FromBody] UpdateAccountNameDto dto)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(dto.Name)) return BadRequest("El nombre no puede estar vacío.");
                
                bool success = await _service.UpdateAccountNameAsync(id, dto.Name);
                if (!success) return NotFound("Cuenta no encontrada.");
                
                await NotifyCashUpdateAsync();
                return Ok();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al actualizar el nombre de la cuenta." });
            }
        }

        public class UpdateAccountCommentDto { public string? Comment { get; set; } }

        /// <summary>Largo máximo de la nota de una cuenta (el campo de la base es NVARCHAR(MAX): el tope es sólo de sensatez).</summary>
        private const int MaxAccountCommentLength = 2000;

        /// <summary>
        /// Guarda o borra (texto vacío) la nota de una cuenta. Es una escritura (PUT): el Observador no llega hasta acá.
        /// </summary>
        [HttpPut("accounts/{id}/comment")]
        public async Task<IActionResult> UpdateAccountComment(int id, [FromBody] UpdateAccountCommentDto dto)
        {
            try
            {
                var comment = dto?.Comment;
                if (comment != null && comment.Length > MaxAccountCommentLength)
                    return BadRequest($"La nota no puede superar los {MaxAccountCommentLength} caracteres.");

                var (found, updatedAt) = await _service.UpdateAccountCommentAsync(id, comment);
                if (!found) return NotFound("Cuenta no encontrada.");

                await NotifyCashUpdateAsync();
                return Ok(new { commentUpdatedAt = updatedAt });
            }
            catch (Exception)
            {
                return StatusCode(500, new { message = "Error al guardar la nota de la cuenta." });
            }
        }

        #region IVA Compras Endpoints

        [HttpGet("iva-compras")]
        public async Task<IActionResult> GetIvaCompras([FromQuery] int month, [FromQuery] int year)
        {
            try
            {
                var result = await _service.GetIvaComprasAsync(month, year);
                return Ok(result);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al obtener IVA Compras", details = ex.Message });
            }
        }

        [HttpPost("iva-compras")]
        public async Task<IActionResult> AddIvaCompra([FromBody] CashIVADto dto)
        {
            try
            {
                if (dto == null || dto.Amount <= 0)
                    return BadRequest("Datos de compra inválidos.");

                int id = await _service.AddIvaCompraAsync(dto);
                await NotifyCashUpdateAsync();
                return Ok(id);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al guardar IVA Compra", details = ex.Message });
            }
        }

        [HttpDelete("iva-compras/{id}")]
        public async Task<IActionResult> DeleteIvaCompra(int id)
        {
            try
            {
                await _service.DeleteIvaCompraAsync(id);
                await NotifyCashUpdateAsync();
                return Ok();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al eliminar IVA Compra", details = ex.Message });
            }
        }

        #region Reporte Histórico (BI)

        [HttpGet("historical")]
        public async Task<IActionResult> GetHistoricalReport([FromQuery] DateTime fromDate, [FromQuery] DateTime toDate)
        {
            try
            {
                // Validación básica de fechas
                if (fromDate > toDate)
                {
                    return BadRequest("La fecha 'Desde' no puede ser mayor a la fecha 'Hasta'.");
                }

                var items = await _service.GetHistoricalGroupedItemsAsync(fromDate, toDate);
                return Ok(items);
            }
            catch (ArgumentException ex)
            {
                return BadRequest(ex.Message);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al generar el reporte histórico.", details = ex.Message });
            }
        }

        #endregion

        #region Adelantos (Pagos Parciales)

        [HttpGet("items/{itemId}/advances")]
        public async Task<IActionResult> GetAdvances(int itemId)
        {
            try
            {
                var result = await _service.GetAdvancesAsync(itemId);
                return Ok(result);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al obtener adelantos", details = ex.Message });
            }
        }

        [HttpPost("items/{itemId}/advances")]
        public async Task<IActionResult> AddAdvance(int itemId, [FromBody] CashAdvanceDto dto)
        {
            try
            {
                if (dto == null || dto.Amount <= 0)
                    return BadRequest("Datos de adelanto inválidos.");

                dto.ItemId = itemId;
                int id = await _service.AddAdvanceAsync(dto);
                await NotifyCashUpdateAsync();
                return Ok(id);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al guardar adelanto", details = ex.Message });
            }
        }

        [HttpDelete("advances/{id}")]
        public async Task<IActionResult> DeleteAdvance(int id)
        {
            try
            {
                await _service.DeleteAdvanceAsync(id);
                await NotifyCashUpdateAsync();
                return Ok();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al eliminar adelanto", details = ex.Message });
            }
        }

        private async Task NotifyCashUpdateAsync()
        {
            if (_hubContext != null)
            {
                await _hubContext.Clients.All.SendAsync("CashUpdated");
            }
        }

        #endregion

        #endregion
    }
}
