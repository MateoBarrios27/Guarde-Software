using System.Threading.Tasks;
using GuardeSoftwareAPI.Dtos.AccountMovement;
using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Services.accountMovement;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace GuardeSoftwareAPI.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    [Authorize]
    public class AccountMovementController : ControllerBase
    {
        readonly IAccountMovementService _accountMovementService;
        readonly ILogger<AccountMovementController> _logger;

        public AccountMovementController(IAccountMovementService accountMovementService, ILogger<AccountMovementController> logger)
        {
            _accountMovementService = accountMovementService;
            _logger = logger;
        }

        [HttpGet]
        public async Task<ActionResult<List<AccountMovement>>> GetAccountMovements()
        {
            try
            {
                List<AccountMovement> accountMovements = await _accountMovementService.GetAccountMovementList();

                return Ok(accountMovements);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting account movements: {ex.Message}");
            }
        }

        [HttpGet("{id}")]
        public async Task<ActionResult<AccountMovement>> GetAccountMovementById(int id)
        {
            try
            {
                List<AccountMovement> accountMovement = await _accountMovementService.GetAccountMovementListByRentalId(id);

                if (accountMovement == null)
                {
                    return NotFound($"Account movement id n°{id} not found ");
                }
                return Ok(accountMovement);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting the account movement: {ex.Message}");
            }
        }    

        [HttpGet("client/{clientId:int}/movements/{movementId:int}/statistics")]
        public async Task<IActionResult> GetMovementStatistics(int clientId, int movementId)
        {
            try { return Ok(await _accountMovementService.GetMovementStatisticsAsync(clientId, movementId)); }
            catch (ArgumentException ex) { return BadRequest(new { message = ex.Message }); }
            catch (KeyNotFoundException ex) { return NotFound(new { message = ex.Message }); }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error leyendo estadísticas del movimiento {MovementId} del cliente {ClientId}.", movementId, clientId);
                return StatusCode(500, new { message = "No se pudo consultar el estado de la cuenta." });
            }
        }

        [HttpGet("client/{clientId}")]
        public async Task<IActionResult> GetMovementsByClientId(int clientId)
        {
            try
            {
                if (clientId <= 0)
                {
                    return BadRequest("El ID del cliente es inválido.");
                }

                var movements = await _accountMovementService.GetAccountMovementListByClientIdAsync(clientId);
                return Ok(movements);
            }
            catch (Exception ex)
            {
                // Log the exception (ex)
                return StatusCode(500, "Error al obtener los movimientos del cliente.");
            }
        }

        /// <summary>
        /// Elimina un movimiento de cuenta específico por su ID.
        /// </summary>
        /// <summary>
        /// Qué pasaría si se borra el movimiento (solo lectura): cuánto del débito ya está pago.
        /// </summary>
        [HttpGet("{movementId}/delete-impact")]
        public async Task<IActionResult> GetDeleteImpact(int movementId)
        {
            if (movementId <= 0) return BadRequest(new { message = "El ID de movimiento es inválido." });
            try
            {
                return Ok(await _accountMovementService.GetDeleteImpactAsync(movementId));
            }
            catch (KeyNotFoundException ex)
            {
                return NotFound(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error al calcular el impacto de borrar el movimiento {MovementId}.", movementId);
                return StatusCode(500, new { message = "No se pudo calcular el impacto del borrado." });
            }
        }

        [HttpDelete("{movementId}")]
        public async Task<IActionResult> DeleteMovement(int movementId)
        {
            try
            {
                if (movementId <= 0)
                {
                    return BadRequest("El ID de movimiento es inválido.");
                }

                var success = await _accountMovementService.DeleteAccountMovementAsync(movementId);

                if (!success)
                {
                    return NotFound("No se encontró el movimiento o no se pudo eliminar (ej. está asociado a un pago).");
                }

                return NoContent(); // Éxito (Sin contenido)
            }
            catch (InvalidOperationException ex) // Captura la regla de negocio
            {
                return Conflict(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                // Log the exception (ex)
                return StatusCode(500, "Error al eliminar el movimiento.");
            }
        }
        [HttpPost]
        public async Task<IActionResult> CreateManualMovement([FromBody] CreateAccountMovementDTO dto)
        {
            if (!ModelState.IsValid)
            {
                return BadRequest(ModelState);
            }
            try
            {
                var createdMovement = await _accountMovementService.CreateManualMovementAsync(dto);
                // Devolvemos el movimiento creado (opcional, pero bueno para el frontend)
                return Ok(createdMovement);
            }
            catch (InvalidOperationException ex) // Ej: No se encontró rental
            {
                _logger.LogWarning(ex, "Error de lógica de negocio al crear movimiento manual.");
                return BadRequest(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error al crear movimiento manual.");
                return StatusCode(500, new { message = "Error interno al crear el movimiento." });
            }
        }

        [HttpGet("payment-plan/context/{clientId:int}")]
        public async Task<IActionResult> GetPaymentPlanningContext(int clientId, [FromQuery] int months)
        {
            try
            {
                return Ok(await _accountMovementService.GetPaymentPlanningContextAsync(clientId, months));
            }
            catch (ArgumentException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return Conflict(new { message = ex.Message });
            }
        }

        [HttpPost("payment-plan")]
        public async Task<IActionResult> PlanClientPayment([FromBody] PlanClientPaymentDto dto)
        {
            try
            {
                return Ok(await _accountMovementService.PlanClientPaymentAsync(dto));
            }
            catch (ArgumentException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
            catch (InvalidOperationException ex)
            {
                return Conflict(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error al planificar el pago del cliente {ClientId}.", dto?.ClientId);
                return StatusCode(500, new { message = "No se pudo planificar el pago." });
            }
        }
    }
}
