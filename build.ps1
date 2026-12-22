# Compila JotaLink.exe con el compilador de C# que ya trae Windows.
$ErrorActionPreference = 'Stop'
$a = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/nowarn:108', "/win32icon:$PSScriptRoot\icon.ico",
    '/reference:System.ServiceProcess.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
    "/out:$PSScriptRoot\JotaLink.exe")
$a += 'JotaLink.cs', 'Loopback.cs', 'Window.cs', 'Tray.cs' | ForEach-Object { "$PSScriptRoot\service\$_" }
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" @a
if ($LASTEXITCODE) { throw "No se pudo compilar ($LASTEXITCODE)" }
