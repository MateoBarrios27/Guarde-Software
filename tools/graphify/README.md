# Graphify en Guarde-Software

Graphify genera un grafo local de símbolos, archivos y relaciones para explorar
el proyecto y orientar el análisis de dependencias e impacto de un cambio.
La integración usa el paquete oficial **`graphifyy` 0.9.108** con el analizador
SQL adicional, instalado dentro de `tools/graphify/.venv/`.

## Usar la instalación preparada

Desde PowerShell, ubicarse en la copia autorizada:

```powershell
Set-Location 'C:\Users\fsgbr\Desktop\GuardeSoftware\Guarde-Software'

# Reconstruir el índice y su visualización, sin llamadas a modelos.
.\tools\graphify\graphify.ps1 build

# Actualizar después de cambiar código.
.\tools\graphify\graphify.ps1 update

# Buscar relaciones, ubicar un símbolo y ver qué depende de él.
$payment = 'GuardeSoftwareAPI/Services/Payment/PaymentService.cs::PaymentService'
.\tools\graphify\graphify.ps1 query 'dependencias de pagos' --seed $payment --depth 1 --budget 2000
.\tools\graphify\graphify.ps1 explain $payment
.\tools\graphify\graphify.ps1 affected $payment --depth 2
.\tools\graphify\graphify.ps1 path $payment 'DaoPayment'

# Ver los símbolos con más conexiones.
.\tools\graphify\graphify.ps1 god-nodes --top 10

# Abrir el mapa interactivo en el navegador.
Invoke-Item .\graphify-out\graph.html
```

El script resuelve la raíz desde su propia ubicación, por lo que también se puede
invocar mediante una ruta absoluta desde otra carpeta. No requiere activar el
entorno virtual ni modificar el PATH. Reenvía los argumentos a la CLI oficial y
conserva su código de salida: `0` éxito, `3` símbolo ambiguo, `4` sin coincidencias
en consultas. Ante un símbolo ambiguo, elegir uno de los candidatos con su ruta.
Por ejemplo, `PaymentService` existe en el backend y en el frontend; el formato
`ruta::simbolo` identifica uno de ellos. `--seed` limita el inicio de la búsqueda
a ese símbolo y evita que palabras generales amplíen la consulta.

`build` es un atajo de este proyecto: ejecuta `extract . --code-only --max-workers 2`
y luego `cluster-only . --no-label`. `update` ejecuta `graphify update .` con dos
workers como máximo. Ambos terminan al completar el trabajo. No se instalan
hooks de Git, watchers, servidores ni tareas programadas. El índice se actualiza
con el comando anterior; `AGENTS.md` indica usarlo después de modificar código.

## Archivos generados

- `graphify-out/graph.json`: grafo para las consultas locales.
- `graphify-out/GRAPH_REPORT.md`: informe de estructura y comunidades.
- `graphify-out/graph.html`: mapa interactivo.
- Otros archivos de `graphify-out/`: manifiesto, análisis y cachés de Graphify.

El entorno y las salidas están ignorados por Git. Se versionan los scripts,
`requirements.txt`, `.graphifyrc`, `.graphifyignore` y esta documentación para
reproducir la instalación. Para regenerar sólo la visualización:

```powershell
.\tools\graphify\graphify.ps1 export html --node-limit 5000
```

Con más de 5000 nodos, Graphify presenta una vista agregada por comunidades;
las consultas usan el grafo completo. El HTML de esta versión carga su biblioteca de visualización desde
un CDN (`unpkg.com`), así que necesita conexión para dibujar el mapa.
La extracción AST y las consultas CLI funcionan localmente.

## Restaurar en otra máquina

Esta instalación fijada requiere Windows y Python 3.12 a 3.14 disponibles como
`python` (excepto 3.14.1 por una restricción de NetworkX). Se recomienda Python
3.13, la versión validada en Windows x64. Graphify admite versiones anteriores,
pero las dependencias aquí fijadas requieren al menos 3.12.
Hace falta conexión a PyPI durante la instalación.
Las dependencias directas y transitivas están fijadas en `requirements.txt`.

```powershell
.\tools\graphify\setup.ps1
.\tools\graphify\graphify.ps1 build
```

Si Python está en otra ubicación:

```powershell
.\tools\graphify\setup.ps1 -PythonCommand 'C:\Python313\python.exe'
```

Si PowerShell impide ejecutar scripts, se puede usar una excepción sólo para
el proceso que ejecuta el comando, sin modificar la política del sistema:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\graphify\setup.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\graphify\graphify.ps1 build
```

`setup.ps1` instala en el entorno aislado, ejecuta `pip check` y verifica la
versión. No modifica instalaciones globales ni configura cuentas de servicios.

## Alcance y límites

El modo inicial usa análisis estructural local: símbolos C#, TypeScript y SQL,
además de otros formatos admitidos por Graphify. No requiere API keys ni envía
el código a un modelo. No se configuró el servicio alojado ni un servidor MCP;
Codex consulta la CLI mediante las instrucciones de `AGENTS.md`.

`.graphifyignore` excluye configuraciones con credenciales, archivos de
inserción de datos, migraciones SQL privadas, dependencias y salidas generadas.
Se respeta también `.gitignore`; los scripts SQL privados que éste excluye no
forman parte del índice. El analizador SQL lee archivos: no se conecta a SQL
Server ni ejecuta queries. No hay cambios de esquema o datos ni migración que aplicar.

Los documentos no pasan por extracción semántica. Las referencias estructurales
que encuentre Graphify en formatos admitidos no sustituyen la lectura de los
README ni de las reglas de `AGENTS.md`. Una relación estática tampoco demuestra
el comportamiento de SQL dinámico, reflexión o inyección de dependencias en
ejecución. Confirmar las conclusiones financieras en el código y sus pruebas.

Para una consulta estructural, usar primero `query`, `explain`, `path` o
`affected`, y leer después los archivos relevantes. Usar `rg` para cadenas
exactas. Si el grafo falta o está desactualizado, reconstruirlo; ante un fallo,
continuar con búsquedas directas informando la limitación.

No se promete un ahorro fijo de tokens: depende de la pregunta y de cuánto
contexto pertinente devuelva la consulta.

## Validación del 2026-11-14

Instalación y `pip check` correctos en Python 3.13, tanto desde PowerShell como
desde Windows PowerShell. Primera extracción: 603 archivos de código.
Después de la actualización: **6567 nodos, 17469 relaciones y 263 comunidades**.
Se verificaron IDs únicos, extremos de relaciones válidos, presencia de C#,
TypeScript y `Database/CreationQuery.sql`, y ausencia de rutas excluidas.
Se generaron el informe y el HTML; la vista agregada representa las comunidades.
No se verificó visualmente el HTML en un navegador.

Funcionaron `query` con un símbolo calificado, `explain`, `affected` y la ruta
estática `PaymentService → DaoPayment`. Se comprobó el retorno `3` ante el nombre
ambiguo y `4` ante un símbolo inexistente. El script funcionó desde la carpeta
padre y restauró el directorio y las variables de entorno del proceso llamador.
La actualización de un único script terminó sin cambios en la topología.

La primera extracción avisó que 61 archivos no produjeron símbolos (entre ellos
`GuardeSoftwareAPI/Program.cs` y algunos tests); pueden figurar como archivos sin
que Graphify represente su lógica interna. También hubo formatos sin clasificar.
La cobertura del grafo es parcial: usar las búsquedas directas cuando corresponda.
No se compilaron ni iniciaron el backend o frontend para esta integración.

Fuentes: [repositorio oficial](https://github.com/Graphify-Labs/graphify),
[inicio local](https://docs.graphify.com/open-source/quickstart),
[paquete en PyPI](https://pypi.org/project/graphifyy/0.9.108/).
