$env:RUSTUP_HOME = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\work\tools\rustup'))
$env:CARGO_HOME = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\work\tools\cargo'))
$canvasLinker = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\work\tools\llvm-mingw-20261006-msvcrt-x86_64\bin'))
$env:PATH = "$env:CARGO_HOME\bin;$canvasLinker;$env:PATH"
$env:RUSTUP_TOOLCHAIN = if (Test-Path (Join-Path $env:RUSTUP_HOME 'toolchains\1.99.1-x86_64-pc-windows-gnullvm')) { '1.99.1-x86_64-pc-windows-gnullvm' } else { 'stable-x86_64-pc-windows-gnullvm' }
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER = 'x86_64-w64-mingw32-clang.exe'
$env:CARGO_TARGET_DIR = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\work\target'))
$env:TEMP = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\work\tmp'))
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP | Out-Null
