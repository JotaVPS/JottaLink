// Inyección de mouse y teclado con SendInput (Win32) vía koffi.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');

const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const INPUT_UNION = koffi.union('INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT });
const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_UNION });
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
koffi.struct('CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'uintptr_t', pos: POINT });

const SendInput = user32.func('uint32 __stdcall SendInput(uint32 n, INPUT *inputs, int size)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int i)');
const MapVirtualKeyW = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 code, uint32 type)');
const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)');
const GetCursorInfo = user32.func('bool __stdcall GetCursorInfo(_Inout_ CURSORINFO *p)');
const LockWorkStation = user32.func('bool __stdcall LockWorkStation()');
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vk)');

const SIZE = koffi.sizeof(INPUT);
const send = (u, type) => SendInput(1, [{ type, u }], SIZE);
const mouse = (dwFlags, dx = 0, dy = 0, mouseData = 0) =>
  send({ mi: { dx, dy, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } }, 0);
const keyboard = (wVk, wScan, dwFlags) =>
  send({ ki: { wVk, wScan, dwFlags, time: 0, dwExtraInfo: 0 } }, 1);

const BUTTONS = [[0x0002, 0x0004], [0x0020, 0x0040], [0x0008, 0x0010]]; // izq, medio, der
const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2c, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0x6f, 0xa3, 0xa5]);

const heldKeys = new Set();
const heldButtons = new Set();
let restX = 0;
let restY = 0;

// ¿El cursor está a la vista? Oculto = un juego que lee el mouse en relativo.
function cursorShown() {
  const info = { cbSize: 24, flags: 0, hCursor: 0, pos: { x: 0, y: 0 } };
  return GetCursorInfo(info) && info.flags & 1 ? info.pos : null;
}

// Devuelve false si Windows ignoró el movimiento (ventana de administrador en primer plano).
let stuck = 0;
function move(dx, dy, bounds) {
  restX += dx;
  restY += dy;
  const ix = Math.trunc(restX);
  const iy = Math.trunc(restY);
  if (!ix && !iy) return true;
  restX -= ix;
  restY -= iy;
  const pos = cursorShown();
  if (!pos) {
    mouse(0x0001, ix, iy);
    return true;
  }
  // En el escritorio se manda la posición exacta como entrada real: sin la aceleración de Windows,
  // y la barra de tareas y los menús reaccionan igual que con el mouse físico.
  let x = pos.x + ix;
  let y = pos.y + iy;
  if (bounds) {
    x = Math.min(bounds.x + bounds.width - 1, Math.max(bounds.x, x));
    y = Math.min(bounds.y + bounds.height - 1, Math.max(bounds.y, y));
  }
  if (x === pos.x && y === pos.y) return true;
  moveTo(x, y);
  const after = cursor();
  stuck = after && after.x === pos.x && after.y === pos.y ? stuck + 1 : 0;
  return stuck < 5;
}

// x, y en píxeles físicos del escritorio virtual (soporta varios monitores).
function moveTo(x, y) {
  const left = GetSystemMetrics(76);
  const top = GetSystemMetrics(77);
  const w = GetSystemMetrics(78);
  const h = GetSystemMetrics(79);
  mouse(0x0001 | 0x8000 | 0x4000, Math.ceil(((x - left) * 65536) / w), Math.ceil(((y - top) * 65536) / h));
}

function button(b, down) {
  if (!BUTTONS[b]) return;
  if (down) heldButtons.add(b);
  else heldButtons.delete(b);
  mouse(BUTTONS[b][down ? 0 : 1]);
}

function wheel(dx, dy) {
  if (dy) mouse(0x0800, 0, 0, Math.round(dy));
  if (dx) mouse(0x1000, 0, 0, Math.round(dx));
}

function key(vk, down) {
  if (vk < 1 || vk > 254) return;
  if (down) heldKeys.add(vk);
  else heldKeys.delete(vk);
  let flags = (down ? 0 : 0x0002) | (EXTENDED.has(vk) ? 0x0001 : 0);
  const scan = MapVirtualKeyW(vk, 0);
  // Muchos juegos solo leen el código físico de la tecla.
  if (scan && !cursorShown() && !(vk >= 0x5b && vk <= 0x5d) && vk < 0xa6) flags |= 0x0008;
  keyboard(vk, scan, flags);
}

function text(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 10) {
      key(0x0d, true);
      key(0x0d, false);
      continue;
    }
    keyboard(0, code, 0x0004);
    keyboard(0, code, 0x0004 | 0x0002);
  }
}

// Se llama al desconectar: ninguna tecla o botón puede quedar trabado.
function releaseAll() {
  for (const vk of [...heldKeys]) key(vk, false);
  for (const b of [...heldButtons]) button(b, false);
}

function cursor() {
  const p = {};
  return GetCursorPos(p) ? p : null;
}

const isDown = (vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0;

const SetSuspendState = koffi.load('powrprof.dll').func('uint8 __stdcall SetSuspendState(uint8 hibernate, uint8 force, uint8 noWake)');

module.exports = { lock: () => LockWorkStation(), sleep: () => SetSuspendState(0, 0, 0), move, moveTo, button, wheel, key, text, releaseAll, cursor, isDown, visible: () => !!cursorShown() };
