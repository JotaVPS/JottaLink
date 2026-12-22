// Pantalla de inicio: tu PC, accesos rápidos y apps. El video arranca recién al abrir el escritorio,
// así que mientras estás acá la PC no captura nada.
// Usa lo que declaran app.js y extras.js ($, key, store, connect, disconnect, askKey, askSys, favs, toast).

const home = $('home');
let homeApps = [];
let showAll = false;
let pending = null; // acción a hacer apenas conecte ('extra')

const api = (path, body) => fetch(path, { method: body ? 'POST' : 'GET', headers: { 'x-key': key }, body: body && JSON.stringify(body), cache: 'no-store' });

async function loadHome() {
  $('homeState').textContent = 'Buscando…';
  $('homeState').className = '';
  try {
    const r = await api('/api/home');
    if (r.status === 401) {
      store.set('key', '');
      home.hidden = true;
      return status('Llave incorrecta. Cerrá la app y volvé a pegar el link.');
    }
    const data = await r.json();
    $('pcName').textContent = data.name;
    if (data.thumb) $('thumb').src = data.thumb;
    homeApps = data.apps;
    if (data.mac) window.JotaNative?.setWake?.(data.mac);
    $('homeState').textContent = 'Lista';
    $('homeState').className = 'ok';
    drawHomeApps();
    $('homeWake').hidden = true;
  } catch {
    $('homeState').textContent = 'Sin conexión · tocá para reintentar';
    $('homeWake').hidden = !window.JotaNative?.wake;
  }
}

function drawHomeApps() {
  const q = $('homeSearch').value.trim().toLowerCase();
  const list = homeApps
    .map((name, i) => ({ name, i }))
    .filter((a) => (showAll ? a.name.toLowerCase().includes(q) : favs.has(a.name)))
    .sort((a, b) => favs.has(b.name) - favs.has(a.name))
    .slice(0, 60);
  $('homeSearch').hidden = !showAll;
  $('homeManage').textContent = showAll ? 'Listo' : 'Editar';
  $('homeApps').replaceChildren(...list.map(({ name, i }) => {
    const b = document.createElement('button');
    b.className = 'app';
    const tile = document.createElement('i');
    tile.textContent = name[0].toUpperCase();
    const label = document.createElement('span');
    label.textContent = name;
    b.append(tile, label);
    if (showAll) b.classList.toggle('fav', favs.has(name));
    b.onclick = async () => {
      if (!showAll) {
        toast(`Abriendo ${name}…`);
        return api('/api/cmd', { run: i }).catch(() => toast('No llegué a la PC.'));
      }
      if (!favs.delete(name)) favs.add(name);
      store.set('favs', JSON.stringify([...favs]));
      drawHomeApps();
      drawApps();
    };
    return b;
  }));
  $('homeEmpty').hidden = list.length > 0;
}

function goHome() {
  disconnect();
  board(false);
  openPanel(false);
  if (document.body.classList.contains('game')) game(false);
  pending = null;
  home.hidden = false;
  loadHome();
}

function openDesktop(options = {}) {
  home.hidden = true;
  viewOnly = !!options.viewOnly;
  $('bView').classList.toggle('on', viewOnly);
  pending = options.extra ? 'extra' : null;
  connect();
}

// La segunda pantalla se pide cuando la PC avisa que está lista.
const hostMessage = window.jlMessage;
window.jlMessage = (m) => {
  hostMessage(m);
  if (m.t === 'info' && pending === 'extra') {
    pending = null;
    if (m.canExtra && !m.extra) send(['ext', 1]);
  }
};

$('openDesktop').onclick = () => openDesktop();
$('qView').onclick = () => openDesktop({ viewOnly: true });
$('qExtra').onclick = () => openDesktop({ extra: true });
$('qFiles').onclick = () => $('files').click();

const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
async function getFiles() {
  if (window.JotaNative && !(window.JotaNative.version?.() >= 5)) return toast('Primero actualizá la app para poder descargar.');
  openPanel(false);
  $('fileList').textContent = 'Buscando…';
  $('filesDialog').showModal();
  try {
    const files = await (await api('/api/files')).json();
    $('fileList').replaceChildren(...files.map((f) => {
      const b = document.createElement('button');
      b.className = 'row';
      const name = document.createElement('span');
      const info = document.createElement('small');
      name.textContent = f.name;
      info.textContent = size(f.size);
      b.append(name, info);
      b.onclick = async () => {
        const { url } = await (await api('/api/link', { name: f.name })).json();
        if (!url) return toast('Ese archivo ya no está.');
        const a = document.createElement('a');
        a.href = url;
        a.download = f.name;
        a.click();
        toast(`Descargando ${f.name}…`);
      };
      return b;
    }));
    if (!files.length) $('fileList').textContent = 'Descargas está vacía.';
  } catch {
    $('fileList').textContent = 'No llegué a la PC.';
  }
}
$('qGet').onclick = $('bGet').onclick = getFiles;
$('filesClose').onclick = () => $('filesDialog').close();

if (window.JotaNative && window.JotaNative.version?.() < APK) {
  $('homeUpdate').hidden = false;
  $('homeUpdate').onclick = () => window.JotaNative.update();
}
$('qPower').onclick = () => { $('power').hidden = !$('power').hidden; };
for (const b of $('power').children) {
  b.onclick = () => askSys(b.dataset.power, b.textContent, () => api('/api/cmd', { sys: b.dataset.power }).then(() => toast('Listo.')).catch(() => toast('No llegué a la PC.')));
}
$('homeManage').onclick = () => { showAll = !showAll; drawHomeApps(); };
$('homeSearch').oninput = drawHomeApps;
$('homeState').onclick = loadHome;
$('homeWake').onclick = () => {
  window.JotaNative.wake();
  toast('Señal de encendido enviada. Puede tardar un minuto.');
  [20000, 40000, 60000].forEach((ms) => setTimeout(() => !home.hidden && loadHome(), ms));
};
$('bHome').onclick = goHome;
document.addEventListener('visibilitychange', () => !document.hidden && !home.hidden && loadHome());

if (key) {
  home.hidden = false;
  loadHome();
} else askKey();
