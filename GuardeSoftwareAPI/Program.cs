using GuardeSoftwareAPI.Dao;
using GuardeSoftwareAPI.Hubs;
using System.Data;
using GuardeSoftwareAPI.Services.accountMovement;
using GuardeSoftwareAPI.Services.activityLog;
using GuardeSoftwareAPI.Services.address;
using GuardeSoftwareAPI.Services.client;
using GuardeSoftwareAPI.Services.clientIncreaseRegimen;
using GuardeSoftwareAPI.Services.email;
using GuardeSoftwareAPI.Services.increaseRegimen;
using GuardeSoftwareAPI.Services.locker;
using GuardeSoftwareAPI.Services.lockerType;
using GuardeSoftwareAPI.Services.payment;
using GuardeSoftwareAPI.Services.paymentMethod;
using GuardeSoftwareAPI.Services.rental;
using GuardeSoftwareAPI.Services.rentalAmountHistory;
using GuardeSoftwareAPI.Services.user;
using GuardeSoftwareAPI.Services.userType;
using GuardeSoftwareAPI.Services.warehouse;
using Quartz;
using GuardeSoftwareAPI.Jobs;
using GuardeSoftwareAPI.Services.phone;
using GuardeSoftwareAPI.Services.communication;
using GuardeSoftwareAPI.Services.billingType;
using GuardeSoftwareAPI.Services.monthlyIncrease;
using GuardeSoftwareAPI.Services.monthlyInterest;
using GuardeSoftwareAPI.Services.communicationTemplate;
using GuardeSoftwareAPI.Services.statistics;
using GuardeSoftwareAPI.Services.auth;

using GuardeSoftwareAPI.Auth;

using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using System.Text;
using System.Globalization;
using GuardeSoftwareAPI.Services.cash;
using GuardeSoftwareAPI.Services.clientMonthBalance;
using GuardeSoftwareAPI.Services.sync;
using GuardeSoftwareAPI.Services.massCommunicationRecipient;
using GuardeSoftwareAPI.Services.notification;
using GuardeSoftwareAPI.Middleware;
using GuardeSoftwareAPI.Services.chat;
using Microsoft.AspNetCore.HttpOverrides;



var builder = WebApplication.CreateBuilder(args);

// Add services to the container.

builder.Services.AddControllers();
builder.Services.AddHttpContextAccessor();
// Learn more about configuring Swagger/OpenAPI at https://aka.ms/aspnetcore/swashbuckle
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowAngular",
        policy =>
        {
            policy.WithOrigins(
                    "http://localhost:4200", 
                    "http://filgueira.ar", 
                    "https://filgueira.ar", 
                    "http://www.filgueira.ar", 
                    "https://www.filgueira.ar", 
                    "http://200.58.127.32",
                    "https://200.58.127.32"
                  )
                  .AllowAnyHeader()
                  .AllowAnyMethod()
                  .AllowCredentials();
        });

    // API pública del chat de la web (Wix): otra política, otros orígenes, sin credenciales.
    options.AddPolicy(PublicChatPolicy.Name,
        policy => PublicChatPolicy.ConfigureCors(policy, builder.Configuration));
});

builder.Services.AddRateLimiter(PublicChatPolicy.ConfigureRateLimiter);

// --- SignalR (para alertas en tiempo real y futuros webhooks) ---
builder.Services.AddSignalR();

// DbContext para Identity (usa la connection string del appsettings.json)
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");

builder.Services.AddDbContext<AppIdentityDbContext>(options =>
    options.UseSqlServer(connectionString));

// Configuración de Identity
builder.Services.AddIdentity<ApplicationUser, IdentityRole>(options =>
{
    options.Password.RequiredLength = 6;
    options.Password.RequireNonAlphanumeric = false;
    options.Password.RequireUppercase = false;
    options.User.RequireUniqueEmail = true;
})
.AddEntityFrameworkStores<AppIdentityDbContext>()
.AddDefaultTokenProviders();

// ---------- JWT AUTHENTICATION ----------

var jwtSection = builder.Configuration.GetSection("Jwt");
builder.Services.Configure<JwtOptions>(jwtSection);

var jwtKey = jwtSection["Key"] ?? throw new InvalidOperationException("JWT Key is missing");
var keyBytes = Encoding.UTF8.GetBytes(jwtKey);

builder.Services
    .AddAuthentication(options =>
    {
        options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
        options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
    })
    .AddJwtBearer(options =>
    {
        options.SaveToken = true;
        options.Events = new JwtBearerEvents
        {
            OnMessageReceived = context =>
            {
                var accessToken = context.Request.Query["access_token"];
                var requestPath = context.HttpContext.Request.Path;

                if (!string.IsNullOrWhiteSpace(accessToken) && requestPath.StartsWithSegments("/hubs"))
                {
                    context.Token = accessToken;
                }

                return Task.CompletedTask;
            }
        };
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidIssuer = jwtSection["Issuer"],
            ValidateAudience = true,
            ValidAudience = jwtSection["Audience"],
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(keyBytes),
            ValidateLifetime = true
        };
    });

// Registramos el generador de tokens
builder.Services.AddScoped<IJwtTokenGenerator, JwtTokenGenerator>();

builder.Services.AddScoped<AccessDB>();
builder.Services.AddScoped<DaoUser>();
builder.Services.AddScoped<DaoObserver>();
builder.Services.AddScoped<DaoNotification>();
//SERVICES
builder.Services.AddScoped<IAccountMovementService, AccountMovementService>();
builder.Services.AddScoped<IActivityLogService, ActivityLogService>();
builder.Services.AddScoped<IAddressService, AddressService>();
builder.Services.AddScoped<IBillingTypeService, BillingTypeService>();
builder.Services.AddScoped<IClientService, ClientService>();
builder.Services.AddScoped<IClientIncreaseRegimenService, ClientIncreaseRegimenService>();
builder.Services.AddScoped<ICommunicationService, CommunicationService>();
builder.Services.AddScoped<IReceiptSmtpConfigurationProvider, ReceiptSmtpConfigurationProvider>();
builder.Services.AddScoped<IReceiptDeliveryService, ReceiptDeliveryService>();
builder.Services.AddScoped<IEmailService, EmailService>();
builder.Services.AddScoped<IMassCommunicationRecipientService, MassCommunicationRecipientService>();
builder.Services.AddScoped<IIncreaseRegimenService, IncreaseRegimenService>();
builder.Services.AddScoped<ILockerService, LockerService>();
builder.Services.AddScoped<ILockerTypeService, LockerTypeService>();
builder.Services.AddScoped<IMonthlyIncreaseService, MonthlyIncreaseService>();
builder.Services.AddScoped<IMonthlyInterestService, MonthlyInterestService>();
builder.Services.AddScoped<ICommunicationTemplateService, CommunicationTemplateService>();
builder.Services.AddScoped<IPaymentService, PaymentService>();
builder.Services.AddScoped<IPaymentMethodService, PaymentMethodService>();
builder.Services.AddScoped<IPhoneService, PhoneService>();
builder.Services.AddScoped<IRentalService, RentalService>();
builder.Services.AddScoped<IRentalAmountHistoryService, RentalAmountHistoryService>();
builder.Services.AddScoped<IUserService, UserService>();
builder.Services.AddScoped<IUserTypeService, UserTypeService>();
builder.Services.AddScoped<IWarehouseService, WarehouseService>();
builder.Services.AddScoped<ISyncService, SyncService>();
builder.Services.AddScoped<IStatisticsService, StatisticsService>();
builder.Services.AddScoped<DaoStatistics>();
builder.Services.AddScoped<IAuthService, AuthService>();
builder.Services.AddScoped<ICashService, CashService>();
builder.Services.AddScoped<IClientMonthBalanceService, ClientMonthBalanceService>();
builder.Services.AddScoped<IPaymentStateService, PaymentStateService>();
builder.Services.AddScoped<INotificationService, NotificationService>();
builder.Services.AddSingleton<PaymentPresenceRegistry>();
builder.Services.AddSingleton<CashPresenceRegistry>();
builder.Services.AddScoped<CashUserResolver>();

// Chat en vivo de la web: horario laboral, bandeja de la administración y widget público.
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<ChatPresenceRegistry>();
builder.Services.AddSingleton<IChatPresence>(sp => sp.GetRequiredService<ChatPresenceRegistry>());
builder.Services.AddScoped<DaoChat>();
builder.Services.AddScoped<IChatRealtime, SignalRChatRealtime>();
builder.Services.AddScoped<IChatEmailNotifier, ChatEmailNotifier>();
builder.Services.AddScoped<IChatService, ChatService>();

// --- Configuration Quartz.NET ---
builder.Services.AddQuartz(q =>
{
    q.UseMicrosoftDependencyInjectionJobFactory();

    // --- Job 1: ApplyDebitsJob (with trigger) ---
    var applyDebitsJobKey = new JobKey("ApplyDebitsJob");
    q.AddJob<ApplyDebitsJob>(opts => opts.WithIdentity(applyDebitsJobKey));
    q.AddTrigger(opts => opts
        .ForJob(applyDebitsJobKey)
        .WithIdentity("ApplyDebits-Trigger")
        .WithCronSchedule("0 0 4 1 * ?") // 4:00 AM del día 1 de cada mes
    );

    var applyPendingSurchargesJobKey = new JobKey("ApplyPendingSurchargesJob");
    q.AddJob<ApplyPendingSurchargesJob>(opts => opts.WithIdentity(applyPendingSurchargesJobKey));
    q.AddTrigger(opts => opts
        .ForJob(applyPendingSurchargesJobKey)
        .WithIdentity("ApplyPendingSurcharges-Trigger")
        .WithCronSchedule("0 0 3 1 * ?") // 3:00 AM del día 1 de cada mes
    );

    // --- Job 2: ApplyRentIncreaseJob (with trigger) ---
    // var applyRentIncreaseJobKey = new JobKey("ApplyRentIncreaseJob");
    // q.AddJob<ApplyRentIncreaseJob>(opts => opts.WithIdentity(applyRentIncreaseJobKey));
    // q.AddTrigger(opts => opts
    //     .ForJob(applyRentIncreaseJobKey)
    //     .WithIdentity("ApplyRentIncreaseJob-trigger")
    //     .WithCronSchedule("0 58 16 * * ?") // 16:58 (4:58 PM)
    // );

    var arrearsJobKey = new JobKey(nameof(ArrearsNotificationsJob));
    q.AddJob<ArrearsNotificationsJob>(opts => opts.WithIdentity(arrearsJobKey));
    q.AddTrigger(opts => opts.ForJob(arrearsJobKey)
        .WithIdentity("ArrearsNotifications-trigger")
        .StartNow()
        .WithSimpleSchedule(schedule => schedule.WithIntervalInMinutes(5).RepeatForever()));

    // --- Job 3: ApplyInterestsJob (with trigger) ---
    var applyInterestsJobKey = new JobKey("ApplyInterestsJob");
    q.AddJob<ApplyInterestsJob>(opts => opts.WithIdentity(applyInterestsJobKey));
    q.AddTrigger(opts => opts
        .ForJob(applyInterestsJobKey)
        .WithIdentity("ApplyInterestsJob-trigger")
        // 4:00 AM todos los días: el job sólo aplica intereses el día configurado para el mes en
        // Configuración → Intereses por mora (por defecto el 11, con el día 10 completo dentro de término)
        // y una sola vez por mes (monthly_interest_runs).
        .WithCronSchedule("0 0 4 * * ?")
    );

    // var applyIncreasesJobKey = new JobKey("ApplyMonthlyIncreasesJob");
    //             q.AddJob<ApplyMonthlyIncreasesJob>(opts => opts.WithIdentity(applyIncreasesJobKey));
    //             q.AddTrigger(opts => opts
    //                 .ForJob(applyIncreasesJobKey)
    //                 .WithIdentity("ApplyMonthlyIncreasesJob-Trigger")
    //                 // Cron: 0 0 1 1 * ? -> (3:00 AM del día 1 de cada mes)
    //                 .WithCronSchedule("0 0 3 1 * ?") 
    //             );

    // --- Job 4: SendCommunicationJob (durable, no trigger) ---
    var sendCommJobKey = new JobKey(nameof(SendCommunicationJob));
    q.AddJob<SendCommunicationJob>(opts => opts
        .WithIdentity(sendCommJobKey)
        .StoreDurably() // <-- THE FIX IS HERE
    );
});

builder.Services.AddQuartzHostedService(q => q.WaitForJobsToComplete = true);

var app = builder.Build();

var cultureInfo = new CultureInfo("es-AR");
CultureInfo.DefaultThreadCurrentCulture = cultureInfo;
CultureInfo.DefaultThreadCurrentUICulture = cultureInfo;

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

// Detrás de Nginx, la IP real del visitante llega en X-Forwarded-For. Sólo se confía en el
// proxy local (KnownProxies por defecto) y sólo en esa cabecera: no se altera esquema ni host.
// Los límites de uso de la API pública del chat se calculan por esa IP.
app.UseForwardedHeaders(new ForwardedHeadersOptions
{
    ForwardedHeaders = ForwardedHeaders.XForwardedFor
});

app.UseRouting();
app.UseCors("AllowAngular");
app.UseRateLimiter();

app.UseHttpsRedirection();

app.UseAuthentication();

app.UseMiddleware<ObserverAccessMiddleware>();

app.UseAuthorization();

app.MapControllers();

// --- Hub de SignalR para alertas y notificaciones en tiempo real ---
app.MapHub<AlertHub>("/hubs/alert").RequireAuthorization();
app.MapHub<CommunicationHub>("/hubs/communications").RequireAuthorization();
app.MapHub<CashHub>("/hubs/cash").RequireAuthorization();
app.MapHub<PaymentPresenceHub>("/hubs/payment-presence");
app.MapHub<ChatStaffHub>("/hubs/chat");
app.MapHub<ChatVisitorHub>("/hubs/chat-visitor").RequireCors(PublicChatPolicy.Name);

app.Run();
