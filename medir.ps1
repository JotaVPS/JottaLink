# Compara el consumo de JotaLink y StarDesk. Uso: .\medir.ps1 -Segundos 20 [-Csv archivo]
param([int]$Segundos = 20, [string]$Csv)
$ErrorActionPreference = 'SilentlyContinue'
$nucleos = [Environment]::ProcessorCount

function Get-Grupo {
    $todos = Get-CimInstance Win32_Process
    $jota = @($todos | Where-Object { $_.ExecutablePath -like '*\jotalink\*' })
    $ids = $jota.ProcessId
    $jota += @($todos | Where-Object { $_.Name -eq 'ffmpeg.exe' -and $ids -contains $_.ParentProcessId })
    $star = @($todos | Where-Object { $_.Name -like '*stardesk*' -or $_.ExecutablePath -like '*\StarDesk*' })
    @{ JotaLink = @($jota.ProcessId); StarDesk = @($star.ProcessId) }
}

$inicio = Get-Date
do {
    $grupos = Get-Grupo
    $antes = @{}
    Get-Process | ForEach-Object { $antes[$_.Id] = $_.TotalProcessorTime.TotalSeconds }
    $reloj = [Diagnostics.Stopwatch]::StartNew()
    $gpu = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 2).CounterSamples
    $mem = @{}
    Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $mem[[int]$_.IDProcess] = $_.WorkingSetPrivate }
    $seg = $reloj.Elapsed.TotalSeconds
    $ahora = @{}
    Get-Process | ForEach-Object { $ahora[$_.Id] = $_.TotalProcessorTime.TotalSeconds }
    foreach ($nombre in 'JotaLink', 'StarDesk') {
        $ids = $grupos[$nombre]
        $cpu = 0; $ram = 0; $enc = 0; $tresD = 0
        foreach ($id in $ids) {
            $i = [int]$id
            if ($antes.ContainsKey($i) -and $ahora.ContainsKey($i)) { $cpu += $ahora[$i] - $antes[$i] }
            $ram += $mem[$i]
            foreach ($g in ($gpu | Where-Object { $_.InstanceName -like "pid_$($i)_*" })) {
                if ($g.InstanceName -like '*videoencode*') { $enc += $g.CookedValue }
                elseif ($g.InstanceName -like '*engtype_3d*') { $tresD += $g.CookedValue }
            }
        }
        $fila = [pscustomobject]@{
            hora = (Get-Date -Format 'HH:mm:ss'); app = $nombre; procesos = $ids.Count
            cpu = [math]::Round(100 * $cpu / $seg / $nucleos, 2); ramMB = [math]::Round($ram / 1MB)
            gpu3d = [math]::Round($tresD, 1); encoder = [math]::Round($enc, 1)
        }
        if ($Csv) { $fila | Export-Csv $Csv -Append -NoTypeInformation } else { $fila }
    }
} while (((Get-Date) - $inicio).TotalSeconds -lt $Segundos)
