using GuardeSoftwareAPI.Dao;
using Microsoft.AspNetCore.Authorization;

namespace GuardeSoftwareAPI.Middleware;

public sealed class ObserverAccessMiddleware(RequestDelegate next)
{
    private const string Role = "Observador";
    private static readonly object ObserverKey = new();

    public static bool IsObserver(HttpContext context) => context.Items.ContainsKey(ObserverKey);

    public async Task InvokeAsync(HttpContext context, DaoUser users)
    {
        var endpoint = context.GetEndpoint();
        if (context.User.Identity?.IsAuthenticated != true
            || (!context.Request.Path.StartsWithSegments("/api") && !context.Request.Path.StartsWithSegments("/hubs"))
            || endpoint?.Metadata.GetMetadata<IAllowAnonymous>() != null)
        {
            await next(context);
            return;
        }

        var userIdClaim = context.User.FindFirst("businessUserId")?.Value;
        var currentRole = int.TryParse(userIdClaim, out int userId) && userId > 0
            ? await users.GetActiveBusinessUserTypeAsync(userId)
            : null;
        if (string.IsNullOrWhiteSpace(currentRole))
        {
            await DenyAsync(context);
            return;
        }

        if (IsObserverRole(currentRole) || IsObserverRole(context.User.FindFirst("businessUserTypeName")?.Value))
        {
            if (endpoint?.Metadata.GetMetadata<ObserverAccessAttribute>() == null)
            {
                await DenyAsync(context);
                return;
            }
            context.Items[ObserverKey] = true;
            context.Response.Headers.CacheControl = "no-store";
        }

        await next(context);
    }

    internal static bool IsObserverRole(string? role) =>
        string.Equals(role?.Trim(), Role, StringComparison.OrdinalIgnoreCase);

    private static async Task DenyAsync(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsJsonAsync(new { message = "Tu usuario no tiene acceso a esta operación." });
    }
}
