# Baja la última versión de GitHub, la compila y la instala. Lo abre la ventana de la PC, como administrador.
# Con -Prueba <carpeta> solo baja y compila ahí, sin instalar.
param([string]$Prueba)
$ErrorActionPreference = 'Stop'
# Se trabaja dentro de Archivos de programa: nadie sin permisos puede cambiar los archivos antes de instalarlos.
$work = if ($Prueba) { $Prueba } else { Join-Path $PSScriptRoot 'update' }
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    if (Test-Path $work) { Remove-Item $work -Recurse -Force -Confirm:$false }
    New-Item -ItemType Directory $work | Out-Null
    Write-Host 'Bajando la versión nueva...'
    Invoke-WebRequest 'https://github.com/JotaVPS/JottaLink/archive/refs/heads/main.zip' -OutFile "$work\main.zip" -UseBasicParsing
    Expand-Archive "$work\main.zip" $work
    $src = "$work\JottaLink-main"
    Write-Host 'Preparando...'
    & "$src\build.ps1"
    if ($Prueba) { "listo: $src"; return }
    Write-Host 'Instalando...'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$src\install.ps1"
    if ($LASTEXITCODE) { throw (Get-Content "$src\data\install.log" -Raw) }
    Remove-Item $work -Recurse -Force -Confirm:$false
    # Por el explorador, para que la app no quede abierta como administrador.
    Start-Process explorer.exe "`"$PSScriptRoot\JotaLink.exe`""
} catch {
    Write-Host "No se pudo actualizar: $_" -ForegroundColor Red
    if ($Prueba) { exit 1 }
    Read-Host 'Enter para cerrar'
    exit 1
}
