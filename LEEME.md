# JottaLink 3

Control remoto de la PC desde el celu. Instalado en `C:\Program Files\JotaLink`.

- **Servicio** `JotaLink` (`service\`): lo único prendido en reposo. Levanta el motor cuando se conecta el celu.
- **Motor** (`engine.js`): video (ffmpeg + NVENC), mouse, teclado, sonido y archivos. Se cierra solo a los 90 s sin uso.
- **Ventana de la PC**: acceso directo `JotaLink` (QR, link y ajustes).
- Llave y ajustes: `C:\ProgramData\JotaLink`.

## Cambiar el código
Editar acá y correr `install.ps1` como administrador (recompilar antes si se tocó `service\`):

```
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /platform:x64 /optimize+ /win32icon:icon.ico /reference:System.ServiceProcess.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /out:JotaLink.exe service\JotaLink.cs service\Loopback.cs service\Window.cs service\Tray.cs
```

Desinstalar: desde "Aplicaciones instaladas" de Windows. `viejo\` tiene la versión con Electron.