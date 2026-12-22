// Lo que antes daba Electron, directo de Windows: monitores, portapapeles, escritorio activo y procesos.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const k32 = koffi.load('kernel32.dll');

const f = (lib, sig) => lib.func(sig);
f(user32, 'bool __stdcall SetProcessDpiAwarenessContext(intptr_t v)')(-4); // píxeles reales en todos los monitores

/* ---------- escritorio activo (Default, o Winlogon: bloqueo, inicio de sesión y UAC) ---------- */
const OpenInputDesktop = f(user32, 'intptr_t __stdcall OpenInputDesktop(uint32 flags, bool inherit, uint32 access)');
const SetThreadDesktop = f(user32, 'bool __stdcall SetThreadDesktop(intptr_t h)');
const CloseDesktop = f(user32, 'bool __stdcall CloseDesktop(intptr_t h)');
const GetName = f(user32, 'bool __stdcall GetUserObjectInformationW(intptr_t h, int index, _Out_ uint8 *buf, uint32 len, _Out_ uint32 *needed)');
let name = 'Default';
let handle = 0;
// Engancha este hilo al escritorio que está recibiendo mouse y teclado. Devuelve su nombre.
function follow() {
  const h = OpenInputDesktop(0, false, 0x10000000);
  if (!h) return name; // sin permisos (modo prueba): se queda donde está
  const buf = Buffer.alloc(256);
  GetName(h, 2, buf, 256, [0]);
  const now = buf.toString('utf16le').split('\0')[0] || name;
  if (now === name || !SetThreadDesktop(h)) CloseDesktop(h);
  else {
    if (handle) CloseDesktop(handle);
    handle = h;
    name = now;
  }
  return name;
}

/* ---------- monitores ---------- */
koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
koffi.struct('MONITORINFOEXW', { cbSize: 'uint32', rcMonitor: 'RECT', rcWork: 'RECT', dwFlags: 'uint32', szDevice: koffi.array('char16', 32) });
const MonitorProc = koffi.proto('bool __stdcall MonitorProc(intptr_t h, intptr_t dc, void *rect, intptr_t data)');
const EnumDisplayMonitors = user32.func('bool __stdcall EnumDisplayMonitors(intptr_t dc, void *clip, MonitorProc *cb, intptr_t data)');
const GetMonitorInfoW = f(user32, 'bool __stdcall GetMonitorInfoW(intptr_t h, _Inout_ MONITORINFOEXW *info)');
const EnumDisplaySettingsW = f(user32, 'bool __stdcall EnumDisplaySettingsW(str16 device, uint32 mode, _Inout_ uint8 *devmode)');

// El principal primero y el resto de izquierda a derecha (el mismo orden que usa la captura).
function displays() {
  const list = [];
  EnumDisplayMonitors(0, null, (h) => {
    const info = { cbSize: 104 };
    if (GetMonitorInfoW(h, info)) {
      const r = info.rcMonitor;
      const mode = Buffer.alloc(220);
      mode.writeUInt16LE(220, 68); // dmSize
      const hz = EnumDisplaySettingsW(info.szDevice, 0xffffffff, mode) ? mode.readUInt32LE(184) : 60;
      list.push({ id: info.szDevice, hmonitor: Number(h), primary: !!(info.dwFlags & 1), hz, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top });
    }
    return true;
  }, 0);
  return list.sort((a, b) => b.primary - a.primary || a.x - b.x || a.y - b.y);
}

/* ---------- portapapeles ---------- */
const OpenClipboard = f(user32, 'bool __stdcall OpenClipboard(intptr_t owner)');
const CloseClipboard = f(user32, 'bool __stdcall CloseClipboard()');
const EmptyClipboard = f(user32, 'bool __stdcall EmptyClipboard()');
const GetClipboardData = f(user32, 'intptr_t __stdcall GetClipboardData(uint32 format)');
const SetClipboardData = f(user32, 'intptr_t __stdcall SetClipboardData(uint32 format, intptr_t mem)');
const GlobalAlloc = f(k32, 'intptr_t __stdcall GlobalAlloc(uint32 flags, size_t bytes)');
const GlobalLock = f(k32, 'void * __stdcall GlobalLock(intptr_t mem)');
const GlobalUnlock = f(k32, 'bool __stdcall GlobalUnlock(intptr_t mem)');
const GlobalSize = f(k32, 'size_t __stdcall GlobalSize(intptr_t mem)');

function readClipboard() {
  if (!OpenClipboard(0)) return '';
  try {
    const mem = GetClipboardData(13); // CF_UNICODETEXT
    if (!mem) return '';
    const chars = Math.min(20000, Number(GlobalSize(mem)) / 2);
    const text = koffi.decode(GlobalLock(mem), koffi.array('char16', chars, 'String'));
    GlobalUnlock(mem);
    return String(text).split('\0')[0];
  } finally {
    CloseClipboard();
  }
}
function writeClipboard(text) {
  if (!OpenClipboard(0)) return;
  try {
    const data = Buffer.from(text + '\0', 'utf16le');
    const mem = GlobalAlloc(0x42, data.length);
    const p = GlobalLock(mem);
    koffi.encode(p, koffi.array('uint8', data.length, 'Typed'), data);
    GlobalUnlock(mem);
    EmptyClipboard();
    SetClipboardData(13, mem);
  } finally {
    CloseClipboard();
  }
}

/* ---------- proceso en un escritorio concreto (ffmpeg capturando la pantalla bloqueada) ---------- */
koffi.struct('STARTUPINFOW', {
  cb: 'uint32', lpReserved: 'str16', lpDesktop: 'str16', lpTitle: 'str16', dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32',
  dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32', wShowWindow: 'uint16', cbReserved2: 'uint16',
  lpReserved2: 'void *', hStdInput: 'intptr_t', hStdOutput: 'intptr_t', hStdError: 'intptr_t',
});
koffi.struct('PROCESS_INFORMATION', { hProcess: 'intptr_t', hThread: 'intptr_t', dwProcessId: 'uint32', dwThreadId: 'uint32' });
const CreateProcessW = f(k32, 'bool __stdcall CreateProcessW(str16 app, uint16 *cmd, void *pa, void *ta, bool inherit, uint32 flags, void *env, str16 cwd, STARTUPINFOW *si, _Out_ PROCESS_INFORMATION *pi)');
const WaitForSingleObject = f(k32, 'uint32 __stdcall WaitForSingleObject(intptr_t h, uint32 ms)');
const TerminateProcess = f(k32, 'bool __stdcall TerminateProcess(intptr_t h, uint32 code)');
const CloseHandle = f(k32, 'bool __stdcall CloseHandle(intptr_t h)');

const quote = (a) => `"${String(a).replace(/"/g, '\\"')}"`;
// Devuelve { pid, kill() }; llama a onExit si el proceso muere solo.
function spawnOn(desktop, exe, args, onExit) {
  const line = Buffer.from([exe, ...args].map(quote).join(' ') + '\0', 'utf16le');
  const pi = {};
  const ok = CreateProcessW(null, line, null, null, false, 0x08000080, null, null, { cb: koffi.sizeof('STARTUPINFOW'), lpDesktop: `winsta0\\${desktop}` }, pi);
  if (!ok) {
    const retry = setTimeout(onExit, 1000);
    return { pid: 0, kill: () => clearTimeout(retry) };
  }
  CloseHandle(pi.hThread);
  let done = false;
  const end = () => {
    done = true;
    clearInterval(watch);
    CloseHandle(pi.hProcess);
  };
  const watch = setInterval(() => {
    if (WaitForSingleObject(pi.hProcess, 0) !== 0) return;
    end();
    onExit();
  }, 300);
  return {
    pid: pi.dwProcessId,
    kill() {
      if (done) return;
      TerminateProcess(pi.hProcess, 0);
      end();
    },
  };
}

module.exports = { follow, desktop: () => name, displays, readClipboard, writeClipboard, spawnOn };
