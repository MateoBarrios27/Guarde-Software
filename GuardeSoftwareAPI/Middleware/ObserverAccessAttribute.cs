namespace GuardeSoftwareAPI.Middleware;

/// <summary>Marks an action whose inputs and response have been reviewed for Observador.</summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class ObserverAccessAttribute : Attribute;
