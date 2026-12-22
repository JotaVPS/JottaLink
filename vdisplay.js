// Monitor virtual usando el adaptador de Parsec (si está instalado).
// El driver borra el monitor solo si dejamos de avisarle, así que un cierre brusco no deja nada colgado.
const koffi = require('koffi');

const GUID = koffi.struct('VDD_GUID', { a: 'uint32', b: 'uint16', c: 'uint16', d: koffi.array('uint8', 8) });
const cfg = koffi.load('cfgmgr32.dll');
const k32 = koffi.load('kernel32.dll');
const listSize = cfg.func('uint32 __stdcall CM_Get_Device_Interface_List_SizeW(_Out_ uint32 *len, VDD_GUID *guid, void *id, uint32 flags)');
const list = cfg.func('uint32 __stdcall CM_Get_Device_Interface_ListW(VDD_GUID *guid, void *id, _Out_ uint8 *buf, uint32 len, uint32 flags)');
const CreateFileW = k32.func('intptr_t __stdcall CreateFileW(str16 name, uint32 access, uint32 share, void *sa, uint32 disposition, uint32 flags, void *tpl)');
const DeviceIoControl = k32.func('bool __stdcall DeviceIoControl(intptr_t h, uint32 code, uint8 *in, uint32 inLen, _Out_ uint8 *out, uint32 outLen, _Out_ uint32 *ret, void *ov)');
const CloseHandle = k32.func('bool __stdcall CloseHandle(intptr_t h)');

koffi.struct('VDD_POINT', { x: 'long', y: 'long' });
const MonitorFromPoint = koffi.load('user32.dll').func('intptr_t __stdcall MonitorFromPoint(VDD_POINT pt, uint32 flags)');
// Identificador del monitor que contiene ese punto (píxeles físicos).
const monitorAt = (x, y) => Number(MonitorFromPoint({ x: Math.round(x), y: Math.round(y) }, 2));

const INTERFACE = { a: 0x00b41627, b: 0x04c4, c: 0x429e, d: [0xa2, 0x6e, 0x02, 0x65, 0xcf, 0x50, 0xc8, 0xfa] };
const ADD = 0x0022e004, REMOVE = 0x0022a008, UPDATE = 0x0022a00c;

let handle = null;
let index = -1;
let timer = null;

function devicePath() {
  const len = [0];
  if (listSize(len, INTERFACE, null, 0) !== 0 || len[0] < 2) return null;
  const buf = Buffer.alloc(len[0] * 2);
  if (list(INTERFACE, null, buf, len[0], 0) !== 0) return null;
  return buf.toString('utf16le').split('\0')[0] || null;
}

function ioctl(code, data) {
  const input = Buffer.alloc(32);
  data?.copy(input);
  const out = Buffer.alloc(4);
  const ok = DeviceIoControl(handle, code, input, 32, out, 4, [0], null);
  return ok ? out.readInt32LE(0) : -1;
}

const available = () => !!devicePath();

function add() {
  if (handle !== null) return true;
  const path = devicePath();
  if (!path) return false;
  const h = CreateFileW(path, 0xc0000000, 3, null, 3, 0x80, null);
  if (Number(h) === -1) return false;
  handle = h;
  index = ioctl(ADD);
  if (index < 0) {
    CloseHandle(handle);
    handle = null;
    return false;
  }
  ioctl(UPDATE);
  timer = setInterval(() => ioctl(UPDATE), 50);
  return true;
}

function remove() {
  if (handle === null) return;
  clearInterval(timer);
  const data = Buffer.alloc(2);
  data.writeUInt16BE(index);
  ioctl(REMOVE, data);
  ioctl(UPDATE);
  CloseHandle(handle);
  handle = null;
}

module.exports = { available, add, remove, monitorAt };
