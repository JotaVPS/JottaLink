// JotaLink.exe: un solo programa chico con varios papeles.
//   (sin argumentos)  abre la ventana de la PC (QR y ajustes)
//   --service         el servicio: lo único que queda prendido; espera al celu y levanta el motor
//   --as-user X       abre X como el usuario que está usando la PC (nunca con permisos del sistema)
//   --loopback        escribe en la salida lo que está sonando en la PC
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

class JotaLink : ServiceBase
{
    const int PORT = 47800, INNER = 47801;
    static readonly string Home = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "JotaLink");

    [STAThread]
    static int Main(string[] args)
    {
        string mode = args.Length > 0 ? args[0] : "";
        if (mode == "--service") ServiceBase.Run(new JotaLink());
        else if (mode == "--as-user" && args.Length > 1) return AsUser(args[1]);
        // Windows no deja bloquear desde la cuenta del sistema: se pide como el usuario.
        else if (mode == "--lock") return RunAsUser("rundll32.exe", "user32.dll,LockWorkStation", false);
        else if (mode == "--capture")
        {
            // ffmpeg como el usuario: la captura de Windows no funciona con la cuenta del sistema.
            var line = new StringBuilder();
            for (int i = 1; i < args.Length; i++) line.Append('"').Append(args[i]).Append("\" ");
            return RunAsUser(Path.Combine(Home, "ffmpeg.exe"), line.ToString(), true);
        }
        else if (mode == "--loopback") Loopback.Run();
        else if (mode == "--tray") Tray.Run();
        else OpenWindow();
        return 0;
    }

    /* ---------- ventana de la PC ---------- */
    static void OpenWindow()
    {
        SetProcessDPIAware();
        bool first;
        using (new Mutex(true, "JotaLinkWindow", out first))
        {
            if (!first)
            {
                IntPtr window = FindWindow(null, "JottaLink");
                if (window != IntPtr.Zero) { ShowWindow(window, 9); SetForegroundWindow(window); }
                return;
            }
            // El ícono de la bandeja, por si no estaba (él solo descarta el repetido).
            using (System.Diagnostics.Process.Start(System.Reflection.Assembly.GetExecutingAssembly().Location, "--tray")) { }
            System.Windows.Forms.Application.EnableVisualStyles();
            System.Windows.Forms.Application.Run(new PcWindow(Data, PORT));
        }
    }
    /* ---------- servicio ---------- */
    Process engine;
    int engineSession = -1;
    readonly object gate = new object();
    TcpListener listener;

    JotaLink() { ServiceName = "JotaLink"; CanHandleSessionChangeEvent = true; }

    protected override void OnStart(string[] args)
    {
        listener = new TcpListener(IPAddress.Any, PORT);
        listener.Start();
        new Thread(Accept) { IsBackground = true }.Start();
        new Thread(Housekeeping) { IsBackground = true }.Start();
    }

    protected override void OnStop()
    {
        listener.Stop();
        KillEngine();
    }

    protected override void OnSessionChange(SessionChangeDescription change)
    {
        // Otro usuario tomó la pantalla: el motor viejo quedó en una sesión que ya no se ve.
        if (engineSession != -1 && engineSession != (int)WTSGetActiveConsoleSessionId()) KillEngine();
    }

    // Que la PC no se duerma sola (si se duerme no se puede conectar) y que en reposo no ocupe memoria.
    void Housekeeping()
    {
        while (true)
        {
            bool awake = true;
            try { awake = !File.ReadAllText(Path.Combine(Data, "settings.json")).Contains("\"keepAwake\":false"); } catch { }
            SetThreadExecutionState(awake ? 0x80000001u : 0x80000000u);
            lock (gate)
            {
                if (engine == null || engine.HasExited)
                {
                    GC.Collect();
                    EmptyWorkingSet(Process.GetCurrentProcess().Handle);
                }
            }
            Thread.Sleep(30000);
        }
    }

    void Accept()
    {
        while (true)
        {
            TcpClient client;
            try { client = listener.AcceptTcpClient(); }
            catch { return; }
            ThreadPool.QueueUserWorkItem(_ => Serve(client));
        }
    }

    static bool Private(IPAddress a)
    {
        if (IPAddress.IsLoopback(a)) return true;
        byte[] b = a.GetAddressBytes();
        if (b.Length != 4) return false;
        return b[0] == 10 || (b[0] == 192 && b[1] == 168) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127) || (b[0] == 169 && b[1] == 254);
    }

    void Serve(TcpClient client)
    {
        try
        {
            IPAddress from = ((IPEndPoint)client.Client.RemoteEndPoint).Address;
            if (!Private(from)) { client.Close(); return; }
            TcpClient inner = Connect();
            if (inner == null) { client.Close(); return; }
            NetworkStream outside = client.GetStream(), inside = inner.GetStream();
            client.NoDelay = inner.NoDelay = true;
            // El motor necesita saber quién es: va antes que todo lo demás.
            byte[] header = Encoding.ASCII.GetBytes("JL " + from + "\n");
            inside.Write(header, 0, header.Length);
            var back = new Thread(() => { Pipe(inside, outside); client.Close(); inner.Close(); }) { IsBackground = true };
            back.Start();
            Pipe(outside, inside);
            client.Close();
            inner.Close();
        }
        catch { client.Close(); }
    }

    static void Pipe(Stream a, Stream b)
    {
        var buffer = new byte[16384];
        try { int n; while ((n = a.Read(buffer, 0, buffer.Length)) > 0) b.Write(buffer, 0, n); }
        catch { }
    }

    TcpClient Connect()
    {
        for (int attempt = 0; attempt < 60; attempt++)
        {
            lock (gate)
            {
                if (engine == null || engine.HasExited || engineSession != (int)WTSGetActiveConsoleSessionId()) StartEngine();
            }
            try { return new TcpClient("127.0.0.1", INNER); }
            catch (SocketException) { Thread.Sleep(150); }
        }
        return null;
    }

    void KillEngine()
    {
        lock (gate)
        {
            try { if (engine != null && !engine.HasExited) engine.Kill(); } catch { }
            engine = null;
            engineSession = -1;
        }
    }

    // El motor corre con la cuenta del sistema dentro de la sesión que se ve: así llega al bloqueo y a los permisos.
    void StartEngine()
    {
        KillEngine();
        int session = (int)WTSGetActiveConsoleSessionId();
        IntPtr own, copy;
        Check(OpenProcessToken(Process.GetCurrentProcess().Handle, 0xF01FF, out own));
        Check(DuplicateTokenEx(own, 0xF01FF, IntPtr.Zero, 2, 1, out copy));
        Check(SetTokenInformation(copy, 12, ref session, 4));

        string home = UserProfile((uint)session);
        Environment.SetEnvironmentVariable("JL_DATA", Data);
        Environment.SetEnvironmentVariable("JL_EXE", Path.Combine(Home, "JotaLink.exe"));
        Environment.SetEnvironmentVariable("JL_FFMPEG", Path.Combine(Home, "ffmpeg.exe"));
        Environment.SetEnvironmentVariable("PATH", Home + ";" + Environment.GetEnvironmentVariable("SystemRoot") + @"\System32");
        if (home != null)
        {
            Environment.SetEnvironmentVariable("JL_HOME", home);
            Environment.SetEnvironmentVariable("APPDATA", Path.Combine(home, @"AppData\Roaming"));
        }

        var si = new STARTUPINFO { cb = Marshal.SizeOf(typeof(STARTUPINFO)), lpDesktop = @"winsta0\default" };
        PROCESS_INFORMATION pi;
        string node = Path.Combine(Home, "node.exe");
        var line = new StringBuilder("\"" + node + "\" \"" + Path.Combine(Home, "engine.js") + "\"");
        Check(CreateProcessAsUser(copy, node, line, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, Home, ref si, out pi));
        engine = Process.GetProcessById((int)pi.dwProcessId);
        IntPtr keep = engine.Handle; // para poder preguntar si sigue vivo
        engineSession = session;
        // Si el servicio muere, el motor y sus ffmpeg mueren con él.
        AssignProcessToJobObject(Job(), pi.hProcess);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        CloseHandle(own);
        CloseHandle(copy);
    }

    static IntPtr job;
    static IntPtr Job()
    {
        if (job != IntPtr.Zero) return job;
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.Basic.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits));
        return job;
    }

    static string UserProfile(uint session)
    {
        IntPtr token;
        if (!WTSQueryUserToken(session, out token)) return null; // pantalla de inicio de sesión: no hay usuario todavía
        var path = new StringBuilder(520);
        int size = path.Capacity;
        bool ok = GetUserProfileDirectory(token, path, ref size);
        CloseHandle(token);
        return ok ? path.ToString() : null;
    }

    /* ---------- abrir como el usuario ---------- */
    static int AsUser(string target)
    {
        string file = target;
        if (target.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || target.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            // explorer.exe se confunde con direcciones que traen "?": va en un acceso directo de internet.
            file = Path.Combine(Data, "link.url");
            File.WriteAllText(file, "[InternetShortcut]\r\nURL=" + target.Replace("\r", "").Replace("\n", "") + "\r\n");
        }
        if (file.Contains("\"")) return 1;
        return RunAsUser(@"..\explorer.exe", "\"" + file + "\"", false);
    }

    // exe: relativo a System32.
    static int RunAsUser(string name, string arguments, bool wait)
    {
        IntPtr token;
        if (!WTSQueryUserToken(WTSGetActiveConsoleSessionId(), out token)) return 1;
        var si = new STARTUPINFO { cb = Marshal.SizeOf(typeof(STARTUPINFO)), lpDesktop = @"winsta0\default" };
        PROCESS_INFORMATION pi;
        IntPtr env;
        CreateEnvironmentBlock(out env, token, false);
        string exe = Path.GetFullPath(Path.Combine(Environment.SystemDirectory, name));
        bool ok = CreateProcessAsUser(token, exe, new StringBuilder("\"" + exe + "\" " + arguments), IntPtr.Zero, IntPtr.Zero, false, wait ? 0x08000400u : 0x400u, env, Home, ref si, out pi);
        if (ok && wait)
        {
            // Si a este proceso lo matan, ffmpeg muere con él.
            AssignProcessToJobObject(Job(), pi.hProcess);
            WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
        }
        CloseHandle(token);
        return ok ? 0 : 1;
    }

    static void Check(bool ok) { if (!ok) throw new Win32Exception(); }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved, lpDesktop, lpTitle; public int x, y, w, h, cx, cy, fill, flags; public short show, cbReserved2; public IntPtr lpReserved2, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public uint dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public ulong r1, r2, r3, r4, r5, r6; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sa, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int len);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr process);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr sa, int level, int type, out IntPtr copy);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, ref int value, int len);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("wtsapi32.dll")] static extern bool WTSQueryUserToken(uint session, out IntPtr token);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern bool GetUserProfileDirectory(IntPtr token, StringBuilder path, ref int size);
    [DllImport("userenv.dll")] static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
}
