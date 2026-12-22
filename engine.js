// Motor de JotaLink: lo levanta el servicio cuando se conecta el celu y se cierra solo si nadie lo usa.
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const win = require('./win');
const input = require('./input');
const vdisplay = require('./vdisplay');
const share = require('./share');
const audio = require('./audio');
const video = require('./video');
const pcx = require('./pc');

const PORT = 47800; // el que ve el celu (lo atiende el servicio)
const INNER = +process.env.JL_PORT || 47801; // el del motor, solo para esta PC
const TEST = process.argv.includes('--test'); // sin servicio: conexiones directas
const DATA = process.env.JL_DATA || path.join(__dirname, 'data');
const HOME = process.env.JL_HOME || os.homedir();
const DOWNLOADS = path.join(HOME, 'Downloads');
const EXE = process.env.JL_EXE || path.join(__dirname, 'JotaLink.exe');

let client = null;
let key;
let displayIndex = 0;
let cursorTimer = null;
let warned = 0;
let lastStats = null;
let native = null; // video
let sound = null;
let lastUse = Date.now();
let busy = 0; // pedidos en curso (subidas y descargas)

const keyFile = () => path.join(DATA, 'key.txt');
function loadKey(regenerate) {
  if (!regenerate && fs.existsSync(keyFile())) return fs.readFileSync(keyFile(), 'utf8').trim();
  const k = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(keyFile(), k);
  return k;
}
const settingsFile = path.join(DATA, 'settings.json');
let settings = { keepAwake: true, audio: true };
try { Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch {}

// Registro corto para saber qué pasó (se reinicia al pasar los 200 KB).
const LOG = path.join(DATA, 'engine.log');
console.log = console.error = (...a) => {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 2e5) fs.rmSync(LOG);
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${a.join(' ')}\n`);
  } catch {}
};
process.on('uncaughtException', (e) => { console.error(e.stack || e.message); process.exit(1); });

const remote = (socket) => socket.realIp || socket.remoteAddress;
// Conectarse desde la misma PC: mandarle su propio audio haría un acople infinito.
const isThisPc = (addr = '') => {
  const a = addr.replace(/^::ffff:/, '');
  return a === '::1' || a.startsWith('127.') || Object.values(os.networkInterfaces()).flat().some((i) => i.address === a);
};

// Solo red local y Tailscale (100.64/10): nada entra desde internet abierto.
function isPrivate(addr = '') {
  const a = addr.replace(/^::ffff:/, '');
  if (a === '::1' || /^f[cd]|^fe80/i.test(a)) return true;
  const [x, y] = a.split('.').map(Number);
  return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254);
}

function urls() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254') || !isPrivate(a.address)) continue;
      const tail = /tailscale/i.test(name) || a.address.startsWith('100.');
      list.push({ label: tail ? 'Desde cualquier lado (Tailscale)' : `En casa (${name})`, url: `http://${a.address}:${PORT}/#k=${key}` });
    }
  }
  return list;
}

const FILES = {
  '/icon.png': ['icon.png', 'image/png'],
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript'],
  '/extras.js': ['extras.js', 'text/javascript'],
  '/home.js': ['home.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/manifest.json': ['manifest.json', 'application/json'],
  '/JotaLink.apk': ['JotaLink.apk', 'application/vnd.android.package-archive'],
};

// Vista previa del inicio: el fondo de escritorio achicado.
function thumbnail() {
  const file = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
  if (!fs.existsSync(file)) return '';
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { windowsHide: true, timeout: 5000, maxBuffer: 4e6 });
  return r.status === 0 ? 'data:image/jpeg;base64,' + r.stdout.toString('base64') : '';
}
function homeInfo(res) {
  // MAC de la placa de red, para que el celu pueda prender la PC.
  const card = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(i.address));
  json(res, { name: os.hostname(), thumb: thumbnail(), apps: pcx.listApps(), mac: card?.mac || '' });
}

function json(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function readJson(req, res, then) {
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 1000) req.destroy(); });
  req.on('end', () => {
    let m;
    try { m = JSON.parse(body); } catch { return res.writeHead(400).end(); }
    then(m || {});
  });
}

// Lo que se abre desde el celu corre como el usuario, nunca con los permisos del servicio.
function openAsUser(target) {
  execFile(EXE, ['--as-user', target], () => {});
}
function system(action) {
  win.follow();
  if (action === 'lock') execFile(EXE, ['--lock'], () => {});
  else if (action === 'sleep') setTimeout(input.sleep, 500);
  else if (action === 'restart' || action === 'shutdown') execFile('shutdown', [action === 'restart' ? '/r' : '/s', '/t', '5']);
}
function runApp(i) {
  const file = pcx.appPath(i | 0);
  if (file) openAsUser(file);
}
function command(req, res) {
  readJson(req, res, (m) => {
    if (typeof m.sys === 'string') system(m.sys);
    else if (Number.isInteger(m.run)) runApp(m.run);
    res.writeHead(204).end();
  });
}

// Ventana de la PC (QR y ajustes): solo desde esta PC y con la llave.
const qrCache = new Map();
async function pcState(res) {
  const list = await Promise.all(urls().map(async (u) => {
    if (!qrCache.has(u.url)) qrCache.set(u.url, await QRCode.toDataURL(u.url, { margin: 2, width: 420 }));
    // QR aparte para bajar la app con la cámara del celu (la APK no lleva la llave).
    const apk = new URL('/JotaLink.apk', u.url).href;
    if (!qrCache.has(apk)) qrCache.set(apk, await QRCode.toDataURL(apk, { margin: 2, width: 420 }));
    return { ...u, qr: qrCache.get(u.url), apk, apkQr: qrCache.get(apk) };
  }));
  json(res, { urls: list, client: client ? client.ip : null, stats: client ? lastStats : null, tailscale: list.some((u) => u.url.startsWith('http://100.')), settings });
}
function pcAction(req, res) {
  readJson(req, res, (m) => {
    if (m.action === 'copy') win.writeClipboard(urls()[m.arg | 0]?.url || '');
    else if (m.action === 'folder') {
      const dir = path.join(DOWNLOADS, 'JottaLink');
      fs.mkdirSync(dir, { recursive: true });
      openAsUser(dir);
    } else if (m.action === 'newkey') {
      key = loadKey(true);
      qrCache.clear();
      client?.close(4001);
    } else if (m.action === 'kick') client?.close(4000);
    else if (m.action === 'tailscale') openAsUser('https://tailscale.com/download/windows');
    else if (m.action === 'set' && (m.name === 'keepAwake' || m.name === 'audio')) {
      settings[m.name] = !!m.value;
      fs.writeFileSync(settingsFile, JSON.stringify(settings));
    }
    res.writeHead(204).end();
  });
}
const server = http.createServer((req, res) => {
  lastUse = Date.now();
  busy++;
  res.on('close', () => { busy--; lastUse = Date.now(); });
  if (!isPrivate(remote(req.socket))) return res.writeHead(403).end();
  const url = req.url.split('?')[0];
  // Todo lo que no es un archivo de la interfaz pide la llave.
  if (url.startsWith('/dl/') && req.method === 'GET') return share.send(url.slice(4), res);
  if (url === '/upload' || url.startsWith('/api/')) {
    const ip = remote(req.socket);
    const got = Buffer.from(String(req.headers['x-key'] || ''));
    const want = Buffer.from(key);
    if ((fails.get(ip) || 0) >= 10 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      fails.set(ip, (fails.get(ip) || 0) + 1);
      return res.writeHead(401).end();
    }
    if (url === '/upload' && req.method === 'POST') return pcx.receive(req, res, path.join(DOWNLOADS, 'JottaLink'), new URL(req.url, 'http://x').searchParams.get('name'));
    if (url === '/api/home' && req.method === 'GET') return homeInfo(res);
    if (url === '/api/cmd' && req.method === 'POST') return command(req, res);
    if (url === '/api/files' && req.method === 'GET') return json(res, share.list(DOWNLOADS));
    if (url === '/api/link' && req.method === 'POST') return readJson(req, res, (m) => json(res, { url: share.ticket(DOWNLOADS, m.name) }));
    if (url.startsWith('/api/pc') && /^(::1|127\.|::ffff:127\.)/.test(remote(req.socket))) return req.method === 'POST' ? pcAction(req, res) : pcState(res);
    return res.writeHead(404).end();
  }
  const file = FILES[url];
  if (!file || !fs.existsSync(path.join(__dirname, 'public', file[0]))) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer' });
  fs.createReadStream(path.join(__dirname, 'public', file[0])).pipe(res);
});

const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });
const fails = new Map();

wss.on('connection', (ws, req) => {
  const ip = remote(req.socket);
  if (!isPrivate(ip) || (fails.get(ip) || 0) >= 10) return ws.close(4003);
  let authed = false;
  const timeout = setTimeout(() => !authed && ws.close(4001), 5000);
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!authed) {
      const got = Buffer.from(String(msg.auth || ''));
      const want = Buffer.from(key);
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
        fails.set(ip, (fails.get(ip) || 0) + 1);
        setTimeout(() => fails.delete(ip), 10 * 60 * 1000);
        return ws.close(4001);
      }
      authed = true;
      clearTimeout(timeout);
      ws.local = isThisPc(ip);
      ws.ip = ip.replace(/^::ffff:/, '');
      lastStats = null;
      startClient(ws, msg);
    } else if (ws === client) {
      lastUse = Date.now();
      if (msg.answer) sound?.answer(msg.answer);
      else if (msg.ice) sound?.candidate(msg.ice);
      else if (msg.vanswer) native?.answer(msg.vanswer);
      else if (msg.vice) native?.candidate(msg.vice);
    }
  });
  ws.on('close', () => {
    clearTimeout(timeout);
    if (ws === client) stopClient();
  });
});

const toClient = (m) => native?.send(m);
const signal = (ws) => (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));

function setSound(on) {
  sound?.stop();
  sound = on && client && !client.local && settings.audio ? audio.start({ signal: signal(client), log: console.log }) : null;
}

function startClient(ws, hello) {
  if (client) { const old = client; client = null; old.close(4000); stopClient(); }
  client = ws;
  displayIndex = 0;
  win.follow();
  ownCursor = !!hello.cursor; // el celu dibuja el cursor: no se graba el de la PC
  native = video.start({ settings: hello.video, display: captureTarget(), mouse: !ownCursor, input: handleInput, log: (m) => console.log(m), signal: signal(ws) });
  setSound(hello.sound !== false);
}

function stopClient() {
  client = null;
  vdisplay.remove();
  extraId = null;
  native?.stop();
  native = null;
  sound?.stop();
  sound = null;
  win.follow();
  input.releaseAll();
  clearInterval(cursorTimer);
  clearInterval(clipTimer);
  lastUse = Date.now();
}

const displays = () => win.displays();
const currentDisplay = () => displays()[displayIndex] || displays()[0] || { x: 0, y: 0, width: 1920, height: 1080 };
function captureTarget() {
  const d = currentDisplay();
  return { output: Math.max(0, displays().filter((x) => x.id !== extraId).findIndex((x) => x.id === d.id)), hmonitor: d.hmonitor, virtual: d.id === extraId, w: d.width, h: d.height };
}
// Celu como segunda pantalla: monitor virtual que existe mientras esté el interruptor prendido.
let extraId = null;
let clipLast = '';
let clipTimer = null;

// Lo que copiás en la PC viaja al celu mientras está conectado.
function watchClipboard() {
  clearInterval(clipTimer);
  clipLast = win.readClipboard();
  clipTimer = setInterval(() => {
    const text = win.readClipboard();
    if (!text || text === clipLast) return;
    clipLast = text;
    toClient({ t: 'clip', auto: true, text });
  }, 1000);
}
let ownCursor = false;
let extraBusy = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function showDisplay(index) {
  displayIndex = index;
  const d = currentDisplay();
  if (d.id === extraId) {
    const r = d;
    native?.set({ display: captureTarget() });
    // Esa captura solo manda cuadros cuando algo cambia: se mueve el cursor para que aparezca la imagen.
    [200, 700, 1500].forEach((ms, i) => setTimeout(() => extraId !== null && input.moveTo(r.x + r.width / 2 + i, r.y + r.height / 2), ms));
  } else native?.set({ display: captureTarget() });
  toClient(info());
}

async function setExtra(on) {
  if (extraBusy) return;
  if (!on) {
    if (extraId === null) return;
    vdisplay.remove();
    const gone = extraId;
    extraBusy = true;
    for (let i = 0; i < 25 && displays().some((d) => d.id === gone); i++) await sleep(200);
    extraBusy = false;
    extraId = null;
    if (client) showDisplay(0);
    return;
  }
  const fail = (text) => { vdisplay.remove(); toClient({ t: 'msg', text }); toClient(info()); };
  if (extraId !== null) return;
  if (!native) return fail('La segunda pantalla necesita una placa NVIDIA.');
  extraBusy = true;
  const before = new Set(displays().map((d) => d.id));
  let found = null;
  if (vdisplay.add()) {
    for (let i = 0; i < 25 && !found; i++) {
      await sleep(200);
      found = displays().find((d) => !before.has(d.id));
    }
  }
  extraBusy = false;
  if (!found || !client) return fail('No se pudo crear la segunda pantalla (hace falta el monitor virtual de Parsec).');
  extraId = found.id;
  showDisplay(displays().findIndex((d) => d.id === extraId));
}

function info() {
  return {
    t: 'info',
    extra: extraId !== null,
    canExtra: vdisplay.available(),
    ownCursor: !!native && ownCursor,
    current: displayIndex,
    displays: displays().map((d) => ({ w: d.width, h: d.height, hz: d.hz })),
  };
}

function watchCursor() {
  clearInterval(cursorTimer);
  let last = '';
  cursorTimer = setInterval(() => {
    win.follow();
    const p = input.cursor();
    if (!p) return;
    const r = currentDisplay();
    const x = +((p.x - r.x) / r.width).toFixed(4);
    const y = +((p.y - r.y) / r.height).toFixed(4);
    const h = input.visible() ? 0 : 1; // los juegos esconden el cursor
    if (`${x},${y},${h}` === last) return;
    last = `${x},${y},${h}`;
    toClient({ t: 'c', x, y, h });
  }, 16);
}

const num = (v, max = 4000) => (Number.isFinite(v) ? Math.max(-max, Math.min(max, v)) : 0);

// Mensajes que llegan por el data channel del celu.
function handleInput(m) {
  if (!client || !Array.isArray(m)) return;
  const [t, a, b] = m;
  lastUse = Date.now();
  win.follow(); // puede haber aparecido el bloqueo o el cartel de permisos
  if (t === 's') {
    lastStats = { fps: num(a?.fps), mbps: num(a?.mbps), rtt: num(a?.rtt), decode: num(a?.decode) };
    fs.writeFile(path.join(DATA, 'stats.json'), JSON.stringify(a).slice(0, 500), () => {});
  }
  else if (t === 'sys') {
    system(a);
  } else if (t === 'm') {
    if (!input.move(num(a), num(b), currentDisplay()) && Date.now() - warned > 8000) {
      warned = Date.now();
      toClient({ t: 'msg', text: 'Hay una ventana de administrador adelante: Windows no deja controlarla.' });
    }
  }
  else if (t === 'a') {
    const r = currentDisplay();
    input.moveTo(r.x + Math.min(1, Math.max(0, num(a))) * (r.width - 1), r.y + Math.min(1, Math.max(0, num(b))) * (r.height - 1));
  } else if (t === 'b') input.button(a, !!b);
  else if (t === 'w') input.wheel(num(a), num(b));
  else if (t === 'k') input.key(a | 0, !!b);
  else if (t === 't') input.text(String(a).slice(0, 5000));
  else if (t === 'd') {
    if (displays()[a]) showDisplay(a);
  } else if (t === 'cursor') {
    ownCursor = !!a;
    native?.set({ mouse: !ownCursor });
    toClient(info());
  } else if (t === 'ext') {
    setExtra(!!a);
  } else if (t === 'q') {
    native?.set({ settings: a });
  } else if (t === 'hello') {
    toClient(info());
    watchCursor();
    watchClipboard();
  } else if (t === 'clipget') toClient({ t: 'clip', text: win.readClipboard() });
  else if (t === 'clipset') win.writeClipboard((clipLast = String(a).slice(0, 20000)));
  else if (t === 'apps') toClient({ t: 'apps', list: pcx.listApps() });
  else if (t === 'run') {
    runApp(a);
  } else if (t === 'url') {
    if (/^https?:\/\/[^\s]+$/i.test(String(a))) openAsUser(String(a));
  } else if (t === 'pc') pcx.stats((s) => toClient({ t: 'pc', ...s }));
  else if (t === 'audio') setSound(!!a);
}

// Si cambia el escritorio (bloqueo, inicio de sesión, cartel de permisos) la captura se muda.
let lastDesktop = 'Default';
setInterval(() => {
  const now = win.follow();
  if (now !== lastDesktop) {
    lastDesktop = now;
    native?.set({ display: captureTarget() });
  }
}, 250);

key = loadKey();
try { os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch {}
// Sin nadie conectado el motor se cierra: en reposo queda solo el servicio.
if (!TEST) setInterval(() => !client && !busy && Date.now() - lastUse > 90000 && process.exit(0), 5000);

// El servicio antepone una línea "JL <ip>" para que el motor sepa quién es el celu.
const front = TEST ? server : net.createServer((socket) => {
  socket.on('error', () => {});
  socket.once('data', (first) => {
    const cut = first.indexOf(10);
    const found = /^JL (\S+)$/.exec(first.slice(0, cut).toString());
    if (!found) return socket.destroy();
    socket.realIp = found[1];
    socket.pause();
    if (first.length > cut + 1) socket.unshift(first.slice(cut + 1));
    server.emit('connection', socket);
    socket.resume();
  });
});
front.on('error', (e) => { console.error('No se pudo abrir el puerto', INNER, e.message); process.exit(1); });
front.listen(INNER, '127.0.0.1', () => console.log(`motor en ${INNER}`));
process.on('exit', () => { native?.stop(); sound?.stop(); input.releaseAll(); });