using GuardeSoftwareAPI.Dao;
using GuardeSoftwareAPI.Dtos.Observer;
using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Middleware;
using GuardeSoftwareAPI.Utils;
using GuardeSoftwareAPI.Services.client;
using GuardeSoftwareAPI.Dtos.Client;
using Microsoft.AspNetCore.Mvc;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Authorization;

namespace GuardeSoftwareAPI.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    [Authorize]
    public class ClientController : ControllerBase
    {
        private readonly IClientService _clientService;
        private readonly DaoObserver _observerData;

        public ClientController(IClientService clientService, DaoObserver observerData)
        {
            _clientService = clientService;
            _observerData = observerData;
        }

        [HttpGet]
        public async Task<ActionResult<List<Client>>> GetClients()
        {
            try
            {
                List<Client> clients = await _clientService.GetClientsList();

                return Ok(clients);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting clients: {ex.Message}");
            }
        }

        [HttpGet("{id}/payment-method-change")]
        public async Task<IActionResult> GetPaymentMethodChangeContext(int id)
        {
            try { return Ok(await _clientService.GetPaymentMethodChangeContextAsync(id)); }
            catch (InvalidOperationException ex) { return Conflict(new { message = ex.Message }); }
        }

        [HttpPost("{id}/payment-method-change")]
        public async Task<IActionResult> ChangePaymentMethod(int id, [FromBody] ChangePaymentMethodDto request)
        {
            try { return Ok(new { message = await _clientService.ChangePaymentMethodAsync(id, request) }); }
            catch (ArgumentException ex) { return BadRequest(new { message = ex.Message }); }
            catch (InvalidOperationException ex) { return Conflict(new { message = ex.Message }); }
        }

        [HttpGet("{id}")]
        public async Task<ActionResult<Client>> GetClientById(int id)
        {
            try
            {
                List<Client> client = await _clientService.GetClientListById(id);

                if (client == null)
                {
                    return NotFound($"Client id n°{id} not found ");
                }
                return Ok(client);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting the client: {ex.Message}");
            }
        }

        [HttpPost]
        public async Task<ActionResult<Client>> CreateClient([FromBody] CreateClientDTO dto)
        {
            try
            {
                int newId = await _clientService.CreateClientAsync(dto);

                return CreatedAtAction(nameof(GetClientById), new { id = newId }, newId);
            }
            catch (InvalidOperationException ex) // Captura excepciones específicas (ej: DNI duplicado en otro cliente)
            {
                return Conflict(new { message = ex.Message });
            }
            catch (ArgumentException ex) // Captura errores de validación
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error loading the client: {ex.Message}");
            }
        }

        [HttpPut("{id}")]
        public async Task<IActionResult> UpdateClient(int id, [FromBody] CreateClientDTO dto)
        {
            // Validar que el ID de la ruta coincida si el DTO tiene ID (opcional pero bueno)
            if (dto.Id.HasValue && dto.Id.Value != id)
            {
                return BadRequest(new { message = "El ID en la ruta no coincide con el ID en el cuerpo de la solicitud." });
            }

            try
            {
                bool success = await _clientService.UpdateClientAsync(id, dto);

                if (success)
                {
                    return NoContent(); // Respuesta estándar para un PUT exitoso sin contenido que devolver
                }
                else
                {
                    // Si el servicio devuelve false, asumimos que no encontró el cliente
                    return NotFound(new { message = $"Cliente con ID {id} no encontrado." });
                }
            }
            catch (InvalidOperationException ex) // Captura excepciones específicas (ej: DNI duplicado en otro cliente)
            {
                return Conflict(new { message = ex.Message });
            }
            catch (ArgumentException ex) // Captura errores de validación
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                // Log the exception details here
                return StatusCode(500, new { message = $"Error al actualizar el cliente: {ex.Message}" });
            }
        }

        [HttpGet("detail/{id}")]
        [ObserverAccess]
        public async Task<ActionResult<GetClientDetailDTO>> GetClientDetailById(int id)
        {
            try
            {
                if (ObserverAccessMiddleware.IsObserver(HttpContext))
                    return await GetObserverClientDetail(id);

                GetClientDetailDTO clientDetail = await _clientService.GetClientDetailByIdAsync(id);

                if (clientDetail == null)
                {
                    return NotFound($"Client id n°{id} not found ");
                }
                return Ok(clientDetail);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting the client detail: {ex.Message}");
            }
        }

        [HttpGet("table")]
        [ObserverAccess]
        public async Task<IActionResult> GetClients([FromQuery] GetClientsRequestDto request)
        {
            bool observer = ObserverAccessMiddleware.IsObserver(HttpContext);
            var result = await _clientService.GetClientsTableAsync(
                observer ? ObserverClientRow.Restrict(request) : request);
            if (!observer) return Ok(result);

            return Ok(new
            {
                Items = result.Items.Select(ObserverClientRow.From),
                result.TotalCount, result.PageNumber, result.PageSize, result.TotalPages
            });
        }

        // Figures that the projected account statement would send.
        [HttpGet("projected-next-month")]
        public async Task<IActionResult> GetProjectedNextMonth(CancellationToken cancellationToken)
        {
            var result = await _clientService.GetProjectedNextMonthAsync(cancellationToken);
            return Ok(result);
        }

        [HttpGet("recipient-options")]
        public async Task<IActionResult> GetRecipientOptions()
        {
            try
            {
                // We'll create this service method next
                var names = await _clientService.GetClientRecipientNamesAsync();

                // Add the hardcoded groups
                var options = new List<string>
                {
                    "Todos los clientes",
                    "Clientes morosos",
                    "Clientes al día"
                };

                options.AddRange(names);
                return Ok(options);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }
        
        [HttpGet("search")]
        public async Task<IActionResult> SearchClients([FromQuery] string query)
        {
            try
            {
                var names = await _clientService.SearchClientNamesAsync(query);
                return Ok(names);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpDelete("{id}")]
        public async Task<IActionResult> DeactivateClient(int id)
        {
            try
            {
                await _clientService.DeactivateClientAsync(id);
                return NoContent();
            }
            catch (InvalidOperationException ex) 
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpPost("{id}/departure-action")]
        public async Task<IActionResult> ApplyDepartureAction(int id, [FromBody] ClientDepartureActionDto request)
        {
            try
            {
                await _clientService.ApplyDepartureActionAsync(id, request);
                return NoContent();
            }
            catch (KeyNotFoundException ex)
            {
                return NotFound(new { message = ex.Message });
            }
            catch (ArgumentException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = $"Error al aplicar la acción del cliente: {ex.Message}" });
            }
        }

        [HttpGet("{id}/departure-proportional-preview")]
        public async Task<IActionResult> GetDepartureProportionalPreview(int id, [FromQuery] DateTime? departureDate)
        {
            try
            {
                if (!departureDate.HasValue)
                    return BadRequest(new { message = "La fecha de salida es obligatoria." });

                var preview = await _clientService.GetDepartureProportionalPreviewAsync(id, departureDate.Value);
                return Ok(preview);
            }
            catch (KeyNotFoundException ex)
            {
                return NotFound(new { message = ex.Message });
            }
            catch (ArgumentException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = $"Error al calcular el proporcional: {ex.Message}" });
            }
        }

        [HttpGet("{id}/reactivation-context")]
        public async Task<IActionResult> GetReactivationContext(int id)
        {
            try
            {
                if (id <= 0) return BadRequest("ID de cliente inválido.");
                return Ok(await _clientService.GetReactivationContextAsync(id));
            }
            catch (KeyNotFoundException ex) { return NotFound(new { message = ex.Message }); }
            catch (InvalidOperationException ex) { return Conflict(new { message = ex.Message }); }
        }

        [HttpPut("{id}/reactivate")]
        public async Task<IActionResult> ReactivateClient(int id, [FromBody] CreateClientDTO dto)
        {
            try
            {
                if (id <= 0) return BadRequest("ID de cliente inválido.");
                
                await _clientService.ReactivateClientAsync(id, dto);
                
                return Ok(new { message = "Cliente reactivado exitosamente con nuevo contrato." });
            }
            catch (ArgumentException ex) { return BadRequest(new { message = ex.Message }); }
            catch (InvalidOperationException ex) { return Conflict(new { message = ex.Message }); }
            catch (KeyNotFoundException ex)
            {
                return NotFound(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = $"Ocurrió un error al reactivar el cliente: {ex.Message}" });
            }
        }

        [HttpGet("next-payment-identifier")]
        public async Task<IActionResult> GetNextPaymentIdentifier()
        {
            try
            {
                var nextId = await _clientService.GetNextPaymentIdentifierAsync();
                return Ok(new { nextIdentifier = nextId });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpGet("check-payment-identifier")]
        public async Task<IActionResult> CheckPaymentIdentifier([FromQuery] decimal identifier, [FromQuery] int? excludeClientId = null)
        {
            try
            {
                bool exists = await _clientService.CheckPaymentIdentifierExistsAsync(identifier, excludeClientId);
                return Ok(new { exists });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = ex.Message });
            }
        }

        [HttpGet("{id}/locker-history")]
        [ObserverAccess]
        public async Task<IActionResult> GetLockerHistory(int id)
        {
            try
            {
                var history = await _clientService.GetClientLockerHistoryAsync(id);
                return Ok(history);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al obtener historial de bauleras.", error = ex.Message });
            }
        }

        [HttpDelete("{clientId}/locker-history/{historyId}")]
        public async Task<IActionResult> DeleteLockerHistory(int clientId, int historyId)
        {
            try
            {
                await _clientService.DeleteLockerHistoryAsync(clientId, historyId);
                return NoContent();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al eliminar el historial de la baulera.", error = ex.Message });
            }
        }

        [HttpDelete("{clientId}/space-requests/{requestId}")]
        public async Task<IActionResult> DeleteSpaceRequest(int clientId, int requestId)
        {
            try
            {
                return Ok(await _clientService.DeleteSpaceRequestAsync(clientId, requestId));
            }
            catch (ArgumentException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return NotFound(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al eliminar el espacio solicitado.", error = ex.Message });
            }
        }

        [HttpPut("{id}/color")]
        public async Task<IActionResult> UpdateClientColor(int id, [FromBody] UpdateClientColorDto request)
        {
            try
            {
                await _clientService.UpdateClientColorAsync(id, request?.Color);
                return NoContent();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error interno al actualizar el color.", error = ex.Message });
            }
        }

        [HttpPut("{id}/comment")]
        public async Task<IActionResult> UpdateClientComment(int id, [FromBody] UpdateClientCommentDto request)
        {
            try
            {
                await _clientService.UpdateClientCommentAsync(id, request?.Comment);
                return NoContent();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error interno al actualizar el comentario.", error = ex.Message });
            }
        }

        [HttpPut("{id}/notes")]
        public async Task<IActionResult> UpdateClientNotes(int id, [FromBody] UpdateClientNotesDto request)
        {
            try
            {
                await _clientService.UpdateClientNotesAsync(id, request?.Notes);
                return NoContent();
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error interno al actualizar las observaciones.", error = ex.Message });
            }
        }

        [HttpGet("{clientId}/rental-amount-history")]
        public async Task<IActionResult> GetClientRentalAmountHistory(int clientId)
        {
            try
            {
                var result = await _clientService.GetClientRentalAmountHistoryAsync(clientId);
                return Ok(result);
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al obtener historial de abonos.", error = ex.Message });
            }
        }

        [HttpPost("{clientId}/rental-amount-history")]
        public async Task<IActionResult> AddClientRentalAmountEntry(int clientId, [FromBody] CreateClientRentalAmountDto request)
        {
            try
            {
                await _clientService.AddClientRentalAmountEntryAsync(clientId, request.Amount, request.Year, request.Month);
                return NoContent();
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al agregar tramo de abono.", error = ex.Message });
            }
        }

        [HttpPut("{clientId}/rental-amount-history/{histId}")]
        public async Task<IActionResult> UpdateClientRentalAmountEntry(int clientId, int histId, [FromBody] UpdateClientRentalAmountDto request)
        {
            try
            {
                await _clientService.UpdateClientRentalAmountEntryAsync(clientId, histId, request.Amount, request.Year, request.Month);
                return NoContent();
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al actualizar tramo de abono.", error = ex.Message });
            }
        }

        [HttpDelete("{clientId}/rental-amount-history/{histId}")]
        public async Task<IActionResult> DeleteClientRentalAmountEntry(int clientId, int histId)
        {
            try
            {
                await _clientService.DeleteClientRentalAmountEntryAsync(clientId, histId);
                return NoContent();
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, new { message = "Error al eliminar tramo de abono.", error = ex.Message });
            }
        }

        private async Task<ActionResult> GetObserverClientDetail(int id)
        {
            var now = TimeHelper.GetArgentinaTime();
            var payment = await _observerData.GetClientPaymentSummaryAsync(id, new DateTime(now.Year, now.Month, 1));
            if (payment == null) return NotFound(new { message = "No encontramos ese cliente." });

            var client = await _clientService.GetClientDetailByIdAsync(id);
            return Ok(ObserverClientDetail.From(client, payment));
        }
    }
}
