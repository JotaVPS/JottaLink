// La ventana de la PC (QR y ajustes): tamaño fijo, centrada, sin botón de agrandar.
// Los datos salen del motor (/api/pc); cerrada la ventana, el motor se apaga solo.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class Toggle : CheckBox
{
    public Toggle() { AutoSize = false; Size = new Size(46, 26); SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); Cursor = Cursors.Hand; }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.Clear(Parent.BackColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var back = new SolidBrush(Checked ? PcWindow.Blue : Color.FromArgb(56, 60, 56)))
        using (var path = PcWindow.Round(new Rectangle(0, 0, 45, 25), 12)) g.FillPath(back, path);
        g.FillEllipse(Brushes.White, Checked ? 23 : 3, 3, 19, 19);
    }
}

// Bloque redondeado, con los bordes suavizados.
class Block : Panel
{
    public int Radius = 26;
    public Block() { DoubleBuffered = true; }
    protected override void OnPaintBackground(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.Clear(Parent.BackColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var brush = new SolidBrush(BackColor))
        using (var path = PcWindow.Round(new Rectangle(0, 0, Width - 1, Height - 1), Radius)) g.FillPath(brush, path);
    }
}

// Botón píldora.
class Pill : Button
{
    public Pill() { SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); Cursor = Cursors.Hand; TabStop = false; }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.Clear(Parent.BackColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var brush = new SolidBrush(BackColor))
        using (var path = PcWindow.Round(new Rectangle(0, 0, Width - 1, Height - 1), (Height - 1) / 2)) g.FillPath(brush, path);
        TextRenderer.DrawText(g, Text, Font, ClientRectangle, ForeColor, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
    }
}

// Barra del costado: el círculo azul se desliza de un ícono al otro. El reloj solo corre mientras se mueve.
class NavBar : Control
{
    const int Step = 55, Top0 = 12;
    static readonly string[] names = { "Conectar", "Desde afuera", "Ajustes" };
    readonly ToolTip tips = new ToolTip();
    const float Ms = 170;
    float y = Top0;
    int target = Top0, hover = -1;
    [DllImport("dwmapi.dll")] static extern int DwmFlush();
    public event Action<int> Picked;

    public NavBar()
    {
        Size = new Size(66, 180);
        Cursor = Cursors.Hand;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
    }

    public void Select(int index)
    {
        target = Top0 + index * Step;
        if (IsHandleCreated && Visible) BeginInvoke((Action)Glide);
        else { y = target; Invalidate(); }
    }

    // Un cuadro por cada refresco del monitor (DwmFlush) y avance según el tiempo real: dura lo mismo a 60 o a 180 Hz.
    void Glide()
    {
        FindForm().Refresh(); // la página nueva se dibuja antes de arrancar, así no traba el primer cuadro
        float from = y, t = 0;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (t < 1 && !IsDisposed)
        {
            t = Math.Min(1, (float)clock.Elapsed.TotalMilliseconds / Ms);
            y = from + (target - from) * (1 - (1 - t) * (1 - t) * (1 - t));
            Refresh();
            DwmFlush();
        }
    }
    static int At(int mouse) { return Math.Max(0, Math.Min(2, (mouse - 8) / Step)); }
    protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); if (Picked != null) Picked(At(e.Y)); }
    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        int i = At(e.Y);
        if (i != hover) { hover = i; tips.SetToolTip(this, names[i]); }
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) tips.Dispose();
        base.Dispose(disposing);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        var g = e.Graphics;
        g.Clear(PcWindow.Back);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var back = new SolidBrush(PcWindow.Card))
        using (var path = PcWindow.Round(new Rectangle(0, 0, 65, 179), 32)) g.FillPath(back, path);
        using (var b = new SolidBrush(PcWindow.Blue)) g.FillEllipse(b, 10, y, 45, 45);
        for (int kind = 0; kind < 3; kind++)
        {
            // El ícono cambia de color a medida que el círculo le pasa por encima.
            float near = Math.Max(0, 1 - Math.Abs(y - (Top0 + kind * Step)) / Step);
            var gray = Color.FromArgb(138, 144, 138);
            var ink = Color.FromArgb((int)(gray.R + (PcWindow.Back.R - gray.R) * near), (int)(gray.G + (PcWindow.Back.G - gray.G) * near), (int)(gray.B + (PcWindow.Back.B - gray.B) * near));
            var state = g.Save();
            g.TranslateTransform(10, Top0 + kind * Step);
            using (var p = new Pen(ink, 2f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round }) Icon(g, p, kind);
            g.Restore(state);
        }
    }

    static void Icon(Graphics g, Pen p, int kind)
    {
        if (kind == 0)
        {
            using (var screen = PcWindow.Round(new Rectangle(12, 13, 22, 15), 3)) g.DrawPath(p, screen);
            g.DrawLine(p, 18, 34, 28, 34);
            g.DrawLine(p, 23, 28, 23, 34);
        }
        else if (kind == 1)
        {
            g.DrawEllipse(p, 12, 12, 22, 22);
            g.DrawEllipse(p, 18, 12, 10, 22);
            g.DrawLine(p, 12, 23, 34, 23);
        }
        else
        {
            int[] knobs = { 27, 18, 25 };
            for (int i = 0; i < 3; i++)
            {
                int row = 15 + i * 8;
                g.DrawLine(p, 13, row, knobs[i] - 4, row);
                g.DrawLine(p, knobs[i] + 4, row, 33, row);
                g.DrawEllipse(p, knobs[i] - 3, row - 3, 6, 6);
            }
        }
    }
}
class PcWindow : Form
{
    public static readonly Color Blue = Color.FromArgb(47, 140, 255), Back = Color.FromArgb(14, 15, 14);
    public static readonly Color Card = Color.FromArgb(24, 26, 24);
    static readonly Color Ink = Color.White, Soft = Color.FromArgb(143, 150, 143), Ghost = Color.FromArgb(39, 43, 39);
    static readonly Color Danger = Color.FromArgb(58, 30, 36), DangerInk = Color.FromArgb(255, 154, 164);
    const string Heavy = "Segoe UI Black";

    readonly string data, address;
    readonly Panel[] pages = new Panel[3];
    readonly NavBar nav = new NavBar { Location = new Point(16, 16) };
    readonly Timer timer = new Timer { Interval = 2000 };
    readonly PictureBox qr;
    readonly Label netLabel, link, who, dot, tsState, stats;
    readonly Button copy, next, kick;
    readonly Toggle awake = new Toggle(), sound = new Toggle();
    Button update, install;
    bool installing;
    ArrayList urls = new ArrayList();
    int net;
    bool busy, loading;
    string shownQr = "";

    public static GraphicsPath Round(Rectangle r, int radius)
    {
        var p = new GraphicsPath();
        int d = radius * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    static Font F(float px, FontStyle style = FontStyle.Regular, string family = "Segoe UI") { return new Font(family, px, style, GraphicsUnit.Pixel); }

    static Label Say(Control parent, string text, int x, int y, int w, int h, float px, Color color, FontStyle style = FontStyle.Regular, string family = "Segoe UI")
    {
        var l = new Label { Text = text, Location = new Point(x, y), Size = new Size(w, h), Font = F(px, style, family), ForeColor = color, BackColor = Color.Transparent, UseMnemonic = false };
        parent.Controls.Add(l);
        return l;
    }

    static Button Push(Control parent, string text, int x, int y, int w, Color back, Color fore, Action click)
    {
        var b = new Pill { Text = text, Location = new Point(x, y), Size = new Size(w, 40), BackColor = back, ForeColor = fore, Font = F(14, FontStyle.Bold) };
        b.Click += delegate { click(); };
        parent.Controls.Add(b);
        return b;
    }

    static Block Box(Control parent, int x, int y, int w, int h, Color color)
    {
        var p = new Block { Location = new Point(x, y), Size = new Size(w, h), BackColor = color };
        parent.Controls.Add(p);
        return p;
    }

    static void Row(Control box, int y, string title, string detail)
    {
        Say(box, title, 24, y, 520, 22, 15, Ink, FontStyle.Bold);
        Say(box, detail, 24, y + 23, 540, 20, 12, Soft);
    }

    static void Title(Control page, string title, string detail)
    {
        Say(page, title, 6, 24, 760, 44, 30, Ink, FontStyle.Regular, Heavy);
        Say(page, detail, 10, 72, 750, 40, 13, Soft);
    }

    public PcWindow(string dataFolder, int port)
    {
        data = dataFolder;
        address = "http://127.0.0.1:" + port + "/";
        Text = "JottaLink";
        AutoScaleMode = AutoScaleMode.None;
        Size = new Size(920, 680);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Back;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

        nav.Picked += Show;
        Controls.Add(nav);

        for (int i = 0; i < 3; i++)
        {
            pages[i] = new Panel { Location = new Point(98, 0), Size = new Size(806, 590), BackColor = Back };
            Controls.Add(pages[i]);
        }
        dot = Say(this, "●", 108, 604, 16, 20, 13, Soft);
        who = Say(this, "Esperando el celu", 128, 605, 420, 20, 12, Soft);

        var home = pages[0];
        var hero = Box(home, 0, 16, 790, 316, Blue);
        hero.Radius = 34;
        Say(hero, "Conectá tu celu", 28, 30, 470, 48, 34, Back, FontStyle.Regular, Heavy);
        Say(hero, "Escaneá el QR o pegá el link en la app.\nEl link es tu llave: no lo compartas.", 33, 84, 440, 44, 14, Back);
        netLabel = Say(hero, "Conectando…", 33, 152, 450, 22, 15, Back, FontStyle.Bold);
        link = Say(hero, "", 33, 178, 450, 40, 12, Back, FontStyle.Regular, "Consolas");
        copy = Push(hero, "Copiar link", 32, 238, 142, Back, Color.FromArgb(143, 188, 255), delegate { Send("copy", net, null, null); copy.Text = "Copiado"; });
        next = Push(hero, "Otra red", 186, 238, 120, Color.FromArgb(34, 101, 190), Ink, delegate { net++; copy.Text = "Copiar link"; Paint_(); });
        var first = Box(home, 0, 444, 790, 100, Card);
        Row(first, 26, "¿Todavía no tenés la app en el celu?", "Tocá el botón, escaneá el QR con la cámara y se descarga.");
        install = Push(first, "Instalar en el celu", 590, 30, 176, Blue, Back, delegate
        {
            installing = !installing;
            // Para instalar conviene el Wi-Fi: el celu todavía puede no tener Tailscale.
            if (installing)
                for (int i = 0; i < urls.Count; i++)
                    if (!((string)((Dictionary<string, object>)urls[i])["url"]).StartsWith("http://100.")) { net = i; break; }
            Paint_();
        });
        var white = Box(hero, 516, 34, 248, 248, Color.White);
        white.Radius = 28;
        qr = new PictureBox { Location = new Point(18, 18), Size = new Size(212, 212), SizeMode = PictureBoxSizeMode.Zoom, BackColor = Color.White };
        white.Controls.Add(qr);
        stats = Say(home, "", 10, 352, 760, 24, 14, Ink, FontStyle.Bold);
        kick = Push(home, "Desconectar el celu", 6, 388, 190, Danger, DangerInk, delegate { Send("kick", null, null, null); });
        next.Visible = kick.Visible = false;

        var away = pages[1];
        Title(away, "Desde cualquier lado", "");
        tsState = (Label)away.Controls[1];
        var steps = Box(away, 0, 122, 790, 150, Card);
        Say(steps, "1.  Instalá Tailscale en esta PC y entrá con tu cuenta.\n\n2.  Instalá Tailscale en el celu con la misma cuenta y dejalo activado.\n\n3.  Volvé a Conectar, elegí \"Desde cualquier lado\" y pegá ese link en la app.", 26, 26, 740, 104, 14, Color.FromArgb(214, 219, 214));
        Say(away, "Va cifrado y sin abrir puertos en el router. La PC tiene que estar prendida.", 10, 290, 750, 20, 13, Soft);
        Push(away, "Abrir la página de descarga", 6, 324, 250, Blue, Back, delegate { Send("tailscale", null, null, null); });

        var settings = pages[2];
        Title(settings, "Ajustes", "Se guardan solos.");
        var switches = Box(settings, 0, 122, 790, 144, Card);
        Row(switches, 20, "Mantener la PC despierta", "No se suspende sola: así siempre te podés conectar.");
        Row(switches, 80, "Mandar sonido al celu", "Apagado consume menos. Vale desde la próxima conexión.");
        awake.Location = new Point(718, 28);
        sound.Location = new Point(718, 88);
        switches.Controls.Add(awake);
        switches.Controls.Add(sound);
        awake.CheckedChanged += delegate { if (!loading) Send("set", null, "keepAwake", awake.Checked); };
        sound.CheckedChanged += delegate { if (!loading) Send("set", null, "audio", sound.Checked); };
        var actions = Box(settings, 0, 282, 790, 144, Card);
        Row(actions, 20, "Archivos recibidos", "Descargas\\JottaLink");
        Row(actions, 80, "Llave nueva", "Desconecta todo y hay que volver a escanear.");
        Push(actions, "Abrir carpeta", 624, 22, 142, Ghost, Ink, delegate { Send("folder", null, null, null); });
        Push(actions, "Generar", 624, 82, 142, Danger, DangerInk, delegate
        {
            if (MessageBox.Show(this, "El celu se desconecta y hay que volver a escanear. ¿Generar una llave nueva?", "JottaLink", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                Send("newkey", null, null, null);
        });

        update = Push(this, "", 690, 594, 196, Blue, Back, Update_);
        update.Visible = false;
        update.BringToFront();

        Show(0);
        Shown += delegate { CheckUpdate(); };
        timer.Tick += delegate { Fetch(); };
        timer.Start();
        Shown += delegate { Fetch(); };
        FormClosed += delegate { timer.Dispose(); };
        // Minimizar = guardarse en la bandeja: la ventana se cierra y libera todo.
        Resize += delegate { if (WindowState == FormWindowState.Minimized) BeginInvoke((Action)Close); };
    }

    void Show(int page)
    {
        for (int i = 0; i < 3; i++) pages[i].Visible = i == page;
        nav.Select(page);
    }

    // La versión publicada en GitHub contra la instalada.
    void CheckUpdate()
    {
        Version mine;
        try { mine = new Version(File.ReadAllText(Path.Combine(Application.StartupPath, "version.txt")).Trim()); } catch { return; }
        ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
        var w = new WebClient();
        w.DownloadStringCompleted += delegate(object s, DownloadStringCompletedEventArgs e)
        {
            w.Dispose();
            Version latest;
            if (IsDisposed || e.Error != null || !Version.TryParse(e.Result.Trim(), out latest) || latest <= mine) return;
            update.Text = "Actualizar a " + latest;
            update.Visible = true;
        };
        w.DownloadStringAsync(new Uri("https://raw.githubusercontent.com/JotaVPS/JottaLink/main/version.txt"));
    }

    void Update_()
    {
        if (MessageBox.Show(this, "Se baja la versión nueva de GitHub y se instala. Tarda un minuto y el celu se desconecta. ¿Actualizar?", "JottaLink", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        var script = Path.Combine(Application.StartupPath, "update.ps1");
        try { using (System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\"") { UseShellExecute = true, Verb = "runas" })) { } }
        catch (System.ComponentModel.Win32Exception) { } // canceló el permiso
    }

    // La llave viaja en la cabecera; si el motor todavía no la creó, una visita cualquiera lo despierta.
    WebClient Client()
    {
        var w = new WebClient { Encoding = Encoding.UTF8, Proxy = null };
        try { w.Headers["x-key"] = File.ReadAllText(Path.Combine(data, "key.txt")).Trim(); } catch { }
        return w;
    }

    void Fetch()
    {
        if (busy) return;
        busy = true;
        var w = Client();
        w.DownloadStringCompleted += delegate(object s, DownloadStringCompletedEventArgs e)
        {
            busy = false;
            w.Dispose();
            if (IsDisposed) return;
            if (e.Error != null) { netLabel.Text = "Sin conexión con el servicio de JottaLink"; return; }
            Apply(new JavaScriptSerializer { MaxJsonLength = 8000000 }.Deserialize<Dictionary<string, object>>(e.Result));
        };
        w.DownloadStringAsync(new Uri(address + "api/pc"));
    }

    void Send(string action, object arg, string name, object value)
    {
        var body = new Dictionary<string, object> { { "action", action }, { "arg", arg }, { "name", name }, { "value", value } };
        var w = Client();
        w.UploadStringCompleted += delegate { w.Dispose(); if (!IsDisposed) Fetch(); };
        w.Headers["Content-Type"] = "application/json";
        w.UploadStringAsync(new Uri(address + "api/pc"), new JavaScriptSerializer().Serialize(body));
    }

    void Apply(Dictionary<string, object> state)
    {
        urls = (ArrayList)state["urls"];
        Paint_();
        var client = state["client"] as string;
        dot.ForeColor = client == null ? Soft : Color.FromArgb(74, 222, 128);
        who.Text = client == null ? "Esperando el celu" : "Celu conectado · " + client;
        kick.Visible = client != null;
        var s = state["stats"] as Dictionary<string, object>;
        stats.Text = s == null ? "" : s["fps"] + " FPS   ·   " + s["mbps"] + " Mbps   ·   " + s["rtt"] + " ms de red   ·   " + s["decode"] + " ms decode";
        tsState.Text = (bool)state["tailscale"] ? "Tailscale está activo en esta PC: ya podés usar el link de \"Desde cualquier lado\"." : "Todavía no detecto Tailscale en esta PC.";
        var settings = (Dictionary<string, object>)state["settings"];
        loading = true;
        awake.Checked = (bool)settings["keepAwake"];
        sound.Checked = (bool)settings["audio"];
        loading = false;
    }

    void Paint_()
    {
        next.Visible = urls.Count > 1;
        if (urls.Count == 0) { netLabel.Text = "No hay red local"; link.Text = ""; return; }
        var u = (Dictionary<string, object>)urls[net % urls.Count];
        netLabel.Text = installing ? "Escaneá con la cámara para bajar la app" : (string)u["label"];
        link.Text = (string)u[installing ? "apk" : "url"];
        install.Text = installing ? "Volver al link" : "Instalar en el celu";
        copy.Visible = !installing;
        var image = (string)u[installing ? "apkQr" : "qr"];
        if (image == shownQr) return;
        shownQr = image;
        var bytes = Convert.FromBase64String(image.Substring(image.IndexOf(',') + 1));
        var old = qr.Image;
        qr.Image = Image.FromStream(new MemoryStream(bytes));
        if (old != null) old.Dispose();
    }

    // Barra de título oscura.
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1;
        DwmSetWindowAttribute(Handle, 20, ref on, 4);
    }
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attribute, ref int value, int size);
}
