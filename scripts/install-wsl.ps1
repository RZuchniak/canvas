#Requires -RunAsAdministrator
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$resultPath = Join-Path $taskRoot 'work/wsl-install-result.json'
$logPath = Join-Path $taskRoot 'work/wsl-install-elevated.log'
$result = [ordered]@{ startedAt = [DateTime]::UtcNow.ToString('o'); result = 'running'; restartNeeded = $false; command = 'Enable WSL/VirtualMachinePlatform without restart; wsl --install --no-distribution --web-download' }
try {
    $result | ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding utf8
    foreach ($featureName in @('Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform')) {
        $feature = Get-WindowsOptionalFeature -Online -FeatureName $featureName
        "$featureName before: $($feature.State)" | Add-Content -LiteralPath $logPath
        if ($feature.State -ne 'Enabled') {
            $enabled = Enable-WindowsOptionalFeature -Online -FeatureName $featureName -All -NoRestart
            if ($enabled.RestartNeeded) { $result.restartNeeded = $true }
        }
    }
    & "$env:WINDIR\System32\wsl.exe" --install --no-distribution --web-download 2>&1 | ForEach-Object { ("$_" -replace "`0", '') | Add-Content -LiteralPath $logPath }
    $result.installExitCode = $LASTEXITCODE
    if ($LASTEXITCODE -eq 3010) { $result.restartNeeded = $true }
    $result.result = if ($result.restartNeeded) { 'restart-required' } elseif ($LASTEXITCODE -eq 0) { 'installed' } else { 'installer-incomplete' }
} catch {
    $result.result = 'failed'
    $result.error = $_.Exception.Message
    $_ | Out-String | Add-Content -LiteralPath $logPath
} finally {
    $result.finishedAt = [DateTime]::UtcNow.ToString('o')
    $result | ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding utf8
}
