const $ = (id) => document.getElementById(id);
const stage = $('stage');
const video = $('video');
const audio = $('audio');
const kb = $('kb');

const store = {
  get: (k, d) => { try { return localStorage.getItem('jl.' + k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('jl.' + k, v); } catch {} },
};

const hashKey = new URLSearchParams(location.hash.slice(1)).get('k');
if (hashKey) store.set('key', hashKey);
const key = hashKey || store.get('key', '');
// Cuadros por segundo y calidad. "Auto": 1080p en casa, 720p desde afuera (Tailscale, datos móviles).
if (store.get('fps', '') === '144') store.set('fps', '180'); // la opción vieja
const videoSettings = () => {
  // Mouse en el aire: se mira el monitor, así que alcanza con un video liviano (ahorra batería y placa).
  if ($('air') && !$('air').hidden) return { fps: 30, quality: 'low', mbps: 8 };
  const quality = store.get('res', 'auto');
  return {
    fps: +store.get('fps', 120),
    quality: quality !== 'auto' ? quality : location.hostname.startsWith('100.') ? 'low' : 'hq',
    mbps: +store.get('mbps', 30),
  };
};// Abierto en la misma PC: nunca reproducir su propio audio.
if (['127.0.0.1', 'localhost'].includes(location.hostname)) Object.defineProperty($('audio'), 'muted', { get: () => true, set: () => {} }), ($('audio').volume = 0);

let ws, pc, vpc, channel, retry; // pc: audio y control · vpc: video por GPU
let mode = store.get('mode', 'pad');
let displays = [];
let display = 0;

let viewOnly = false;
// En "solo ver" no sale ninguna orden hacia la PC.
const send = (m) => {
  if (channel?.readyState !== 'open' || (viewOnly && !['hello', 'q', 'd', 's', 'cursor'].includes(m[0]))) return;
  channel.send(JSON.stringify(m));
  if (m[0] === 'm' || m[0] === 'a') predict(m);
};
// Sin mensaje = conectado: se esconde la pantalla de inicio.
const status = (t) => {
  $('status').textContent = t;
  document.body.classList.toggle('live', !t);
};

/* ---------- conexión ---------- */
// Se abrió sin llave: se pega el link acá (en la PC: Conectar → Copiar link).
function askKey() {
  status('En la PC tocá "Copiar link", mandátelo al celu y pegalo acá.');
  document.body.classList.add('nokey');
  $('linkForm').hidden = false;
  $('linkForm').onsubmit = (e) => {
    e.preventDefault();
    const k = /[#&]k=([0-9a-f]{32})/i.exec($('linkInput').value)?.[1];
    if (!k) return status('Ese link está incompleto: tiene que terminar con #k= y la llave.');
    store.set('key', k);
    location.hash = 'k=' + k;
    location.reload();
  };
}

function connect() {
  clearTimeout(retry);
  if (!key) return askKey();
  status('Conectando…');
  if (ws) {
    ws.onclose = ws.onmessage = null;
    ws.close();
  }
  const sock = (ws = new WebSocket(`ws://${location.host}`));
  sock.onopen = () => sock.send(JSON.stringify({ auth: key, video: videoSettings(), sound: store.get('sound', '1') === '1', cursor: store.get('pointer', '1') === '1' }));
  sock.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.offer) await answer(m.offer);
    else if (m.ice) pc?.addIceCandidate(m.ice).catch(() => {});
    else if (m.voffer) await answerVideo(m.voffer);
  };
  sock.onclose = (e) => {
    hangUp();
    if (e.code === 4001 || e.code === 4003) return status('Llave incorrecta. Escaneá de nuevo el QR.');
    if (e.code === 4000) return status('Se conectó otro dispositivo. Tocá para volver.');
    status('Reconectando…');
    retry = setTimeout(connect, 1500);
  };
}

async function answer(offer) {
  pc?.close();
  const peer = (pc = new RTCPeerConnection());
  peer.onicecandidate = (e) => e.candidate && ws.send(JSON.stringify({ ice: e.candidate.toJSON() }));
  peer.ontrack = play;
  peer.ondatachannel = useChannel;
  peer.onconnectionstatechange = () => {
    if (peer === pc && peer.connectionState === 'failed') ws.close();
  };
  await peer.setRemoteDescription({ type: 'offer', sdp: offer });
  await peer.setLocalDescription(await peer.createAnswer());
  ws.send(JSON.stringify({ answer: peer.localDescription.sdp }));
}

function play(e) {
  // Sin búfer: cada cuadro se muestra apenas llega.
  try { e.receiver.jitterBufferTarget = 0; } catch {}
  try { e.receiver.playoutDelayHint = 0; } catch {}
  const el = e.track.kind === 'video' ? video : audio;
  el.srcObject = e.streams[0] || new MediaStream([e.track]);
  el.play().catch(() => {});
}

async function answerVideo(offer) {
  vpc?.close();
  const peer = (vpc = new RTCPeerConnection());
  peer.onicecandidate = (e) => e.candidate && ws.send(JSON.stringify({ vice: e.candidate.toJSON() }));
  peer.ontrack = play;
  peer.ondatachannel = useChannel;
  peer.onconnectionstatechange = () => {
    if (peer === vpc && peer.connectionState === 'failed') ws.close();
  };
  await peer.setRemoteDescription({ type: 'offer', sdp: offer });
  await peer.setLocalDescription(await peer.createAnswer());
  ws.send(JSON.stringify({ vanswer: peer.localDescription.sdp }));
}

function hangUp() {
  pc?.close();
  vpc?.close();
  pc = vpc = channel = null;
}

function useChannel(e) {
  channel = e.channel;
  const ready = () => { status(''); send(['hello']); };
  if (channel.readyState === 'open') ready();
  else channel.onopen = ready;
  channel.onmessage = (ev) => onHost(JSON.parse(ev.data));
}

function onHost(m) {
  window.jlMessage?.(m);
  if (m.t === 'info') {
    extraOn = !!m.extra;
    ownCursor = !!m.ownCursor;
    requestAnimationFrame(drawPointer);
    $('bExtra').hidden = !m.canExtra;
    $('extraLabel').textContent = extraOn ? 'Quitar 2ª pantalla' : 'Segunda pantalla';
    displays = m.displays;
    fromPhone();
    display = m.current;
    $('monitorLabel').textContent = `Monitor ${display + 1}/${displays.length}`;
  } else if (m.t === 'c') {
    remote = m;
    syncPointer();
  } else if (m.t === 'msg') toast(m.text);
  else if (m.t === 'clip') {
    $('clipText').value = m.text;
    if (m.auto) toPhone(m.text);
  }
  else if (m.t === 'enc') window.__encoder = m.enc;
}

/* ---------- zoom y coordenadas ---------- */
const view = { z: 1, x: 0, y: 0 };

function applyView() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  view.z = Math.min(5, Math.max(1, view.z));
  view.x = Math.min(0, Math.max(w - w * view.z, view.x));
  view.y = Math.min(0, Math.max(h - h * view.z, view.y));
  video.style.transform = view.z === 1 ? '' : `translate(${view.x}px,${view.y}px) scale(${view.z})`;
  $('bZoom').textContent = `Zoom ${view.z.toFixed(1)}x`;
  drawPointer();
}

// Cursor propio: se mueve en el celu al instante, sin esperar la vuelta desde la PC.
var pointer = null;
var remote = null; // última posición que informó la PC
var ownCursor = false; // la PC no graba su cursor, lo dibujamos nosotros
var movedAt = 0;
var syncTimer;
function predict(m) {
  const size = displays[display];
  if (m[0] === 'a') pointer = [m[1], m[2]];
  else if (pointer && size) pointer = [pointer[0] + m[1] / size.w, pointer[1] + m[2] / size.h];
  else return;
  pointer = pointer.map((v) => Math.min(1, Math.max(0, v)));
  movedAt = performance.now();
  followCursor(...pointer);
  drawPointer();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncPointer, 250);
}
// Lo que dice la PC manda, salvo mientras estás moviendo (llega atrasado).
function syncPointer() {
  if (!remote || performance.now() - movedAt < 200) return;
  pointer = [remote.x, remote.y];
  followCursor(...pointer);
  drawPointer();
}
function drawPointer() {
  const el = $('ptr');
  const show = ownCursor && !remote?.h && pointer && pointer.every((v) => v >= 0 && v <= 1);
  el.style.display = show ? '' : 'none';
  if (!show) return;
  const r = contentRect();
  const x = view.x + (r.x + pointer[0] * r.w) * view.z + stage.offsetLeft;
  const y = view.y + (r.y + pointer[1] * r.h) * view.z + stage.offsetTop;
  // Apenas más grande que el de Windows a la escala en que se ve la pantalla, sin bajar de 13 px.
  const height = Math.min(20, Math.max(13, ((r.w * view.z) / (displays[display]?.w || 1920)) * 26));
  el.style.setProperty('--h', `${height}px`);
  el.style.transform = `translate3d(${x}px,${y}px,0)`;
}
var toastTimer;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 5000);
}

// Rectángulo que ocupa la imagen dentro del video (sin las franjas negras).
function contentRect() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  const k = Math.min(w / (video.videoWidth || 16), h / (video.videoHeight || 9));
  const cw = (video.videoWidth || 16) * k;
  const ch = (video.videoHeight || 9) * k;
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch };
}

function toRemote(px, py) {
  const r = contentRect();
  return [((px - view.x) / view.z - r.x) / r.w, ((py - view.y) / view.z - r.y) / r.h];
}

function followCursor(nx, ny) {
  if (view.z === 1 || mode !== 'pad' || nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
  const r = contentRect();
  const sx = view.x + (r.x + nx * r.w) * view.z;
  const sy = view.y + (r.y + ny * r.h) * view.z;
  const mx = stage.clientWidth * 0.25;
  const my = stage.clientHeight * 0.25;
  if (sx < mx) view.x += mx - sx;
  else if (sx > stage.clientWidth - mx) view.x -= sx - (stage.clientWidth - mx);
  if (sy < my) view.y += my - sy;
  else if (sy > stage.clientHeight - my) view.y -= sy - (stage.clientHeight - my);
  applyView();
}

// Aceleración propia: lento = preciso, rápido = cruza la pantalla.
function pointerMove(dx, dy, dt) {
  const v = Math.hypot(dx, dy) / Math.max(8, dt);
  const gain = (sensitivity * (1 + Math.min(2.2, v * 1.6))) / Math.sqrt(view.z);
  send(['m', dx * gain, dy * gain]);
}

/* ---------- gestos ---------- */
const fingers = new Map();
let g = null;
let lastTap = 0;
let leftHeld = false; // botón Izq apretado: arrastrar en la pantalla mueve sin soltar

const click = (b) => { send(['b', b, 1]); send(['b', b, 0]); releaseMods(); };
const hold = (on) => { g.holding = on; send(['b', 0, on ? 1 : 0]); };
const center = () => {
  const [a, b] = [...fingers.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
};

stage.addEventListener('pointerdown', (e) => {
  stage.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (audio.paused) audio.play().catch(() => {});
  if (!pc && ws?.readyState === WebSocket.CLOSED) connect();
  stopScroll();
  for (const commit of [...waiting]) commit(); // botón tocado + dedo en la pantalla = arrastrar
  if (fingers.size === 1) {
    const now = performance.now();
    g = { start: now, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, at: e.timeStamp, moved: false, count: 1, holding: false, two: null };
    if (leftHeld || document.body.classList.contains('game')) g.done = true;
    else if (mode === 'pad' && now - lastTap < 250) hold(true); // tocar y arrastrar
    else {
      g.timer = setTimeout(() => {
        if (g.moved || g.count > 1) return;
        navigator.vibrate?.(30);
        if (mode === 'pad') hold(true);
        else {
          send(['a', ...toRemote(g.x, g.y)]);
          click(2);
          g.done = true;
        }
      }, 450);
    }
  } else if (g) {
    clearTimeout(g.timer);
    g.count = Math.max(g.count, fingers.size);
    if (fingers.size === 2) {
      for (const p of fingers.values()) Object.assign(p, { x0: p.x, y0: p.y });
      g.two = { ...center(), kind: null, from: center() };
    }
  }
});

stage.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f || !g) return;
  const dx = e.clientX - f.x;
  const dy = e.clientY - f.y;
  f.x = e.clientX;
  f.y = e.clientY;
  if (g.count === 1) {
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 3) return;
    const first = !g.moved;
    g.moved = true;
    if (mode === 'pad' || leftHeld) {
      // Aceleración propia: lento = preciso, rápido = cruza la pantalla.
      pointerMove(e.clientX - g.sx, e.clientY - g.sy, e.timeStamp - g.at);
      Object.assign(g, { sx: e.clientX, sy: e.clientY, at: e.timeStamp });
    } else {
      if (first) {
        send(['a', ...toRemote(g.x, g.y)]);
        hold(true);
      }
      send(['a', ...toRemote(e.clientX, e.clientY)]);
    }
  } else if (fingers.size === 2 && g.two) {
    const c = center();
    const t = g.two;
    const pinch = Math.abs(c.d - t.from.d);
    const pan = Math.hypot(c.x - t.from.x, c.y - t.from.y);
    if (!t.kind) {
      // Se decide cuando ya se movieron los dos dedos (un evento llega por dedo y confunde),
      // o cuando uno solo se alejó bastante con el otro quieto.
      const both = [...fingers.values()].every((p) => Math.hypot(p.x - p.x0, p.y - p.y0) > 7);
      if ((both || pinch > 28) && Math.max(pinch, pan) > 10) {
        t.kind = pinch > pan * 1.1 ? 'zoom' : 'scroll';
        g.moved = true;
      }
    } else if (t.kind === 'scroll' && pinch > 55 && pinch > pan * 1.5) t.kind = 'zoom'; // empezó mal: se corrige
    if (t.kind === 'zoom' && t.d > 0) {
      const z = Math.min(5, Math.max(1, view.z * (c.d / t.d)));
      view.x = c.x - ((t.x - view.x) / view.z) * z;
      view.y = c.y - ((t.y - view.y) / view.z) * z;
      view.z = z;
      applyView();
    } else if (t.kind === 'scroll') scrollBy(-(c.x - t.x), c.y - t.y);
    Object.assign(t, { x: c.x, y: c.y, d: c.d });
  }
});

// Scroll fluido: un envío por cuadro y sigue con inercia al soltar, como en el celu.
const scroll = { x: 0, y: 0, vx: 0, vy: 0, at: 0, frame: 0, coast: false };
function scrollBy(dx, dy) {
  scroll.coast = false;
  scroll.x += dx;
  scroll.y += dy;
  scroll.at = performance.now();
  scroll.frame ||= requestAnimationFrame(scrollFrame);
}
function scrollFrame() {
  scroll.frame = 0;
  let { x, y } = scroll;
  if (scroll.coast) {
    x = scroll.vx *= 0.93;
    y = scroll.vy *= 0.93;
    if (Math.hypot(x, y) < 0.4) return;
    scroll.frame = requestAnimationFrame(scrollFrame);
  } else {
    scroll.vx = x * 0.6 + scroll.vx * 0.4;
    scroll.vy = y * 0.6 + scroll.vy * 0.4;
    scroll.x = scroll.y = 0;
  }
  if (x || y) send(['w', x * 6, y * 6]);
}
function fling() {
  if (performance.now() - scroll.at > 80 || Math.hypot(scroll.vx, scroll.vy) < 3) return;
  scroll.coast = true;
  scroll.frame ||= requestAnimationFrame(scrollFrame);
}
function stopScroll() {
  scroll.coast = false;
  scroll.vx = scroll.vy = 0;
}

function lift(e) {
  if (!fingers.delete(e.pointerId) || !g) return;
  if (g.two?.kind === 'scroll' && fingers.size === 1) fling();
  if (fingers.size) return;
  clearTimeout(g.timer);
  const quick = performance.now() - g.start < 250 && !g.moved;
  const cancelled = e.type === 'pointercancel';
  if (g.holding) {
    hold(false);
    if (quick) click(0); // doble toque = doble clic
    releaseMods();
  } else if (!cancelled && quick && !g.done) {
    if (g.count === 1) {
      if (mode === 'touch') send(['a', ...toRemote(g.x, g.y)]);
      click(0);
      lastTap = performance.now();
    } else if (g.count === 2) click(2);
    else if (g.count === 3) toggleKeyboard();
  }
  g = null;
}
stage.addEventListener('pointerup', lift);
stage.addEventListener('pointercancel', lift);
stage.addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- teclado ---------- */
const SENTINEL = '\u200b'.repeat(8);
let typed = SENTINEL;
const mods = new Map(); // vk -> botón

const tapKey = (vk) => { send(['k', vk, 1]); send(['k', vk, 0]); };
function releaseMods() {
  for (const [vk, b] of mods) {
    send(['k', vk, 0]);
    b.classList.remove('on');
  }
  mods.clear();
}

function resetKb() {
  typed = kb.value = SENTINEL;
  kb.setSelectionRange(typed.length, typed.length);
}
const toggleKeyboard = () => board($('board').hidden, 'keys');

kb.addEventListener('input', () => {
  const value = kb.value;
  let same = 0;
  while (same < value.length && value[same] === typed[same]) same++;
  for (let i = same; i < typed.length; i++) tapKey(8);
  const added = value.slice(same).replace(/\u200b/g, '');
  typed = value;
  if (mods.size && /^[a-z0-9]$/i.test(added)) tapKey(added.toUpperCase().charCodeAt(0));
  else if (added) send(['t', added]);
  if (mods.size) releaseMods();
  if (value.length < 2 || value.length > 300) resetKb();
});

const KEYS = [
  ['Ctrl', 0x11, true], ['Alt', 0x12, true], ['Shift', 0x10, true], ['Win', 0x5b, true],
  ['Esc', 0x1b], ['Tab', 0x09], ['Enter', 0x0d], ['⌫', 0x08], ['Supr', 0x2e],
  ['←', 0x25], ['↑', 0x26], ['↓', 0x28], ['→', 0x27], ['Inicio', 0x24], ['Fin', 0x23],
  ...Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, 0x70 + i]),
];
for (const [label, vk, sticky] of KEYS) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = () => pressKey(vk, sticky, b);
  $('keys').append(b);
}
function pressKey(vk, sticky, b) {
    if (!sticky) {
      tapKey(vk);
      releaseMods();
    } else if (mods.has(vk)) {
      send(['k', vk, 0]);
      mods.delete(vk);
      b.classList.remove('on');
    } else {
      send(['k', vk, 1]);
      mods.set(vk, b);
      b.classList.add('on');
    }
}

/* ---------- panel y barra ---------- */
const app = window.JotaNative; // solo dentro del APK
const bit = (k, d) => store.get(k, d) === '1';
function toggle(id, on, onChange) {
  $(id).checked = on;
  $(id).onchange = () => onChange($(id).checked);
  onChange(on);
}

const openPanel = (on) => { $('panel').hidden = $('scrim').hidden = !on; };
$('bMenu').onclick = () => openPanel($('panel').hidden);
$('scrim').onclick = () => openPanel(false);

// Teclado con pestañas: el del celu (con teclas especiales), atajos y teclado de PC.
let tab = 'keys';
function board(open, next = tab) {
  tab = next;
  document.body.classList.toggle('typing', open);
  $('board').hidden = !open;
  $('bKeyboard').classList.toggle('on', open);
  for (const b of $('tabs').querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const id of ['keys', 'shorts', 'pc']) $(id).hidden = id !== tab;
  if (open && tab === 'keys') {
    measure();
    openedAt = performance.now();
    resetKb();
    kb.focus();
  } else kb.blur();
}
$('bKeyboard').onclick = () => board($('board').hidden);
$('bClose').onclick = () => board(false);
for (const b of $('tabs').querySelectorAll('[data-tab]')) b.onclick = () => board(true, b.dataset.tab);
// Los botones no le roban el foco al teclado.
for (const el of [$('rail'), $('board'), $('floats')]) el.addEventListener('pointerdown', (e) => e.preventDefault());

// "Atrás" o tocar afuera esconden el teclado del celu sin avisar a la página. Se cierra el panel
// solo cuando la pantalla vuelve a su alto completo y se queda así: al abrirse el teclado el
// celu puede achicarla y agrandarla un poco, y eso no es cerrarlo.
const tallest = {}; // ancho -> alto sin teclado (uno por orientación)
let shrunk = false;
let closing;
let openedAt = 0;
function measure() {
  const w = Math.round(visualViewport.width);
  const h = visualViewport.height;
  tallest[w] = Math.max(tallest[w] || 0, h);
  return tallest[w] - h > 150;
}
measure();
visualViewport.addEventListener('resize', () => {
  clearTimeout(closing);
  if (measure()) return void (shrunk = true);
  // Se cierra al instante, junto con el teclado. Solo recién abierto se espera a que se acomode.
  if (shrunk) closing = setTimeout(() => {
    shrunk = false;
    if (!$('board').hidden && tab === 'keys') board(false);
  }, Math.max(0, openedAt + 700 - performance.now()));
});

/* ---------- mouse en el aire (solo en la app, con giroscopio) ---------- */
let movePressed = false;
let moveLocked = false; // un toque corto en Mover lo deja prendido
let frozenUntil = 0;    // al hacer clic el celu se sacude: se ignora un instante
let airSpeed = +store.get('airspeed', 1);
let airX = 0;
let airY = 0;
let smoothH = 0;
let smoothV = 0;
// La app avisa cuánto giró el celu (100 veces por segundo).
window.jlGyro = (h, v) => {
  if (!(movePressed || moveLocked) || performance.now() < frozenUntil) return void (smoothH = smoothV = 0);
  const turn = Math.hypot(h, v);
  // Lento se suaviza (puntería fina); rápido pasa casi directo (sin demora).
  const soft = Math.min(1, 0.3 + turn * 70);
  smoothH += (h - smoothH) * soft;
  smoothV += (v - smoothV) * soft;
  if (turn < 0.0004) return; // quieto: el pulso no mueve el cursor
  // Aceleración: despacio es preciso, con un golpe de muñeca cruza la pantalla.
  const gain = 1400 * airSpeed * (0.45 + Math.min(1.8, turn / 0.01));
  airX += smoothH * gain;
  airY += smoothV * gain;
  const x = Math.trunc(airX);
  const y = Math.trunc(airY);
  if (!x && !y) return;
  airX -= x;
  airY -= y;
  send(['m', x, y]);
};
function airClick(button, down) {
  if (down) {
    frozenUntil = performance.now() + 150;
    navigator.vibrate?.(12);
  }
  send(['b', button, down ? 1 : 0]);
}
// Botones de volumen del celu (los manda la app): subir = clic, bajar = derecho.
window.jlKey = (button, down) => {
  if ($('air').hidden) return;
  $(button ? 'airRight' : 'airLeft').classList.toggle('on', !!down);
  airClick(button, !!down);
};
function holdButton(id, change, drag) {
  const el = $(id);
  let last = null;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    last = e.clientY;
    el.classList.add('on');
    change?.(true);
  });
  if (drag) el.addEventListener('pointermove', (e) => {
    if (last === null) return;
    drag(e.clientY - last);
    last = e.clientY;
  });
  const end = () => {
    if (last === null) return;
    last = null;
    el.classList.remove('on');
    change?.(false);
  };
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, end);
}
holdButton('airLeft', (on) => airClick(0, on));
holdButton('airMid', (on) => airClick(1, on));
holdButton('airRight', (on) => airClick(2, on));
holdButton('airWheel', null, (dy) => send(['w', 0, dy * 6]));
// Mover: mantenido mueve mientras apretás; un toque lo deja trabado y otro lo suelta.
let moveAt = 0;
function showMove() {
  $('airMove').classList.toggle('locked', moveLocked);
  $('airMove').textContent = moveLocked ? 'Trabado · tocá para soltar' : 'Mover';
}
holdButton('airMove', (on) => {
  if (on) {
    moveAt = moveLocked ? 0 : performance.now();
    moveLocked = false;
    movePressed = true;
    airX = airY = 0;
  } else {
    movePressed = false;
    moveLocked = moveAt > 0 && performance.now() - moveAt < 220;
  }
  navigator.vibrate?.(8);
  showMove();
});
$('airSpeed').value = airSpeed;
$('airSpeed').oninput = (e) => { airSpeed = +e.target.value; store.set('airspeed', airSpeed); };
$('airCenter').onclick = () => send(['a', 0.5, 0.5]);
for (const b of $('airKeys').querySelectorAll('[data-air]')) b.onclick = () => tapCombo(b.dataset.air.split(',').map(Number));
function airMouse(on) {
  if (on) {
    board(false);
    openPanel(false);
  } else {
    movePressed = moveLocked = false;
    showMove();
  }
  $('air').hidden = !on;
  window.JotaNative.air(on);
  send(['q', videoSettings()]);
}
if (window.JotaNative?.hasGyro?.()) $('bAir').hidden = false;
$('bAir').onclick = () => airMouse(true);
$('airExit').onclick = () => airMouse(false);
$('airType').onclick = () => { airMouse(false); board(true, 'keys'); };

// Botón "atrás" del celu (lo llama la app): cierra lo que esté abierto, de a una cosa.
// false = no había nada, y Android hace lo de siempre.
window.jlBack = () => {
  const dialog = document.querySelector('dialog[open]');
  if (dialog) dialog.close();
  else if (!$('air').hidden) airMouse(false);
  else if (!$('panel').hidden) openPanel(false);
  else if (!$('board').hidden) board(false);
  else if (editing) edit(false);
  else return false;
  return true;
};

const tapCombo = (vks) => {
  for (const vk of vks) send(['k', vk, 1]);
  for (const vk of [...vks].reverse()) send(['k', vk, 0]);
};

/* Atajos: tarjetas con su combinación. "Editar" elige cuáles aparecen. */
// [nombre, combinación, códigos, visible de entrada]
const SHORTCUTS = [
  ['Bloq Mayús', 'Caps Lock', [20], 1], ['Copiar', 'Ctrl+C', [17, 67], 1], ['Pegar', 'Ctrl+V', [17, 86], 1],
  ['Cortar', 'Ctrl+X', [17, 88], 1], ['Sel. todo', 'Ctrl+A', [17, 65], 1], ['Deshacer', 'Ctrl+Z', [17, 90], 1],
  ['Guardar', 'Ctrl+S', [17, 83], 1], ['Inicio', 'Win', [91], 1], ['Escritorio', 'Win+D', [91, 68], 1],
  ['Cambiar', 'Win+Tab', [91, 9], 1], ['Bloquear', 'Win+L', 'lock', 1],
  ['Alt+Tab', 'Alt+Tab', [18, 9]], ['Cerrar', 'Alt+F4', [18, 115]], ['Cerrar pestaña', 'Ctrl+W', [17, 87]],
  ['Pestaña nueva', 'Ctrl+T', [17, 84]], ['Buscar', 'Ctrl+F', [17, 70]], ['Rehacer', 'Ctrl+Y', [17, 89]],
  ['Explorador', 'Win+E', [91, 69]], ['Recorte', 'Win+Shift+S', [91, 16, 83]], ['Tareas', 'Ctrl+Shift+Esc', [17, 16, 27]],
  ['Play / pausa', 'Multimedia', [179]], ['Silenciar', 'Multimedia', [173]],
];
let shown = new Set(JSON.parse(store.get('shorts', 'null')) || SHORTCUTS.filter((s) => s[3]).map((s) => s[0]));
let editingShorts = false;
function drawShorts() {
  const edit = document.createElement('button');
  edit.className = 'edit';
  edit.innerHTML = editingShorts
    ? '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-11"/></svg><b>Listo</b>'
    : '<svg viewBox="0 0 24 24"><path d="M4 20l1-4L16 5l3 3L8 19z"/></svg><b>Editar</b>';
  edit.onclick = () => { editingShorts = !editingShorts; drawShorts(); };
  const cards = SHORTCUTS.filter((s) => editingShorts || shown.has(s[0])).map(([name, label, keys]) => {
    const b = document.createElement('button');
    const title = document.createElement('b');
    const sub = document.createElement('small');
    title.textContent = name;
    sub.textContent = label;
    b.append(title, sub);
    if (editingShorts) b.className = shown.has(name) ? 'picked' : 'off';
    b.onclick = () => {
      if (editingShorts) {
        if (!shown.delete(name)) shown.add(name);
        store.set('shorts', JSON.stringify([...shown]));
        return drawShorts();
      }
      // Windows no deja simular Win+L: se bloquea directo, con confirmación.
      if (keys === 'lock') return askSys('lock', 'Bloquear la PC', () => send(['sys', 'lock']));
      tapCombo(keys);
      releaseMods();
    };
    return b;
  });
  $('shorts').replaceChildren(edit, ...cards);
}
drawShorts();

/* Teclado de PC en dos páginas que se deslizan. [texto, código, ancho, es modificador] */
const letters = (text) => [...text].map((c) => [c, c.charCodeAt(0)]);
const PAGES = [
  [
    letters('1234567890'),
    letters('QWERTYUIOP'),
    [...letters('ASDFGHJKL'), ['⌫', 8]],
    [...letters('ZXCVBNM'), ['Espacio', 32, 2], ['Enter', 13, 2]],
  ],
  [
    [['Esc', 27], ...Array.from({ length: 6 }, (_, i) => [`F${i + 1}`, 112 + i])],
    [['Supr', 46], ...Array.from({ length: 6 }, (_, i) => [`F${i + 7}`, 118 + i])],
    [['Tab', 9], ['Mayús', 20], ['Ñ', 192], [',', 188], ['.', 190], ['-', 189], ['ImprPant', 44]],
    [['Inicio', 36], ['Fin', 35], ['RePág', 33], ['←', 37], ['↑', 38], ['↓', 40], ['→', 39], ['AvPág', 34]],
  ],
];
let comboMode = false;
const combo = new Map(); // vk -> [botón, texto], en orden de toque
function comboLabel() {
  $('comboText').textContent = combo.size ? `Enviar ${[...combo.values()].map((c) => c[1]).join('+')}` : 'Modo combinación';
}
function key_(label, vk, width = 1, sticky) {
  const b = document.createElement('button');
  b.textContent = label;
  b.style.flexGrow = width;
  b.onclick = () => {
    if (!comboMode) return pressKey(vk, sticky, b);
    if (combo.delete(vk)) b.classList.remove('on');
    else {
      combo.set(vk, [b, label]);
      b.classList.add('on');
    }
    comboLabel();
  };
  return b;
}
const row = (...children) => {
  const div = document.createElement('div');
  div.className = 'kr';
  div.append(...children);
  return div;
};
const comboBox = document.createElement('label');
comboBox.className = 'combo';
comboBox.innerHTML = '<input type="checkbox" id="comboOn"><span id="comboText">Modo combinación</span>';
const pager = document.createElement('div');
pager.id = 'pager';
for (const rows of PAGES) {
  const pageEl = document.createElement('div');
  pageEl.append(...rows.map((keys) => row(...keys.map((k) => key_(...k)))));
  pager.append(pageEl);
}
const dots = document.createElement('div');
dots.id = 'dots';
dots.innerHTML = '<i class="on"></i><i></i>';
pager.addEventListener('scroll', () => {
  const current = Math.round(pager.scrollLeft / pager.clientWidth);
  [...dots.children].forEach((d, i) => d.classList.toggle('on', i === current));
}, { passive: true });
$('pc').append(row(comboBox, key_('Ctrl', 17, 1, true), key_('Shift', 16, 1, true), key_('Alt', 18, 1, true), key_('Win', 91, 1, true)), pager, dots);
// Se marcan las teclas y al destildar (o tocar el texto) se mandan todas juntas.
$('comboOn').onchange = () => {
  comboMode = $('comboOn').checked;
  if (comboMode) return releaseMods();
  if (combo.size) tapCombo([...combo.keys()]);
  for (const [b] of combo.values()) b.classList.remove('on');
  combo.clear();
  comboLabel();
};
const SYS = {
  lock: 'La PC queda bloqueada y hay que escribir la clave para volver a usarla.',
  sleep: 'La PC se suspende y se corta la conexión. Hay que prenderla a mano.',
  restart: 'La PC se reinicia en 5 segundos y se pierde lo que no esté guardado.',
  shutdown: 'La PC se apaga en 5 segundos y se pierde lo que no esté guardado.',
};
let pendingSys = null;
function askSys(action, label, run) {
  pendingSys = run;
  $('sysTitle').textContent = `¿${label}?`;
  $('sysText').textContent = SYS[action];
  $('sysOk').textContent = label.split(' ')[0];
  $('sysDialog').showModal();
}
for (const b of document.querySelectorAll('[data-sys]')) {
  b.onclick = () => askSys(b.dataset.sys, b.textContent, () => { send(['sys', b.dataset.sys]); openPanel(false); });
}
$('sysCancel').onclick = () => $('sysDialog').close();
$('sysDialog').onclose = () => (pendingSys = null);
$('sysOk').onclick = () => {
  const run = pendingSys;
  $('sysDialog').close();
  run?.();
};
toggle('hideBar', bit('nobar', '0'), (on) => {
  store.set('nobar', on ? '1' : '0');
  document.body.classList.toggle('nobar', on);
  applyView();
});
$('peek').onclick = () => $('hideBar').click();
for (const b of document.querySelectorAll('[data-combo]')) {
  b.addEventListener('click', () => {
    const keys = b.dataset.combo.split(',').map(Number);
    for (const vk of keys) send(['k', vk, 1]);
    for (const vk of keys.reverse()) send(['k', vk, 0]);
    releaseMods();
  });
}

function segmented(id, value, onChange) {
  const show = (v) => { for (const b of $(id).children) b.classList.toggle('on', b.dataset.v === v); };
  show(value);
  $(id).onclick = (e) => {
    const v = e.target.closest('button')?.dataset.v;
    if (!v) return;
    show(v);
    onChange(v);
  };
}
segmented('mode', mode, (m) => { mode = m; store.set('mode', m); });
// [valor, texto, alto mínimo del monitor para mostrarla]
const FPS_OPTIONS = [30, 60, 90, 120, 180].map((n) => [String(n), `${n} FPS`]);
const RES_OPTIONS = [
  ['auto', 'Auto'], ['low', '720p ahorro'], ['perf', '1080p rendimiento'], ['hq', '1080p alta calidad'],
  ['2k', '2K', 1440], ['4k', 'Ultra 4K', 2160], ['max', 'Nativa máxima'], ['custom', 'Personalizada'],
];
function showVideo() {
  const res = store.get('res', 'auto');
  $('fpsLabel').textContent = `${store.get('fps', 120)} FPS`;
  $('resLabel').textContent = RES_OPTIONS.find((o) => o[0] === res)?.[1] || 'Auto';
  $('mbpsRow').hidden = res !== 'custom';
  $('mbps').value = store.get('mbps', 30);
  $('mbpsLabel').textContent = `${$('mbps').value} Mbps`;
}
function pick(title, key, options, value) {
  const height = displays[display]?.h || 1080;
  $('pickTitle').textContent = title;
  $('pickList').replaceChildren(...options.filter((o) => !o[2] || height >= o[2]).map(([v, label]) => {
    const b = document.createElement('button');
    b.className = v === value ? 'row on' : 'row';
    b.textContent = label;
    b.onclick = () => {
      store.set(key, v);
      $('pick').close();
      showVideo();
      send(['q', videoSettings()]);
    };
    return b;
  }));
  $('pick').showModal();
}
$('bFps').onclick = () => pick('Cuadros por segundo', 'fps', FPS_OPTIONS, String(store.get('fps', 120)));
$('bRes').onclick = () => pick('Calidad de imagen', 'res', RES_OPTIONS, store.get('res', 'auto'));
$('pick').onclick = (e) => e.target === $('pick') && $('pick').close(); // tocar afuera cierra
$('mbps').oninput = () => { $('mbpsLabel').textContent = `${$('mbps').value} Mbps`; };
$('mbps').onchange = () => { store.set('mbps', $('mbps').value); send(['q', videoSettings()]); };
showVideo();


let sensitivity = +store.get('speed', 1.6);
$('speed').value = sensitivity;
$('speed').oninput = (e) => {
  sensitivity = +e.target.value;
  store.set('speed', sensitivity);
};

var extraOn = false;
$('bExtra').onclick = () => {
  send(['ext', extraOn ? 0 : 1]);
  openPanel(false);
};
$('bMonitor').onclick = () => {
  if (displays.length < 2) return;
  view.z = 1;
  applyView();
  send(['d', (display + 1) % displays.length]);
};
$('bRotate').onclick = async () => {
  if (app) return app.rotate();
  if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.().catch(() => {});
  screen.orientation?.lock?.(innerWidth > innerHeight ? 'portrait' : 'landscape').catch(() => {});
};
$('bFull').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
};
let sound = store.get('sound', '1') === '1';
$('bSound').classList.toggle('on', sound);
$('bSound').onclick = () => {
  sound = !sound;
  store.set('sound', sound ? '1' : '0');
  $('bSound').classList.toggle('on', sound);
  send(['audio', sound]);
  if (!sound && vpc) {
    pc?.close();
    pc = null;
  }
};
$('bView').onclick = () => {
  viewOnly = !viewOnly;
  $('bView').classList.toggle('on', viewOnly);
};
$('bZoom').onclick = () => { view.z = 1; applyView(); };
$('bClip').onclick = () => { openPanel(false); $('clip').showModal(); send(['clipget']); };
$('clipGet').onclick = () => send(['clipget']);
$('clipSet').onclick = () => send(['clipset', $('clipText').value]);
$('clipPaste').onclick = () => { send(['t', $('clipText').value]); $('clip').close(); };
$('clipClose').onclick = () => $('clip').close();

// En el navegador: ofrecer el APK y abrir esta misma PC en la app.
const APK = 11; // versionCode del APK que sirve la PC (AndroidManifest.xml)
if (app && app.version?.() < APK) {
  $('bUpdate').hidden = false;
  $('bUpdate').onclick = () => app.update();
  setTimeout(() => toast('Hay una actualización: Mi PC → Actualizar la app.'), 3000);
}
if (app) for (const id of ['bApk', 'bOpenApp', 'bFull']) $(id).hidden = true;
else $('bOpenApp').href = `jotalink://${location.host}/#k=${key}`;

/* ---------- portapapeles sincronizado (solo en la app) ---------- */
const syncing = () => store.get('clipsync', '1') === '1' && app?.paste;
let lastClip = null; // lo último que vimos en el celu; null = todavía no miramos
function toPhone(text) {
  if (!syncing()) return;
  lastClip = text;
  app.copy(text);
}
function fromPhone() {
  if (!syncing()) return;
  // Android tarda un instante en dar el foco al volver a la app.
  setTimeout(() => {
    const text = app.paste();
    const first = lastClip === null; // al entrar no se pisa lo que tenga la PC
    if (!text || text === lastClip) return;
    lastClip = text;
    if (!first) send(['clipset', text.slice(0, 20000)]);
  }, 300);
}
$('clipSync').checked = store.get('clipsync', '1') === '1';
$('clipSync').onchange = () => store.set('clipsync', $('clipSync').checked ? '1' : '0');

/* ---------- botones flotantes ---------- */
let editing = false;
const FLOATS = {
  //       horizontal     vertical  (fracción de la pantalla)
  mLeft: [[0.62, 0.82], [0.22, 0.8]],
  mRight: [[0.76, 0.82], [0.78, 0.8]],
  mMiddle: [[0.7, 0.56], [0.5, 0.82]],
  mScroll: [[0.85, 0.55], [0.9, 0.6]],
};
const orientation = () => (innerWidth > innerHeight ? 0 : 1);
const saved = () => { try { return JSON.parse(store.get('pos', '{}')); } catch { return {}; } };

function place() {
  const pos = saved();
  for (const [id, def] of Object.entries(FLOATS)) {
    const [x, y] = pos[id + orientation()] || def[orientation()];
    $(id).style.left = `${x * 100}%`;
    $(id).style.top = `${y * 100}%`;
  }
}

// down / move / up de un botón flotante. Manteniéndolo quieto (o con "Mover botones") se reubica.
// keep = mantenerlo es un gesto para la PC (ruedita): ese solo se reubica con "Mover botones".
function floating(id, down, move, up, cancel, keep) {
  const el = $(id);
  let last = null;
  let from = null;
  let moving = false; // reubicando este botón
  let longPress;
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    last = from = e;
    moving = editing;
    if (moving) return;
    down(e);
    if (keep || document.body.classList.contains('game')) return; // jugando, mantener es mantener
    longPress = setTimeout(() => {
      moving = true;
      cancel();
      el.classList.add('moving');
      navigator.vibrate?.(35);
    }, 550);
  });
  el.addEventListener('pointermove', (e) => {
    if (!last) return;
    if (moving) {
      el.style.left = `${Math.min(96, Math.max(4, (e.clientX / innerWidth) * 100))}%`;
      el.style.top = `${Math.min(92, Math.max(8, (e.clientY / innerHeight) * 100))}%`;
    } else {
      if (Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 8) clearTimeout(longPress);
      move(e, e.clientX - last.clientX, e.clientY - last.clientY, e.timeStamp - last.timeStamp);
    }
    last = e;
  });
  const end = () => {
    if (!last) return;
    last = null;
    clearTimeout(longPress);
    if (!moving) return up();
    el.classList.remove('moving');
    const pos = saved();
    pos[id + orientation()] = [parseFloat(el.style.left) / 100, parseFloat(el.style.top) / 100];
    store.set('pos', JSON.stringify(pos));
  };
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, end);
}

// Tocar = clic. Arrastrar el mismo dedo (o apoyar otro en la pantalla) = botón apretado para mover
// sin soltar. Quieto = no se aprieta nada, así se puede acomodar sin hacer clic en la PC.
const waiting = new Set(); // botones tocados que todavía no apretaron en la PC
for (const [id, b] of [['mLeft', 0], ['mRight', 2], ['mMiddle', 1]]) {
  let start = null;
  let pressed = false;
  const press = (on) => {
    pressed = on;
    if (b === 0) leftHeld = on;
    send(['b', b, on ? 1 : 0]);
  };
  const commit = () => { if (waiting.delete(commit)) press(true); };
  floating(
    id,
    (e) => {
      start = e;
      $(id).classList.add('on');
      waiting.add(commit);
      // la ruedita baja al toque: mantenerla abre el menú de energía del escritorio
      if (b === 1 || document.body.classList.contains('game')) commit();
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(10);
    },
    (e, dx, dy, dt) => {
      if (!pressed && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 8) commit();
      if (pressed) pointerMove(dx, dy, dt);
    },
    () => {
      commit();
      if (pressed) press(false);
      $(id).classList.remove('on');
      releaseMods();
    },
    () => { waiting.delete(commit); $(id).classList.remove('on'); },
    b === 1,
  );
}
// Ruedita tipo palanca: cuanto más lejos del centro, más rápido scrollea.
let pull = 0;
let startY = 0;
let timer = null;
floating(
  'mScroll',
  (e) => {
    startY = e.clientY;
    pull = 0;
    timer = setInterval(() => Math.abs(pull) > 4 && send(['w', 0, Math.sign(pull) * Math.pow(Math.abs(pull), 1.5) * 0.45]), 30);
  },
  (e) => {
    pull = Math.max(-33, Math.min(33, startY - e.clientY));
    $('knob').style.transform = `translateY(${-pull}px)`;
  },
  stopWheel,
  stopWheel,
);
function stopWheel() {
  clearInterval(timer);
  pull = 0;
  $('knob').style.transform = '';
}

const resize = (v) => document.body.style.setProperty('--size', v);
$('size').value = store.get('size', '1');
resize($('size').value);
$('size').oninput = (e) => { store.set('size', e.target.value); resize(e.target.value); };
const fade = (v) => document.body.style.setProperty('--alpha', v);
$('alpha').value = store.get('alpha', '0.8');
fade($('alpha').value);
$('alpha').oninput = (e) => { store.set('alpha', e.target.value); fade(e.target.value); };
toggle('showPointer', bit('pointer', '1'), (on) => {
  store.set('pointer', on ? '1' : '0');
  send(['cursor', on ? 1 : 0]);
});
toggle('showButtons', bit('buttons', '1'), (on) => {
  store.set('buttons', on ? '1' : '0');
  document.body.classList.toggle('buttons', on);
});
const edit = (on) => {
  editing = on;
  $('editButtons').checked = on;
  $('hint').hidden = !on;
  document.body.classList.toggle('editing', on);
  if (on) {
    $('showButtons').checked = true;
    document.body.classList.add('buttons');
    openPanel(false);
  }
};
$('editButtons').onchange = () => edit($('editButtons').checked);
$('hintOk').onclick = () => edit(false);
place();

addEventListener('resize', () => { place(); applyView(); });
function disconnect() {
  clearTimeout(retry);
  if (ws) ws.onclose = null;
  ws?.close();
  hangUp();
}
document.addEventListener('visibilitychange', () => {
  // En segundo plano se corta todo: la PC deja de capturar y el celu no gasta batería.
  if (document.hidden && !window.__keep && !window.jlPicking) disconnect();
  else if (!pc && !vpc && $('home').hidden) connect();
  else if (!document.hidden) fromPhone(); // copiaste algo en otra app del celu
});

/* ---------- estadísticas ---------- */
let prev = null;
let peerSeen = null;
$('showStats').onchange = () => { $('stats').hidden = !$('showStats').checked; };
// 1 = mala (puntito rojo), 2 = regular (amarillo), 3 = normal (blanco).
function setSignal(level) {
  $('signal').hidden = false;
  $('signal').dataset.level = level;
}
setInterval(async () => {
  if (!pc && !vpc) return void ($('signal').hidden = true);
  const peer = vpc || pc;
  if (peer.connectionState === 'disconnected' || channel?.readyState !== 'open') setSignal(1);
  $('signal').style.visibility = $('home').hidden ? '' : 'hidden';
  $('stats').hidden = !$('showStats').checked;
  let v, rtt = 0;
  for (const s of (await (vpc || pc).getStats()).values()) {
    if (s.type === 'inbound-rtp' && s.kind === 'video') v = s;
    if (s.type === 'candidate-pair' && s.nominated) rtt = s.currentRoundTripTime * 1000;
  }
  if (!v) return;
  if (prev && v.framesDecoded >= prev.framesDecoded && v.bytesReceived >= prev.bytesReceived && v.ssrc === prev.ssrc && v.timestamp > prev.timestamp && peerSeen === (vpc || pc)) {
    const dt = (v.timestamp - prev.timestamp) / 1000;
    const frames = v.framesDecoded - prev.framesDecoded;
    const emitted = v.jitterBufferEmittedCount - prev.jitterBufferEmittedCount;
    $('ping').textContent = `${Math.round(rtt)} ms`;
    // Señal: se mira la demora de red y cuántos paquetes se pierden (la pantalla quieta no cuenta).
    const lost = Math.max(0, v.packetsLost - prev.packetsLost);
    const got = v.packetsReceived - prev.packetsReceived;
    const loss = lost / Math.max(1, lost + got);
    setSignal(rtt > 120 || loss > 0.05 ? 1 : rtt > 45 || loss > 0.01 ? 2 : 3);
    window.__stats = {
      fps: Math.round(frames / dt),
      mbps: +(((v.bytesReceived - prev.bytesReceived) * 8) / dt / 1e6).toFixed(1),
      size: `${v.frameWidth}x${v.frameHeight}`,
      rtt: Math.round(rtt),
      buffer: emitted ? Math.round(((v.jitterBufferDelay - prev.jitterBufferDelay) / emitted) * 1000) : 0,
      decode: frames ? +(((v.totalDecodeTime - prev.totalDecodeTime) / frames) * 1000).toFixed(1) : 0,
      dropped: v.framesDropped,
    };
    const x = window.__stats;
    send(['s', x]);
    $('stats').textContent = `${x.size} · ${x.fps} fps · ${x.mbps} Mbps\nred ${x.rtt} ms · búfer ${x.buffer} ms · decode ${x.decode} ms`;
  }
  prev = v;
  peerSeen = vpc || pc;
}, 1000);

video.addEventListener('playing', () => video.classList.add('on'));
video.addEventListener('emptied', () => video.classList.remove('on'));
