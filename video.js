// Video 100% en la GPU: ffmpeg (Desktop Duplication + NVENC) -> RTP local -> celu.
// La CPU solo reenvía paquetes ya codificados.
const { spawn, spawnSync } = require('child_process');
const dgram = require('dgram');
const os = require('os');
const nodeDataChannel = require('node-datachannel');
const win = require('./win');
const FFMPEG = process.env.JL_FFMPEG || 'ffmpeg';

const FPS = [30, 60, 90, 120, 180];
// height: alto máximo de la imagen (si el monitor es más chico, va nativo).
const QUALITY = {
  max: { mbps: 60 },
  '4k': { height: 2160, mbps: 60 },
  '2k': { height: 1440, mbps: 50 },
  hq: { height: 1080, mbps: 35 },
  perf: { height: 1080, mbps: 20 },
  low: { height: 720, mbps: 8 },
  custom: { mbps: 30 },
};
// Valida lo que pide el celu: { fps, quality, mbps (solo para custom) }.
function settingsFrom(v) {
  const q = QUALITY[v?.quality] ? v.quality : 'hq';
  const fps = FPS.includes(v?.fps) ? v.fps : 120;
  const mbps = q === 'custom' && v.mbps >= 5 && v.mbps <= 80 ? Math.round(v.mbps) : QUALITY[q].mbps;
  return { fps, mbps, height: QUALITY[q].height || Infinity };
}
const SSRC = 42;
const PT = 96;

// Una sola vez: ¿esta PC puede usar la vía rápida?
let ok = null;
function available() {
  if (ok === null) {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-filter_complex', 'ddagrab=framerate=30', '-frames:v', '2', '-c:v', 'h264_nvenc', '-f', 'null', '-'], { windowsHide: true, timeout: 8000 });
    ok = r.status === 0;
  }
  return ok;
}

// display: { output (índice para ddagrab), hmonitor, virtual, w, h }
// wgc: capturar con Windows.Graphics.Capture (achica en la GPU y ve el monitor virtual).
function ffmpegArgs({ fps, mbps, height }, display, mouse, port, wgc) {
  const small = wgc && height < display.h; // ddagrab no sabe achicar
  const size = small ? `:width=${Math.round((display.w * height) / display.h / 2) * 2}:height=${height}:resize_mode=scale_aspect` : '';
  // Se captura a 180 y se baja a fps: pidiendo justo 120, ddagrab se saltea cuadros.
  // El monitor virtual no está en la placa NVIDIA, así que ddagrab no lo ve: va por Windows.Graphics.Capture.
  const graph = wgc
    ? `gfxcapture=hmonitor=${display.hmonitor}:max_framerate=${fps}:capture_cursor=${mouse ? 1 : 0}${size}`
    : `ddagrab=output_idx=${display.output}:framerate=180:draw_mouse=${mouse ? 1 : 0},fps=${fps}`;
  return [
    '-hide_banner', '-loglevel', 'error', '-filter_complex', graph,
    '-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-profile:v', 'baseline',
    '-rc', 'vbr', '-b:v', `${mbps}M`, '-maxrate', `${mbps}M`, '-bufsize', `${Math.ceil((mbps * 2000) / fps)}k`,
    '-g', String(fps), '-bf', '0', '-zerolatency', '1', '-delay', '0', '-forced-idr', '1',
    '-fps_mode', 'passthrough', '-bsf:v', 'dump_extra=freq=keyframe', '-flush_packets', '1', '-muxdelay', '0',
    '-f', 'rtp', '-payload_type', String(PT), '-ssrc', String(SSRC), `rtp://127.0.0.1:${port}?pkt_size=1200`,
  ];
}

// signal(msg) manda al celu; devuelve el control de la sesión.
function start({ settings, display, mouse = true, input, signal, log }) {
  let current = settingsFrom(settings);
  let proc = null;
  let retry = null;
  let seq = 0;
  let tsOffset = 0;
  let tsBase = null;
  let sent = 0;
  let closed = false;
  const socket = dgram.createSocket('udp4');
  const pc = new nodeDataChannel.PeerConnection('video', { iceServers: [] });
  const video = new nodeDataChannel.Video('video', 'SendOnly');
  video.addH264Codec(PT, 'profile-level-id=42e034;packetization-mode=1;level-asymmetry-allowed=1');
  video.addSSRC(SSRC, 'video');
  const track = pc.addTrack(video);
  const rtcp = new nodeDataChannel.RtcpReceivingSession();
  rtcp.addToChain(new nodeDataChannel.RtcpNackResponder()); // reenvía lo que se pierda por Wi-Fi
  track.setMediaHandler(rtcp);

  function again() {
    clearTimeout(retry);
    retry = setTimeout(() => !closed && restart(), 500);
  }
  function restart() {
    clearTimeout(retry);
    proc?.kill();
    proc = null;
    // Numeración propia y continua aunque se reinicie ffmpeg (cambio de calidad, monitor o escritorio).
    // ffmpeg arranca cada vez en un timestamp al azar: se lo pasa a un reloj continuo.
    tsOffset = Math.floor(performance.now() * 90) >>> 0;
    tsBase = null;
    try {
      const desktop = win.follow();
      // Bloqueo y permisos solo se pueden capturar con ddagrab (y a tamaño nativo).
      // ddagrab a veces graba el cursor aunque se le pida que no (Windows lo pinta en la imagen): sin cursor va por wgc.
      const wgc = desktop === 'Default' && !!display.hmonitor && (!mouse || display.virtual || current.height < display.h);
      const args = ffmpegArgs(current, display, mouse, socket.address().port, wgc);
      // Con el servicio, esa captura la tiene que correr el usuario.
      const asUser = wgc && process.env.JL_EXE;
      log(`captura ${wgc ? 'wgc' : 'ddagrab'} ${current.fps} fps ${current.mbps} Mbps alto ${current.height} (${desktop})`);
      // Desktop Duplication se corta al cambiar de resolución o de escritorio: se vuelve a levantar.
      proc = win.spawnOn(desktop, asUser ? process.env.JL_EXE : FFMPEG, asUser ? ['--capture', ...args] : args, () => { log('la captura se cortó'); again(); });
      if (proc.pid) os.setPriority(proc.pid, os.constants.priority.PRIORITY_HIGH);
    } catch (e) {
      log('captura: ' + e.message);
      if (!proc) again();
    }
  }
  socket.on('message', (packet) => {
    if (packet.length < 12 || (packet[1] >= 200 && packet[1] <= 206) || !track.isOpen()) return;
    packet.writeUInt16BE(seq++ & 0xffff, 2);
    const ts = packet.readUInt32BE(4);
    tsBase ??= ts;
    packet.writeUInt32BE((ts - tsBase + tsOffset) >>> 0, 4);
    track.sendMessageBinary(packet);
    sent++;
  });

  let described = false;
  pc.onGatheringStateChange((state) => {
    if (state !== 'complete' || described) return;
    described = true;
    signal({ voffer: pc.localDescription().sdp });
  });

  track.onOpen(() => socket.bind(0, '127.0.0.1', () => {
    socket.setRecvBufferSize(8 * 1024 * 1024);
    restart();
  }));
  // Mouse y teclado entran por acá, sin pasar por Chromium.
  const control = pc.createDataChannel('input');
  control.onMessage((msg) => {
    try { input(JSON.parse(msg)); } catch {}
  });
  pc.setLocalDescription();

  return {
    answer: (sdp) => pc.setRemoteDescription(sdp, 'answer'),
    candidate: (c) => { try { pc.addRemoteCandidate(c.candidate, c.sdpMid || 'video'); } catch {} },
    set(next) {
      if (next.settings) current = settingsFrom(next.settings);
      if (next.display) display = next.display;
      if (next.mouse !== undefined) mouse = next.mouse;
      if (proc) restart();
    },
    get sent() { return sent; },
    send(m) { try { if (control.isOpen()) control.sendMessage(JSON.stringify(m)); } catch {} },
    stop() {
      if (closed) return;
      closed = true;
      clearTimeout(retry);
      proc?.kill();
      try { socket.close(); } catch {}
      try { track.close(); pc.close(); } catch {}
    },
  };
}

module.exports = { available, start, settingsFrom };
