'use strict';
/**
 * Discord "Rich Presence" (oynanan oyunu profilde gösterme).
 *
 * Dışarıdan bir kütüphane eklemiyoruz: Discord istemcisi zaten yerel bir soket
 * dinliyor ve protokolü basit — 8 baytlık başlık (op + uzunluk) ardından JSON.
 *   Windows : \\?\pipe\discord-ipc-0 .. -9
 *   Linux/mac: $XDG_RUNTIME_DIR (veya /tmp)/discord-ipc-0 .. -9
 *
 * Discord kapalıysa ya da kullanıcı bu özelliği kapattıysa sessizce devre dışı
 * kalır; launcher'ın çalışmasını hiçbir koşulda etkilemez.
 */
const net = require('net');
const os = require('os');
const path = require('path');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;

/** Discord uygulama (client) kimliği — ParrotModL için kayıtlı. */
const DEFAULT_CLIENT_ID = '1550872201253617745';

let socket = null;
let connected = false;
let connecting = false;
let enabled = false;
let clientId = DEFAULT_CLIENT_ID;
let current = null; // en son istenen durum
let retryTimer = null;
let seq = 0;

function ipcPath(i) {
  if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${i}`;
  const base =
    process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  // Flatpak ve Snap ile kurulan Discord soketi alt klasöre koyuyor
  const sub = ['', 'app/com.discordapp.Discord', 'snap.discord'].find((d) => {
    try {
      return require('fs').existsSync(path.join(base, d, `discord-ipc-${i}`));
    } catch {
      return false;
    }
  });
  return path.join(base, sub || '', `discord-ipc-${i}`);
}

function encode(op, dataObj) {
  const json = Buffer.from(JSON.stringify(dataObj), 'utf8');
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

/** Sıradaki soketi dener; hiçbiri açılmazsa sessizce vazgeçer. */
function tryConnect(index = 0) {
  if (index > 9) {
    connecting = false;
    scheduleRetry();
    return;
  }
  const s = net.createConnection(ipcPath(index));
  let settled = false;

  s.on('connect', () => {
    settled = true;
    socket = s;
    connecting = false;
    s.write(encode(OP_HANDSHAKE, { v: 1, client_id: clientId }));
  });

  s.on('data', () => {
    // El sıkışma yanıtı: bundan sonrası için hazırız.
    if (!connected) {
      connected = true;
      if (current) push(current);
    }
  });

  const fail = () => {
    if (settled) {
      cleanup();
      scheduleRetry();
      return;
    }
    s.destroy();
    tryConnect(index + 1);
  };
  s.on('error', fail);
  s.on('close', fail);
}

function cleanup() {
  connected = false;
  connecting = false;
  if (socket) {
    try {
      socket.destroy();
    } catch {}
  }
  socket = null;
}

function scheduleRetry() {
  if (!enabled || retryTimer) return;
  // Discord sonradan açılabilir; ısrarcı olmadan aralıklı deniyoruz.
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (enabled && !connected && !connecting) connect();
  }, 30000);
}

function connect() {
  if (!enabled || connected || connecting) return;
  connecting = true;
  tryConnect(0);
}

function push(activity) {
  if (!connected || !socket) return;
  try {
    socket.write(
      encode(OP_FRAME, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity: activity || undefined },
        nonce: String(++seq),
      })
    );
  } catch {
    cleanup();
    scheduleRetry();
  }
}

/**
 * Durumu günceller.
 * @param {null|{profileName?:string, mcVersion?:string, loader?:string, playing?:boolean, since?:number}} info
 */
/** Loader adları Discord'da düzgün görünsün: fabric -> Fabric, neoforge -> NeoForge. */
const LOADER_LABEL = {
  vanilla: 'Vanilla',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  horizon: 'Horizon',
};

/** Launcher'ın hangi sayfasında olduğumuzu anlatan kısa metinler. */
const ROUTE_TEXT = {
  home: 'Browsing the library',
  discover: 'Discovering',
  instanceContent: 'Discovering',
  project: 'Discovering',
  skins: 'Selecting Skin',
  screenshots: 'Looking To Screenshots',
  profile: 'Browsing an instance',
};

/**
 * Gönderilecek durum nesnesini üretir. Saf işlev: testten doğrudan çağrılabilir.
 *
 * Boştayken "ParrotModL kullanıyor" yazmıyoruz; uygulama adı zaten Discord'da
 * üstte görünüyor. Yerine kullanıcının hangi sayfada olduğunu yazıyoruz.
 */
function activityFor(info) {
  const assets = { large_image: 'logo', large_text: 'ParrotModL' };
  if (info && info.playing) {
    const loader = LOADER_LABEL[info.loader] || (info.loader ? info.loader : 'Vanilla');
    return {
      details: info.profileName || 'Minecraft',
      state: `${loader} ${info.mcVersion || ''}`.trim(),
      timestamps: info.since ? { start: Math.floor(info.since / 1000) } : undefined,
      assets,
    };
  }
  return { details: ROUTE_TEXT[(info && info.route) || 'home'] || ROUTE_TEXT.home, assets };
}

function setActivity(info) {
  if (!enabled) return;
  current = activityFor(info);
  if (connected) push(current);
  else connect();
}

/** Ayarlardan açılıp kapatılır. */
function setEnabled(on) {
  const next = !!on;
  if (next === enabled) return;
  enabled = next;
  if (!enabled) {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (connected && socket) {
      try {
        socket.write(encode(OP_FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid }, nonce: String(++seq) }));
        socket.write(encode(OP_CLOSE, {}));
      } catch {}
    }
    cleanup();
    current = null;
    return;
  }
  connect();
  setActivity(null);
}

function setClientId(id) {
  const v = String(id || '').trim() || DEFAULT_CLIENT_ID;
  if (v === clientId) return;
  clientId = v;
  if (enabled) {
    cleanup();
    connect();
  }
}

function isConnected() {
  return connected;
}

module.exports = { setEnabled, setActivity, activityFor, setClientId, isConnected, DEFAULT_CLIENT_ID };
