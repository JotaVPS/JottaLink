// El ícono junto al reloj, directo contra Windows (sin WinForms) para que ocupe KB.
// La ventana es otro proceso: nace al abrirla y muere al minimizar o cerrar.
using System;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

static class Tray
{
    delegate IntPtr WndProc(IntPtr h, uint m, IntPtr w, IntPtr l);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASS { public uint style; public WndProc proc; public int clsExtra, wndExtra; public IntPtr instance, icon, cursor, background; public string menu, name; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ICONDATA
    {
        public int size; public IntPtr hwnd; public int id, flags, callback; public IntPtr icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string tip;
        public int state, stateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string info;
        public int version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string infoTitle;
        public int infoFlags; public Guid guid; public IntPtr balloonIcon;
    }
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr w, l; public uint time; public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClass(ref WNDCLASS c);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMessage(out MSG msg, IntPtr h, uint min, uint max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DispatchMessage(ref MSG msg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessage(string name);
    [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr h, IntPtr id, uint ms, IntPtr proc);
    [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool AppendMenu(IntPtr menu, uint flags, IntPtr id, string text);
    [DllImport("user32.dll")] static extern int TrackPopupMenu(IntPtr menu, uint flags, int x, int y, int reserved, IntPtr h, IntPtr rect);
    [DllImport("user32.dll")] static extern bool DestroyMenu(IntPtr menu);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIcon(int message, ref ICONDATA data);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint ExtractIconEx(string file, int index, IntPtr large, out IntPtr small, uint count);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr process, IntPtr min, IntPtr max);

    const int CALLBACK = 0x8001;
    static WndProc proc; // la referencia evita que el recolector se lleve la función
    static ICONDATA data;
    static uint taskbar;
    static string exe;

    public static void Run()
    {
        bool first;
        using (new Mutex(true, "JotaLinkTray", out first))
        {
            if (!first) return;
            exe = Assembly.GetExecutingAssembly().Location;
            proc = Handle;
            var c = new WNDCLASS { proc = proc, name = "JotaLinkTray" };
            RegisterClass(ref c);
            IntPtr window = CreateWindowEx(0, c.name, "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            data = new ICONDATA { hwnd = window, id = 1, flags = 7, callback = CALLBACK, tip = "JottaLink", info = "", infoTitle = "" };
            data.size = Marshal.SizeOf(typeof(ICONDATA));
            ExtractIconEx(exe, 0, IntPtr.Zero, out data.icon, 1);
            taskbar = RegisterWindowMessage("TaskbarCreated");
            Shell_NotifyIcon(0, ref data);
            SetTimer(window, (IntPtr)1, 3000, IntPtr.Zero);
            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref msg);
            Shell_NotifyIcon(2, ref data);
        }
    }

    static IntPtr Handle(IntPtr h, uint m, IntPtr w, IntPtr l)
    {
        if (m == CALLBACK)
        {
            int mouse = (int)l;
            if (mouse == 0x202) Open(); // clic izquierdo
            else if (mouse == 0x205) Menu(h); // clic derecho
            return IntPtr.Zero;
        }
        // Devuelve la memoria que no está usando.
        if (m == 0x113) { SetProcessWorkingSetSize(GetCurrentProcess(), (IntPtr)(-1), (IntPtr)(-1)); SetTimer(h, (IntPtr)1, 30000, IntPtr.Zero); return IntPtr.Zero; }
        if (m == taskbar) Shell_NotifyIcon(0, ref data); // se reinició el Explorador
        return DefWindowProc(h, m, w, l);
    }

    static void Open()
    {
        AllowSetForegroundWindow(-1);
        using (Process.Start(exe)) { }
    }

    static void Menu(IntPtr h)
    {
        IntPtr menu = CreatePopupMenu();
        AppendMenu(menu, 0, (IntPtr)1, "Abrir JottaLink");
        AppendMenu(menu, 0, (IntPtr)2, "Salir (el celu sigue pudiendo conectarse)");
        POINT p;
        GetCursorPos(out p);
        SetForegroundWindow(h);
        int chosen = TrackPopupMenu(menu, 0x100, p.x, p.y, 0, h, IntPtr.Zero);
        DestroyMenu(menu);
        if (chosen == 1) Open();
        else if (chosen == 2) PostQuitMessage(0);
    }
}
