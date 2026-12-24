# Instala JotaLink como programa de Windows con su servicio. Correr como administrador.
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dir = Join-Path $env:ProgramFiles 'JotaLink'
$data = Join-Path $env:ProgramData 'JotaLink'
$log = Join-Path $src 'data\install.log'
try {
    New-Item -ItemType Directory -Force (Join-Path $src 'data') | Out-Null
    if (-not (Get-CimInstance Win32_VideoController | Where-Object Name -match 'NVIDIA')) { throw 'JottaLink necesita una placa de video NVIDIA.' }
    # El paquete para compartir trae ffmpeg y node; en la PC de desarrollo se usan los instalados.
    $ffmpeg = if (Test-Path "$src\ffmpeg.exe") { "$src\ffmpeg.exe" } elseif (Test-Path "$dir\ffmpeg.exe") { "$dir\ffmpeg.exe" } else { (Get-Command ffmpeg).Source }
    $real = (Get-Item $ffmpeg).Target
    if ($real) { $ffmpeg = "$real" }
    $node = if (Test-Path "$src\node.exe") { "$src\node.exe" } elseif (Test-Path "$dir\node.exe") { "$dir\node.exe" } else { (Get-Command node).Source }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User

    # Sacar lo anterior (servicio viejo, tarea de administrador)
    if (Get-Service JotaLink -ErrorAction SilentlyContinue) { Stop-Service JotaLink -Force; & sc.exe delete JotaLink | Out-Null; Start-Sleep 2 }
    Unregister-ScheduledTask -TaskName JotaLink -Confirm:$false -ErrorAction SilentlyContinue
    Get-Process node, ffmpeg, JotaLink -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir\*" } | Stop-Process -Force -Confirm:$false
    Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$src\*" } | Stop-Process -Force -Confirm:$false
    Start-Sleep 2

    # Archivos: en Archivos de programa solo un administrador los puede cambiar
    New-Item -ItemType Directory -Force $dir, "$dir\node_modules" | Out-Null
    foreach ($f in 'engine.js', 'input.js', 'win.js', 'video.js', 'vdisplay.js', 'share.js', 'pc.js', 'audio.js', 'JotaLink.exe', 'icon.ico', 'uninstall.ps1', 'update.ps1', 'version.txt') { Copy-Item (Join-Path $src $f) $dir -Force }
    Copy-Item (Join-Path $src 'public') $dir -Recurse -Force
    foreach ($m in Get-ChildItem (Join-Path $src 'node_modules') -Directory -ErrorAction SilentlyContinue) {
        if ($m.Name -in 'electron', '@electron', '@electron-internal', '@types', '.bin') { continue }
        Copy-Item $m.FullName "$dir\node_modules" -Recurse -Force
    }
    if ($node -ne "$dir\node.exe") { Copy-Item $node "$dir\node.exe" -Force }
    if ($ffmpeg -ne "$dir\ffmpeg.exe") { Copy-Item $ffmpeg "$dir\ffmpeg.exe" -Force }
    Get-ChildItem $dir -Recurse -File | Unblock-File

    # Llave y ajustes: los lee el usuario, solo el sistema y los administradores los cambian
    New-Item -ItemType Directory -Force $data | Out-Null
    foreach ($f in 'key.txt', 'settings.json') {
        if ((Test-Path "$src\data\$f") -and -not (Test-Path "$data\$f")) { Copy-Item "$src\data\$f" $data }
    }
    & icacls.exe $data /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*$($user.Value):(OI)(CI)RX" | Out-Null

    # Firewall: solo la red local y Tailscale
    Get-NetFirewallRule -DisplayName 'JotaLink (servicio)', 'JotaLink (video)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName 'JotaLink (servicio)' -Direction Inbound -Program "$dir\JotaLink.exe" -Protocol TCP -LocalPort 47800 -RemoteAddress LocalSubnet, '100.64.0.0/10' -Action Allow | Out-Null
    New-NetFirewallRule -DisplayName 'JotaLink (video)' -Direction Inbound -Program "$dir\node.exe" -Protocol UDP -RemoteAddress LocalSubnet, '100.64.0.0/10' -Action Allow | Out-Null

    New-Service -Name JotaLink -DisplayName 'JottaLink' -Description 'Control remoto de esta PC desde el celu.' -BinaryPathName "`"$dir\JotaLink.exe`" --service" -StartupType Automatic | Out-Null
    & sc.exe failure JotaLink reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null
    Start-Service JotaLink

    # Menú Inicio, escritorio y "Aplicaciones instaladas"
    Remove-Item "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\JotaLink.lnk", "$([Environment]::GetFolderPath('Desktop'))\JotaLink.lnk" -ErrorAction SilentlyContinue   # nombre viejo
    $shell = New-Object -ComObject WScript.Shell
    # Si el acceso del menú se renombró a "jl", se respeta ese nombre.
    $name = if (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\jl.lnk") { 'jl' } else { 'JottaLink' }
    foreach ($place in "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\$name.lnk", "$([Environment]::GetFolderPath('Desktop'))\$name.lnk") {
        $s = $shell.CreateShortcut($place)
        $s.TargetPath = "$dir\JotaLink.exe"
        $s.Arguments = ''
        $s.WorkingDirectory = $dir
        $s.IconLocation = "$dir\icon.ico"
        $s.Save()
    }
    # icono junto al reloj al iniciar sesion
    Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name JotaLink -Value "`"$dir\JotaLink.exe`" --tray"
    $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\JotaLink'
    New-Item $key -Force | Out-Null
    $size = [int]((Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
    foreach ($p in @{ DisplayName = 'JottaLink'; DisplayVersion = (Get-Content "$dir\version.txt" -Raw).Trim(); Publisher = 'JotaVPS'; DisplayIcon = "$dir\icon.ico"; InstallLocation = $dir; UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command `"Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File \`"$dir\uninstall.ps1\`"'`"" }.GetEnumerator()) {
        Set-ItemProperty $key -Name $p.Key -Value $p.Value
    }
    Set-ItemProperty $key -Name EstimatedSize -Value $size -Type DWord
    "ok $(Get-Date -Format s) ($([int]($size / 1024)) MB en disco)" | Set-Content $log -Encoding utf8
} catch {
    "error: $_ $($_.InvocationInfo.PositionMessage)" | Set-Content $log -Encoding utf8
    exit 1
}
