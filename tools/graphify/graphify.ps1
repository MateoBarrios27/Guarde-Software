# No named parameters: preserve Graphify flags such as --budget and --depth.
$ErrorActionPreference = 'Stop'
$graphifyArguments = @($args)
$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$pythonPath = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'

if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw 'Graphify is not installed. Run tools\graphify\setup.ps1 first.'
}

$environmentOverrides = @{
    PYTHONUTF8 = '1'
    PYTHONHASHSEED = '0'
    GRAPHIFY_OUT = 'graphify-out'
    GRAPHIFY_MAX_WORKERS = '2'
}
$previousEnvironment = @{}
foreach ($name in $environmentOverrides.Keys) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    [Environment]::SetEnvironmentVariable($name, $environmentOverrides[$name], 'Process')
}

$graphifyExitCode = 1
Push-Location -LiteralPath $repositoryRoot
try {
    if ($graphifyArguments.Count -gt 0 -and $graphifyArguments[0] -eq 'build') {
        if ($graphifyArguments.Count -gt 1) {
            throw 'build does not accept arguments. Use extract or cluster-only for advanced options.'
        }
        & $pythonPath -m graphify extract . --code-only --max-workers 2
        $graphifyExitCode = $LASTEXITCODE
        if ($graphifyExitCode -eq 0) {
            & $pythonPath -m graphify cluster-only . --no-label
            $graphifyExitCode = $LASTEXITCODE
        }
    }
    else {
        if ($graphifyArguments.Count -eq 0) { $graphifyArguments = @('--help') }
        if ($graphifyArguments.Count -eq 1 -and $graphifyArguments[0] -eq 'update') {
            $graphifyArguments = @('update', '.')
        }
        & $pythonPath -m graphify @graphifyArguments
        $graphifyExitCode = $LASTEXITCODE
    }
}
finally {
    Pop-Location
    foreach ($name in $previousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
}

exit $graphifyExitCode
