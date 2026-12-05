# Verificación del modo Observador

El escenario usa la API de Guarde, SQL Server Express y Chrome con clientes,
comunicaciones y bauleras ficticias. Incluye pruebas del contrato JSON, permisos
de rutas y SignalR, rollback, edición concurrente y navegación táctil. El script
de navegador firma tokens exclusivos de este servidor de prueba.

La base desechable se llama `GuardeObserverCheck_20261125`. Preparala en una
instancia local. `Fixture.sql` verifica el nombre antes de modificarla. El
inicializador de Guarde es histórico y el fixture agrega únicamente la parte
de espacios compartidos que necesita esta prueba.

Desde la raíz del repositorio, con SQL Express, SQLCMD, .NET, Node, npm, Chrome
y Playwright disponibles, prepará una base nueva y compilá en salida separada.

```powershell
$db = 'GuardeObserverCheck_20261125'
$server = '.\SQLEXPRESS'
New-Item -ItemType Directory -Force tmp/observador-verificacion | Out-Null
if ((sqlcmd -S $server -E -C -b -h -1 -Q "SET NOCOUNT ON; SELECT IIF(DB_ID('$db') IS NULL, 'available', 'exists');").Trim() -ne 'available') {
    throw 'La base de prueba ya existe. Usá una base nueva para este escenario.'
}
(Get-Content Database/CreationQuery.sql -Raw).Replace('GuardeSoftwareTry', $db) |
    Set-Content -Encoding utf8 tmp/observador-verificacion/schema.sql
sqlcmd -S $server -E -C -I -b -f 65001 -i tmp/observador-verificacion/schema.sql
if ($LASTEXITCODE) { throw 'Falló el esquema temporal.' }
sqlcmd -S $server -E -C -I -b -f 65001 -d $db -i tests/Observer.Checks/Fixture.sql
if ($LASTEXITCODE) { throw 'Fallaron los datos temporales.' }
sqlcmd -S $server -E -C -I -b -f 65001 -d $db -i Database/Update_Merge_ClientLockerHistory_30Days.sql
if ($LASTEXITCODE) { throw 'Falló la preparación del historial.' }
sqlcmd -S $server -E -C -I -b -f 65001 -d $db -i Database/Update_Add_UserNotifications.sql
if ($LASTEXITCODE) { throw 'Falló la preparación de notificaciones del entorno.' }

dotnet build GuardeSoftwareAPI/GuardeSoftwareAPI.csproj -p:OutputPath=../tmp/observador-verificacion/api -p:UseAppHost=false -p:UseSharedCompilation=false -nodeReuse:false
if ($LASTEXITCODE) { throw 'Falló el build de API.' }
Push-Location GuardeSoftwareClient
try { npm run build -- --configuration development --output-path ../tmp/observador-verificacion/frontend }
finally { Pop-Location }
if ($LASTEXITCODE) { throw 'Falló el build de Angular.' }

# Sin Playwright se ejecutan sólo las comprobaciones de API y SQL.
# Opcional, para guardar capturas y verificaciones en otra carpeta.
# $env:OBSERVER_ARTIFACTS = 'C:/ruta/a/otra/carpeta'
# Opcional, para apuntar a Playwright fuera de node_modules.
# $env:OBSERVER_PLAYWRIGHT = 'C:/ruta/a/node_modules/playwright'
New-Item -ItemType Directory -Force outputs/observador-20261125 | Out-Null
node tests/Observer.Checks/check.cjs
```

La API aislada escucha en el puerto 5299 mientras dura la prueba. Los pedidos
del build dev de Angular se redirigen a esa API, que procesa sus respuestas
contra SQL Express. El script cierra el navegador y los servidores que inicia.
Guarda las capturas y `verificaciones.json` en `outputs/observador-20261125/`.
La base queda preparada para inspección. El escenario de escritura necesita
datos nuevos en cada ejecución.
