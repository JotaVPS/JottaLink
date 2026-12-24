# Desinstala JotaLink (correr como administrador). La llave y los ajustes se borran también.
Stop-Service JotaLink -Force -ErrorAction SilentlyContinue
& sc.exe delete JotaLink | Out-Null
Start-Sleep 2
$dir = Join-Path $env:ProgramFiles 'JotaLink'
Get-Process node, ffmpeg, JotaLink -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir\*" } | Stop-Process -Force -Confirm:$false
Get-NetFirewallRule -DisplayName 'JotaLink (servicio)', 'JotaLink (video)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Remove-Item "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\JottaLink.lnk", "$([Environment]::GetFolderPath('Desktop'))\JottaLink.lnk", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\jl.lnk", "$([Environment]::GetFolderPath('Desktop'))\jl.lnk", 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\JotaLink' -Force -ErrorAction SilentlyContinue
Remove-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name JotaLink -ErrorAction SilentlyContinue
Remove-Item "$env:ProgramData\JotaLink" -Recurse -Force -ErrorAction SilentlyContinue
Set-Location $env:TEMP
Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
