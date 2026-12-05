using GuardeSoftwareAPI.Dtos.Observer;
using GuardeSoftwareAPI.Middleware;
using GuardeSoftwareAPI.Services.client;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;

namespace GuardeSoftwareAPI.Controllers;

[Authorize]
[ApiController]
[Route("api/observer")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class ObserverController(IClientService clients) : ControllerBase
{
    [HttpPut("clients/{id:int:min(1)}/lockers")]
    [ObserverAccess]
    public async Task<IActionResult> UpdateClientLockers(int id, UpdateObserverLockersRequest request)
    {
        try
        {
            int userId = int.Parse(User.FindFirst("businessUserId")!.Value);
            await clients.UpdateAssignedLockersAsync(id, request, userId);
            return NoContent();
        }
        catch (ArgumentException ex) { return BadRequest(new { message = ex.Message }); }
        catch (InvalidOperationException ex) { return Conflict(new { message = ex.Message }); }
        catch (SqlException ex) when (ex.Number is 1205 or 1222)
        {
            return Conflict(new { message = "Hubo otro cambio al mismo tiempo. Volvé a abrir la selección y revisá las bauleras." });
        }
    }
}
