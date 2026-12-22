// Extras del lado de la PC: apps del menú Inicio, uso de CPU/GPU y archivos que llegan del celu.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// El celu solo manda un índice de esta lista: nunca una ruta ni un comando.
let apps = [];
function listApps() {
  const roots = [process.env.ProgramData, process.env.APPDATA].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  const found = new Map();
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (/\.(lnk|url)$/i.test(e.name) && !/uninstall|desinstal|readme|help|ayuda|website|documenta/i.test(e.name)) found.set(e.name.replace(/\.(lnk|url)$/i, ''), full);
    }
  };
  for (const root of roots) walk(root, 0);
  apps = [...found].sort((a, b) => a[0].localeCompare(b[0], 'es'));
  return apps.map((a) => a[0]);
}
const appPath = (i) => apps[i]?.[1];

let prev = null;
function cpuLoad() {
  const now = os.cpus().reduce((t, c) => {
    const total = Object.values(c.times).reduce((a, b) => a + b, 0);
    return { total: t.total + total, idle: t.idle + c.times.idle };
  }, { total: 0, idle: 0 });
  const load = prev ? 100 * (1 - (now.idle - prev.idle) / (now.total - prev.total || 1)) : 0;
  prev = now;
  return Math.round(load);
}

function stats(done) {
  const base = { cpu: cpuLoad(), ram: Math.round(100 * (1 - os.freemem() / os.totalmem())) };
  execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 2000 }, (err, out) => {
    const [gpu, temp] = err ? [] : String(out).split('\n')[0].split(',').map(Number);
    done({ ...base, gpu, temp });
  });
}

// Guarda lo que sube el celu en `dir`, sin pisar nada ni salirse de la carpeta.
function receive(req, res, dir, name) {
  const clean = path.basename(String(name || 'archivo')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(-120) || 'archivo';
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(clean);
  let file = path.join(dir, clean);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${path.basename(clean, ext)} (${i})${ext}`);
  const out = fs.createWriteStream(file, { flags: 'wx' });
  const fail = () => { out.destroy(); fs.rm(file, { force: true }, () => {}); };
  req.on('aborted', fail);
  out.on('error', () => { fail(); res.writeHead(500).end(); });
  out.on('finish', () => res.writeHead(200).end(path.basename(file)));
  req.pipe(out);
}

module.exports = { listApps, appPath, stats, receive };
