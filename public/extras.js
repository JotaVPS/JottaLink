// Funciones propias de JotaLink: pestañas del panel, apps, estado de la PC, archivos y modo juego.
// Usa lo que declara app.js ($, send, store, key, openPanel, releaseMods).

/* ---------- pestañas ---------- */
let page = 'pControl';
for (const b of $('pages').children) {
  b.onclick = () => {
    page = b.dataset.page;
    for (const x of $('pages').children) x.classList.toggle('on', x === b);
    for (const p of document.querySelectorAll('.page')) p.hidden = p.id !== page;
    if (page === 'pApps') send(['apps']);
    if (page === 'pPc') send(['pc']);
  };
}
// Solo se consulta la PC mientras se está mirando esa pestaña.
setInterval(() => !$('panel').hidden && page === 'pPc' && send(['pc']), 2000);

/* ---------- apps del menú Inicio ---------- */
let apps = [];
const favs = new Set(JSON.parse(store.get('favs', '[]')));

function drawApps() {
  const q = $('search').value.trim().toLowerCase();
  const list = apps
    .map((name, i) => ({ name, i }))
    .filter((a) => a.name.toLowerCase().includes(q))
    .sort((a, b) => favs.has(b.name) - favs.has(a.name))
    .slice(0, 40);
  $('apps').replaceChildren(...list.map(({ name, i }) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.textContent = name;
    row.onclick = () => { send(['run', i]); openPanel(false); };
    const star = document.createElement('button');
    star.className = 'star' + (favs.has(name) ? ' on' : '');
    star.textContent = '★';
    star.setAttribute('aria-label', 'Favorito');
    star.onclick = (e) => {
      e.stopPropagation();
      if (!favs.delete(name)) favs.add(name);
      store.set('favs', JSON.stringify([...favs]));
      drawApps();
    };
    row.append(star);
    return row;
  }));
}
$('search').oninput = drawApps;

window.jlMessage = (m) => {
  if (m.t === 'apps') {
    apps = m.list;
    drawApps();
  } else if (m.t === 'pc') {
    const pct = (v) => (Number.isFinite(v) ? `${v}%` : '–');
    $('vCpu').textContent = pct(m.cpu);
    $('vGpu').textContent = pct(m.gpu);
    $('vRam').textContent = pct(m.ram);
    $('vTemp').textContent = Number.isFinite(m.temp) ? `${m.temp}°` : '–';
  }
};

/* ---------- abrir link y mandar archivos ---------- */
$('urlForm').onsubmit = (e) => {
  e.preventDefault();
  const url = $('url').value.trim();
  if (!url) return;
  send(['url', /^https?:\/\//i.test(url) ? url : `https://${url}`]);
  $('url').value = '';
  openPanel(false);
};

function upload(file) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/upload?name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('x-key', key);
    x.upload.onprogress = (e) => { $('upload').textContent = `${file.name}: ${Math.round((100 * e.loaded) / e.total)}%`; };
    x.onload = () => (x.status === 200 ? resolve() : reject());
    x.onerror = reject;
    x.send(file);
  });
}
$('files').addEventListener('click', () => { window.jlPicking = true; });
$('files').addEventListener('cancel', () => { window.jlPicking = false; });
$('files').onchange = async () => {
  window.jlPicking = false;
  const list = [...$('files').files];
  try {
    for (const f of list) await upload(f);
    $('upload').textContent = `Listo: ${list.length} en Descargas\\JottaLink.`;
    toast($('upload').textContent);
  } catch {
    $('upload').textContent = 'No se pudo mandar. Probá de nuevo.';
    toast($('upload').textContent);
  }
  $('files').value = '';
};

/* ---------- modo juego ---------- */
const held = new Set();
function setKey(vk, down) {
  if (held.has(vk) === down) return;
  if (down) held.add(vk);
  else held.delete(vk);
  send(['k', vk, down ? 1 : 0]);
}

const W = 87, A = 65, S = 83, D = 68, SHIFT = 16;
let stickId = null;
let origin = null; // centro del joystick: donde apoyaste el pulgar
let running = false; // Shift puesto por la palanca, aparte del botón Shift
function stickMove(e) {
  const reach = 52; // px hasta el borde
  let x = (e.clientX - origin.x) / reach;
  let y = (e.clientY - origin.y) / reach;
  const d = Math.hypot(x, y);
  if (d > 1) { x /= d; y /= d; }
  $('stick').firstElementChild.style.transform = `translate(${x * 37}px,${y * 37}px)`;
  // 8 direcciones: cada eje entra a partir de ~22° del otro.
  const on = d > 0.25;
  const len = Math.hypot(x, y) || 1;
  setKey(W, on && y / len < -0.38);
  setKey(S, on && y / len > 0.38);
  setKey(A, on && x / len < -0.38);
  setKey(D, on && x / len > 0.38);
  const run = d > 1.5; // estirar más allá del borde = correr
  if (run !== running) setKey(SHIFT, (running = run));
}
function stickEnd() {
  stickId = null;
  $('stick').style.cssText = '';
  $('stick').firstElementChild.style.transform = '';
  for (const vk of [W, A, S, D]) setKey(vk, false);
  if (running) setKey(SHIFT, (running = false));
}
const zone = $('stickZone');
zone.addEventListener('pointerdown', (e) => {
  if (stickId !== null) return;
  stickId = e.pointerId;
  zone.setPointerCapture(e.pointerId);
  origin = { x: e.clientX, y: e.clientY };
  Object.assign($('stick').style, { left: `${e.clientX - 64}px`, top: `${e.clientY - 64}px`, bottom: 'auto' });
});
zone.addEventListener('pointermove', (e) => e.pointerId === stickId && stickMove(e));
for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) zone.addEventListener(t, (e) => e.pointerId === stickId && stickEnd());
for (const b of document.querySelectorAll('[data-vk]')) {
  const vk = +b.dataset.vk;
  const press = (down) => { b.classList.toggle('on', down); setKey(vk, down); };
  b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); press(true); });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => press(false));
}

let modeBefore = null;
function game(on) {
  if (on) {
    modeBefore = mode;
    mode = 'pad';
    board(false);
  } else {
    stickEnd();
    for (const vk of [...held]) setKey(vk, false);
    mode = modeBefore || mode;
  }
  openPanel(false);
  $('game').hidden = !on;
  document.body.classList.toggle('game', on);
  if (on) document.body.classList.add('buttons');
  else document.body.classList.toggle('buttons', $('showButtons').checked);
}
$('bGame').onclick = () => game(true);
$('gameExit').onclick = () => game(false);
