# Compila public\JotaLink.apk sin Gradle: aapt2 -> javac -> d8 -> zipalign -> apksigner.
$ErrorActionPreference = 'Stop'
$a = $PSScriptRoot
$app = Split-Path $a
$jdk = (Get-ChildItem "$a\tools\jdk" -Directory | Select-Object -First 1).FullName
$bt = "$a\tools\sdk\build-tools\34.0.0"
$jar = "$a\tools\sdk\platforms\android-34\android.jar"
$out = "$a\out"
$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"
function Invoke-Step { param($exe, [string[]]$arguments) & $exe @arguments; if ($LASTEXITCODE) { throw "$exe fallo ($LASTEXITCODE)" } }

if (Test-Path $out) { Remove-Item $out -Recurse -Force -Confirm:$false }
New-Item -ItemType Directory -Force "$out\res\mipmap-xxxhdpi", "$out\classes", "$out\dex" | Out-Null

# Mismo ícono que la app de la PC.
Copy-Item "$app\public\icon.png" "$out\res\mipmap-xxxhdpi\icon.png"

Invoke-Step "$bt\aapt2.exe" @('compile', '--dir', "$out\res", '-o', "$out\res.zip")
Invoke-Step "$bt\aapt2.exe" @('link', '-I', $jar, '--manifest', "$a\AndroidManifest.xml", '-o', "$out\base.apk", "$out\res.zip")
Invoke-Step "$jdk\bin\javac.exe" @('-nowarn', '-source', '8', '-target', '8', '-encoding', 'utf8', '-classpath', $jar, '-d', "$out\classes", "$a\src\com\jotta\link\MainActivity.java")
$classes = Get-ChildItem "$out\classes" -Recurse -Filter *.class | ForEach-Object FullName
Invoke-Step "$bt\d8.bat" (@('--release', '--min-api', '24', '--lib', $jar, '--output', "$out\dex") + $classes)
Invoke-Step "$jdk\bin\jar.exe" @('uf', "$out\base.apk", '-C', "$out\dex", 'classes.dex')
Invoke-Step "$bt\zipalign.exe" @('-f', '4', "$out\base.apk", "$out\aligned.apk")

# Llave de firma propia, creada una sola vez (guardala: sin ella no se puede actualizar la app instalada).
$ks = "$a\jotalink.keystore"
$passFile = "$a\keystore.pass"
if (-not (Test-Path $ks)) {
    [IO.File]::WriteAllText($passFile, [guid]::NewGuid().ToString('N'))
    $pass = [IO.File]::ReadAllText($passFile)
    Invoke-Step "$jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $ks, '-storepass', $pass, '-keypass', $pass, '-alias', 'jotalink', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=JotaLink')
}
Invoke-Step "$bt\apksigner.bat" @('sign', '--ks', $ks, '--ks-pass', "file:$passFile", '--out', "$app\public\JotaLink.apk", "$out\aligned.apk")
Invoke-Step "$bt\apksigner.bat" @('verify', "$app\public\JotaLink.apk")
"APK listo: $app\public\JotaLink.apk ($([math]::Round((Get-Item "$app\public\JotaLink.apk").Length / 1KB)) KB)"
