param([switch]$InstallTools)
$ErrorActionPreference = 'Stop'
$canvasRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Set-Location -LiteralPath $canvasRoot
node scripts/setup.mjs
if ($LASTEXITCODE -ne 0) { throw 'Node setup failed. Add portable Node.js22+ to PATH.' }
if (-not $InstallTools) { return }
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Native setup supports 64-bit Windows.' }
$canvasTools = Join-Path $canvasRoot 'work\tools'
New-Item -ItemType Directory -Force $canvasTools | Out-Null
function Get-ReleaseAsset([string]$Repository, [string]$Tag, [string]$Name, [string]$Target) {
    $canvasRelease = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repository/releases/tags/$Tag"
    $canvasAsset = @($canvasRelease.assets | Where-Object name -eq $Name)
    if ($canvasAsset.Count -ne 1) { throw "Release asset not found: $Repository/$Tag/$Name" }
    Invoke-WebRequest -Uri $canvasAsset[0].browser_download_url -OutFile $Target
    if ($canvasAsset[0].digest -like 'sha256:*') {
        if ((Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash -ine $canvasAsset[0].digest.Substring(7)) { throw "Checksum mismatch: $Name" }
    }
}
$canvasSpacetime = Join-Path $canvasTools 'spacetime'
if (-not (Test-Path (Join-Path $canvasSpacetime 'spacetimedb-cli.exe'))) {
    $canvasArchive = Join-Path $canvasTools 'spacetime.zip'
    Get-ReleaseAsset 'clockworklabs/SpacetimeDB' 'v2.12.0' 'spacetime-x86_64-pc-windows-msvc.zip' $canvasArchive
    Expand-Archive -LiteralPath $canvasArchive -DestinationPath $canvasSpacetime -Force
}
$canvasLlvm = Join-Path $canvasTools 'llvm-mingw-20261006-msvcrt-x86_64'
if (-not (Test-Path (Join-Path $canvasLlvm 'bin\x86_64-w64-mingw32-clang.exe'))) {
    $canvasArchive = Join-Path $canvasTools 'llvm-mingw.zip'
    Get-ReleaseAsset 'mstorsjo/llvm-mingw' '20261006' 'llvm-mingw-20261006-msvcrt-x86_64.zip' $canvasArchive
    Expand-Archive -LiteralPath $canvasArchive -DestinationPath $canvasTools -Force
}
$env:CARGO_HOME = Join-Path $canvasTools 'cargo'
$env:RUSTUP_HOME = Join-Path $canvasTools 'rustup'
$canvasRustup = Join-Path $env:CARGO_HOME 'bin\rustup.exe'
if (-not (Test-Path $canvasRustup)) {
    $canvasInstaller = Join-Path $canvasTools 'rustup-init.exe'
    $canvasRustupUrl = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-gnu/rustup-init.exe'
    Invoke-WebRequest -Uri $canvasRustupUrl -OutFile $canvasInstaller
    $canvasChecksum = (Invoke-WebRequest -Uri "$canvasRustupUrl.sha256").Content.Trim().Split(' ')[0]
    if ((Get-FileHash -LiteralPath $canvasInstaller -Algorithm SHA256).Hash -ine $canvasChecksum) { throw 'Rustup checksum mismatch' }
    & $canvasInstaller -y --no-modify-path --profile minimal --default-toolchain none
    if ($LASTEXITCODE -ne 0) { throw 'Local Rustup installation failed' }
}
& $canvasRustup toolchain install 1.99.1-x86_64-pc-windows-gnullvm --profile minimal --component rustfmt
if ($LASTEXITCODE -ne 0) { throw 'Rust toolchain installation failed' }
& $canvasRustup target add --toolchain 1.99.1-x86_64-pc-windows-gnullvm wasm32-unknown-unknown
if ($LASTEXITCODE -ne 0) { throw 'WASM target installation failed' }
. (Join-Path $PSScriptRoot 'env.ps1')
Write-Host 'Portable toolchain ready under work/tools. No global PATH or Rust installation was changed.'
