[CmdletBinding()]
param(
    [string]$PythonCommand = 'python'
)

$ErrorActionPreference = 'Stop'
$venvPath = Join-Path $PSScriptRoot '.venv'
$pythonPath = Join-Path $venvPath 'Scripts\python.exe'

if (-not (Test-Path -LiteralPath $pythonPath)) {
    & $PythonCommand -c 'import sys; sys.exit(not ((3, 12) <= sys.version_info < (3, 15) and sys.version_info[:3] != (3, 14, 1)))'
    if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.13 (recommended) before running setup.' }

    & $PythonCommand -m venv $venvPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the local Graphify environment.' }
}

& $pythonPath -c 'import sys; sys.exit(not ((3, 12) <= sys.version_info < (3, 15) and sys.version_info[:3] != (3, 14, 1)))'
if ($LASTEXITCODE -ne 0) { throw 'The existing Graphify environment uses an unsupported Python version.' }

& $pythonPath -m pip install --disable-pip-version-check --only-binary=:all: -r (Join-Path $PSScriptRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Could not install the pinned Graphify dependencies.' }

& $pythonPath -m pip check
if ($LASTEXITCODE -ne 0) { throw 'Graphify dependency verification failed.' }

& $pythonPath -m graphify --version
if ($LASTEXITCODE -ne 0) { throw 'Graphify could not start.' }

Write-Host 'Graphify installed locally. Run .\tools\graphify\graphify.ps1 build from the repository.'
