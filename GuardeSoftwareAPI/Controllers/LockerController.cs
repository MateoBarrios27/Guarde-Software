using GuardeSoftwareAPI.Middleware;
using GuardeSoftwareAPI.Entities;
using GuardeSoftwareAPI.Services.locker;
using Microsoft.AspNetCore.Mvc;
using GuardeSoftwareAPI.Dtos.Locker;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Data.SqlClient;

namespace GuardeSoftwareAPI.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    [Authorize]
    public class LockerController : ControllerBase
    {
        private readonly ILockerService _lockerService;

        public LockerController(ILockerService lockerService)
        {
            _lockerService = lockerService;
        }
        
        [HttpGet]
        [ObserverAccess]
        public async Task<ActionResult<List<Locker>>> GetLockers()
        {
            try
            {
                List<Locker> lockers = await _lockerService.GetLockersList();
                if (ObserverAccessMiddleware.IsObserver(HttpContext))
                    return Ok(lockers.Select(locker => new
                    {
                        locker.Id, locker.WarehouseId, locker.LockerTypeId, locker.RentalId,
                        locker.Identifier, locker.Features, locker.Status, locker.ClientName,
                        locker.ClientNames, locker.IsFreeSpace,
                        Clients = locker.Clients.Select(client => new { client.Id, client.FullName })
                    }));
                return Ok(lockers);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting lockers: {ex.Message}");
            }
        }

        [HttpGet("{id}", Name = "GetLockerById")]
        public async Task<ActionResult<Locker>> GetLockersById(int id)
        {
            try
            {
                List<Locker> locker = await _lockerService.GetLockerListById(id);

                if (locker == null)
                {
                    return NotFound($"locker id {id} not found");
                }
                return Ok(locker);
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error getting the locker: {ex.Message}");
            }
        }

        [HttpGet("{id:int}/client-history")]
        [ObserverAccess]
        public async Task<ActionResult<List<LockerClientHistoryDto>>> GetClientHistory(int id)
        {
            if (id <= 0) return BadRequest(new { message = "El identificador de la baulera no es válido." });
            try
            {
                var history = await _lockerService.GetLockerClientHistoryAsync(id);
                if (history != null && ObserverAccessMiddleware.IsObserver(HttpContext))
                    foreach (var item in history) item.PaymentIdentifier = null;
                return history == null
                    ? NotFound(new { message = "La baulera ya no está disponible." })
                    : Ok(history);
            }
            catch (Exception)
            {
                return StatusCode(500, new { message = "No se pudo consultar el historial de clientes de la baulera." });
            }
        }

        [HttpPost]
        [ObserverAccess]
        public async Task<IActionResult> CreateLocker([FromBody] CreateLockerDTO LockerToCreate)
        {
            if (LockerToCreate == null)
                return BadRequest(new { message = "Invalid locker data." });

            if (ObserverAccessMiddleware.IsObserver(HttpContext) &&
                (string.IsNullOrWhiteSpace(LockerToCreate.Identifier) || !IsValidStatus(LockerToCreate.Status)))
                return BadRequest(new { message = "Ingresá un nombre y un estado válido." });

            Locker locker = new()
            {
                WarehouseId = LockerToCreate.WarehouseId,
                LockerTypeId = LockerToCreate.LockerTypeId,
                Identifier = LockerToCreate.Identifier,
                Features = LockerToCreate.Features,
                Status = LockerToCreate.Status,
                IsFreeSpace = LockerToCreate.IsFreeSpace
            };

            try
            {
                locker = await _lockerService.CreateLocker(locker);
                return CreatedAtAction(nameof(GetLockersById), new { id = locker.Id }, locker);
            }
            catch (SqlException ex) when (ex.Number is 2601 or 2627)
            {
                return Conflict(new { message = "Ya existe una baulera activa con ese identificador." });
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error creating locker: {ex.Message}");
            }
        }

        [HttpDelete("{id}")]
        [ObserverAccess]
        public async Task<IActionResult> DeleteLocker(int id)
        {
            if (id <= 0) return BadRequest(new { message = "Seleccioná una baulera válida." });

            bool observer = ObserverAccessMiddleware.IsObserver(HttpContext);
            bool deleted = await _lockerService.DeleteLocker(id, requireUnassigned: observer);
            if (observer && !deleted)
                return Conflict(new { message = "La baulera ya no está disponible para dar de baja. Revisá si tiene clientes asignados." });

            if (deleted)
                return Ok(new { message = "Locker deleted successfully." });
            else
                return NotFound(new { message = "No Locker found with the given ID." });
        }


        [HttpPut("{id}")]
        [ObserverAccess]
        public async Task<IActionResult> UpdateLocker(int id, [FromBody] UpdateLockerDto dto)
        {
            if (dto == null)
                return BadRequest(new { message = "Invalid locker ID." });
            if (ObserverAccessMiddleware.IsObserver(HttpContext) &&
                (!IsValidStatus(dto.Status) || string.IsNullOrWhiteSpace(dto.ExpectedStatus)))
                return BadRequest(new { message = "Elegí un estado válido y volvé a abrir la baulera si se actualizó." });

            try
            {
                bool updated = await _lockerService.UpdateLocker(id,dto);

                if (updated)
                    return Ok(new { message = "Locker updated successfully." });
                else
                    return NotFound(new { message = $"No locker found with ID {id}." });
            }
            catch (InvalidOperationException ex)
            {
                return Conflict(new { message = ex.Message });
            }
            catch (SqlException ex) when (ObserverAccessMiddleware.IsObserver(HttpContext) && ex.Number is 1205 or 1222)
            {
                return Conflict(new { message = "Hubo otro cambio al mismo tiempo. Volvé a abrir la baulera." });
            }
            catch (SqlException ex) when (ex.Number is 2601 or 2627)
            {
                return Conflict(new { message = "Ya existe una baulera activa con ese identificador." });
            }
            catch (SqlException ex) when (ex.Number is 51020 or 51021)
            {
                return Conflict(new { message = ex.Message });
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error updating locker: {ex.Message}");
            }
        }

        private static bool IsValidStatus(string? status) =>
            status is "DISPONIBLE" or "OCUPADO" or "MANTENIMIENTO" or "POR LIBERARSE";

        [HttpPatch("{id}")]
        public async Task<IActionResult> UpdateLockerStatus(int id, [FromBody] UpdateLockerStatusDto dto)
        {
            if (dto == null)
                return BadRequest(new { message = "Invalid locker ID." });

            try
            {
                bool updated = await _lockerService.UpdateLockerStatus(id,dto);

                if (updated)
                    return Ok(new { message = "Locker updated successfully." });
                else
                    return NotFound(new { message = $"No locker found with ID {id}." });
            }
            catch (Exception ex)
            {
                return StatusCode(500, $"Error updating locker: {ex.Message}");
            }
        }
    }
}
