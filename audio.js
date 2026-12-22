// Sonido de la PC sin navegador: JotaLink.exe graba lo que suena, ffmpeg lo pasa a Opus y sale por WebRTC.
const { spawn } = require('child_process');
const dgram = require('dgram');
const path = require('path');
const nodeDataChannel = require('node-datachannel');

const PT = 111;
const SSRC = 43;
const EXE = process.env.JL_EXE || path.join(__dirname, 'JotaLink.exe');

function start({ signal, log }) {
  let recorder = null;
  let encoder = null;
  let closed = false;
  let described = false;
  const socket = dgram.createSocket('udp4');
  const pc = new nodeDataChannel.PeerConnection('audio', { iceServers: [] });
  const audio = new nodeDataChannel.Audio('audio', 'SendOnly');
  audio.addOpusCodec(PT);
  audio.addSSRC(SSRC, 'audio');
  const track = pc.addTrack(audio);

  function run() {
    recorder = spawn(EXE, ['--loopback'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    recorder.on('error', (e) => log('audio: ' + e.message));
    recorder.stdout.once('data', (head) => {
      // Primera línea: "frecuencia canales"; después, muestras en coma flotante.
      const cut = head.indexOf(10);
      const [rate, channels] = head.slice(0, cut).toString().split(' ').map(Number);
      encoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-probesize', '32', '-analyzeduration', '0', '-f', 'f32le', '-ar', String(rate), '-ac', String(channels), '-i', 'pipe:0',
        '-ac', '2', '-ar', '48000', '-c:a', 'libopus', '-b:a', '128k', '-application', 'lowdelay', '-frame_duration', '10', '-flush_packets', '1',
        '-f', 'rtp', '-payload_type', String(PT), '-ssrc', String(SSRC), `rtp://127.0.0.1:${socket.address().port}?pkt_size=1200`], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      encoder.on('error', (e) => log('audio: ' + e.message));
      encoder.stdin.on('error', () => {});
      encoder.stdin.write(head.slice(cut + 1));
      recorder.stdout.pipe(encoder.stdin);
    });
  }

  socket.on('message', (p) => {
    if (p.length > 12 && !(p[1] >= 200 && p[1] <= 206) && track.isOpen()) track.sendMessageBinary(p);
  });
  pc.onGatheringStateChange((state) => {
    if (state !== 'complete' || described) return;
    described = true;
    signal({ offer: pc.localDescription().sdp });
  });
  track.onOpen(() => socket.bind(0, '127.0.0.1', run));
  pc.setLocalDescription();

  return {
    answer: (sdp) => pc.setRemoteDescription(sdp, 'answer'),
    candidate: (c) => { try { pc.addRemoteCandidate(c.candidate, c.sdpMid || 'audio'); } catch {} },
    stop() {
      if (closed) return;
      closed = true;
      recorder?.kill();
      encoder?.kill();
      try { socket.close(); } catch {}
      try { track.close(); pc.close(); } catch {}
    },
  };
}

module.exports = { start };
