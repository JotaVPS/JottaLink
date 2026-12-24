package com.jotta.link;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInstaller;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.view.Display;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;

/** Cáscara nativa: pantalla completa, 120 Hz y la interfaz que sirve la PC. */
public class MainActivity extends Activity {
    private WebView web;
    private AlertDialog dialog;
    private ValueCallback<Uri[]> picker;
    private SensorManager sensors;
    private boolean airOn;

    // Mouse en el aire: cuánto giró el celu desde la lectura anterior, en radianes.
    private final SensorEventListener motion = new SensorEventListener() {
        private final float[] up = { 0, 0, 1 };
        private long last;

        @Override
        public void onSensorChanged(SensorEvent e) {
            float[] v = e.values;
            if (e.sensor.getType() == Sensor.TYPE_GRAVITY) {
                float n = (float) Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
                if (n > 1) for (int i = 0; i < 3; i++) up[i] = v[i] / n;
                return;
            }
            float dt = Math.min(0.05f, Math.max(0, (e.timestamp - last) * 1e-9f));
            last = e.timestamp;
            // Horizontal: giro alrededor de la vertical real, así da igual cuánto se incline el celu.
            float yaw = v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
            web.evaluateJavascript("window.jlGyro&&jlGyro(" + (-yaw * dt) + "," + (-v[0] * dt) + ")", null);
        }

        @Override
        public void onAccuracyChanged(Sensor sensor, int accuracy) {}
    };

    private void listen(boolean on) {
        sensors.unregisterListener(motion);
        if (!on) return;
        for (int type : new int[] { Sensor.TYPE_GYROSCOPE, Sensor.TYPE_GRAVITY }) {
            Sensor sensor = sensors.getDefaultSensor(type);
            // La gravedad solo dice hacia dónde es arriba: con 20 lecturas por segundo sobra.
            if (sensor != null) sensors.registerListener(motion, sensor, type == Sensor.TYPE_GRAVITY ? 50000 : 10000);
        }
    }

    private void setAir(boolean on) {
        if (airOn == on) return;
        airOn = on;
        listen(on);
        // En vertical mientras dura: si no, la pantalla gira al apuntar.
        setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        fastestRefresh();
        sensors = (SensorManager) getSystemService(SENSOR_SERVICE);

        web = new WebView(this);
        web.setBackgroundColor(0xFF000000);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " JotaLinkApp");
        web.addJavascriptInterface(new Bridge(), "JotaNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView v, String url, Bitmap icon) {
                setAir(false);
            }

            // Solo la PC: el puente nativo no queda expuesto a otras páginas.
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !String.valueOf(req.getUrl().getHost()).equals(Uri.parse(v.getUrl()).getHost());
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) askLink("No pude llegar a la PC. ¿Está abierto JottaLink y en la misma red?");
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent pick = params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                pick.setType("*/*");
                startActivityForResult(pick, 1);
                return true;
            }
        });

        // Descargas de la PC al celu: van a la carpeta Descargas, con aviso de Android.
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            Uri from = Uri.parse(url);
            if (!"http".equals(from.getScheme()) || !String.valueOf(from.getHost()).equals(Uri.parse(web.getUrl()).getHost())) return;
            String name = URLUtil.guessFileName(url, disposition, mime);
            if (disposition != null && disposition.contains("''")) name = Uri.decode(disposition.substring(disposition.indexOf("''") + 2)).replace('/', '_');
            DownloadManager.Request request = new DownloadManager.Request(from)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= 29) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            else request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
            ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
        });

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        root.addView(web);
        // La página se achica cuando aparece el teclado, así no tapa la imagen.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int bottom = Build.VERSION.SDK_INT >= 30 ? insets.getInsets(WindowInsets.Type.ime()).bottom : 0;
            v.setPadding(0, 0, 0, bottom);
            return insets;
        });
        setContentView(root);
        immersive();
        open(getIntent());
    }

    // En el mouse en el aire, los botones de volumen hacen de clic.
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        if (airOn && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            if (e.getRepeatCount() == 0) web.evaluateJavascript("window.jlKey&&jlKey(" + (code == KeyEvent.KEYCODE_VOLUME_UP ? 0 : 2)
                    + "," + (e.getAction() == KeyEvent.ACTION_DOWN ? 1 : 0) + ")", null);
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    // Atrás cierra lo que esté abierto en la página (panel, teclado, diálogos) antes de salir.
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("!!(window.jlBack && window.jlBack())", handled -> {
            if (!"true".equals(handled)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (picker == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                files = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                files = new Uri[] { data.getData() };
            }
        }
        picker.onReceiveValue(files);
        picker = null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (INSTALL.equals(intent.getAction())) {
            installStatus(intent);
            return;
        }
        open(intent);
    }

    private void open(Intent intent) {
        Uri data = intent.getData();
        String link = data != null ? data.toString() : getPreferences(MODE_PRIVATE).getString("link", null);
        if (link == null || !load(link)) askLink("Pegá el link que muestra la PC.");
    }

    /** Acepta http://ip:47800/#k=... o jotalink://ip:47800/#k=... y solo direcciones de red privada. */
    private boolean load(String link) {
        String url = link.trim().replaceFirst("^jotalink://", "http://");
        String host = Uri.parse(url).getHost();
        if (!url.startsWith("http://") || host == null || !host.matches(
                "(10|127)(\\.\\d{1,3}){3}|192\\.168(\\.\\d{1,3}){2}|172\\.(1[6-9]|2\\d|3[01])(\\.\\d{1,3}){2}|100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])(\\.\\d{1,3}){2}")) {
            return false;
        }
        getPreferences(MODE_PRIVATE).edit().putString("link", url).apply();
        web.loadUrl(url);
        return true;
    }

    private void askLink(String message) {
        if (dialog != null && dialog.isShowing()) return;
        EditText input = new EditText(this);
        input.setHint("http://192.168...");
        input.setSingleLine();
        input.setText(getPreferences(MODE_PRIVATE).getString("link", ""));
        dialog = new AlertDialog.Builder(this)
                .setTitle("JottaLink")
                .setMessage(message)
                .setView(input)
                .setCancelable(false)
                .setPositiveButton("Conectar", (d, w) -> {
                    dialog = null;
                    if (!load(input.getText().toString())) askLink("Ese link no sirve. Copialo entero desde la PC.");
                })
                .create();
        if (getPreferences(MODE_PRIVATE).getString("mac", null) != null) {
            dialog.setButton(AlertDialog.BUTTON_NEUTRAL, "Prender la PC", (d, w) -> {
                dialog = null;
                wakePc();
                toast("Señal enviada. Reintento en un minuto.");
                web.postDelayed(() -> open(new Intent()), 60000);
            });
        }
        dialog.show();
    }

    /** Wake-on-LAN: solo funciona en la misma red que la PC. */
    private void wakePc() {
        String mac = getPreferences(MODE_PRIVATE).getString("mac", null);
        String link = getPreferences(MODE_PRIVATE).getString("link", null);
        if (mac == null) return;
        new Thread(() -> {
            try (DatagramSocket socket = new DatagramSocket()) {
                socket.setBroadcast(true);
                String[] parts = mac.split(":");
                byte[] packet = new byte[102];
                for (int i = 0; i < 6; i++) packet[i] = (byte) 0xff;
                for (int i = 6; i < 102; i++) packet[i] = (byte) Integer.parseInt(parts[i % 6], 16);
                List<String> targets = new ArrayList<>();
                targets.add("255.255.255.255");
                String host = link == null ? null : Uri.parse(link).getHost();
                if (host != null && !host.startsWith("100.")) targets.add(host.substring(0, host.lastIndexOf('.')) + ".255");
                for (int n = 0; n < 3; n++) {
                    for (String target : targets) socket.send(new DatagramPacket(packet, packet.length, InetAddress.getByName(target), 9));
                }
            } catch (Exception e) {
                toast("No pude mandar la señal: " + e.getMessage());
            }
        }).start();
    }

    private static final String INSTALL = "com.jotta.link.INSTALL";

    /** Baja el APK desde la misma PC conectada y se lo pasa al instalador de Android (que exige la misma firma). */
    private void update() {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            toast("Permití instalar desde JottaLink y volvé a tocar Actualizar.");
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
        }
        String link = getPreferences(MODE_PRIVATE).getString("link", null);
        if (link == null) return;
        Uri pc = Uri.parse(link);
        toast("Descargando actualización…");
        new Thread(() -> {
            try {
                PackageInstaller installer = getPackageManager().getPackageInstaller();
                int id = installer.createSession(new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL));
                try (PackageInstaller.Session session = installer.openSession(id)) {
                    HttpURLConnection c = (HttpURLConnection) new URL("http://" + pc.getEncodedAuthority() + "/JotaLink.apk").openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(15000);
                    if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                    try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("apk", 0, -1)) {
                        byte[] buffer = new byte[65536];
                        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
                        session.fsync(out);
                    }
                    Intent back = new Intent(this, MainActivity.class).setAction(INSTALL);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    session.commit(PendingIntent.getActivity(this, 0, back, flags).getIntentSender());
                }
            } catch (Exception e) {
                toast("No se pudo actualizar: " + e.getMessage());
            }
        }).start();
    }

    private void installStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) startActivity(confirm);
        } else if (status != PackageInstaller.STATUS_SUCCESS) {
            toast("No se instaló: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
    }

    private void toast(String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show());
    }

    private class Bridge {
        @JavascriptInterface
        public void setWake(String mac) {
            if (mac.matches("([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}")) getPreferences(MODE_PRIVATE).edit().putString("mac", mac).apply();
        }

        @JavascriptInterface
        public void wake() {
            wakePc();
        }

        @JavascriptInterface
        public void copy(String text) {
            runOnUiThread(() -> ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("JottaLink", text)));
        }

        @JavascriptInterface
        public String paste() {
            ClipData clip = ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            return text == null ? "" : text.toString();
        }

        @JavascriptInterface
        public int version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        @JavascriptInterface
        public void update() {
            runOnUiThread(MainActivity.this::update);
        }
        @JavascriptInterface
        public void rotate() {
            runOnUiThread(() -> setRequestedOrientation(getResources().getConfiguration().orientation == Configuration.ORIENTATION_PORTRAIT
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT));
        }

        @JavascriptInterface
        public boolean hasGyro() {
            return sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null;
        }

        @JavascriptInterface
        public void air(boolean on) {
            runOnUiThread(() -> setAir(on));
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(MainActivity.this::finishAndRemoveTask);
        }
    }

    private void fastestRefresh() {
        Display display = getWindowManager().getDefaultDisplay();
        Display.Mode current = display.getMode();
        Display.Mode best = current;
        for (Display.Mode m : display.getSupportedModes()) {
            if (m.getPhysicalWidth() == current.getPhysicalWidth() && m.getRefreshRate() > best.getRefreshRate()) best = m;
        }
        WindowManager.LayoutParams p = getWindow().getAttributes();
        p.preferredDisplayModeId = best.getModeId();
        getWindow().setAttributes(p);
    }

    private void immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) immersive();
    }

    // Al salir de la app la página corta la conexión (la PC deja de capturar).
    @Override
    protected void onPause() {
        if (picker == null) web.onPause();
        listen(false);
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (airOn) listen(true);
    }
}
