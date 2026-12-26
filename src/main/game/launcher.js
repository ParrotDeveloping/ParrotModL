'use strict';
/** Spawns the game and tracks running instances. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const P = require('../paths');
const installer = require('./installer');

/**
 * Çalışan oyunlar. Anahtar profil değil, örnek kimliği: aynı profilden birden
 * fazla Minecraft açılabiliyor. (Dünyaları Minecraft'ın kendi session.lock'u
 * koruyor, aynı dünya iki kez açılamıyor.)
 */
const running = new Map(); // instanceId -> { profileId, child, startedAt, logFile }
let instanceSeq = 0;
const starting = new Map(); // profileId -> { cancelled } — henüz süreç doğmadı

/**
 * Oturum anahtarı gizlenmesi gereken argümanlar. Günlük dosyası kullanıcılar
 * tarafından yardım isterken paylaşılıyor; içinde düz metin oturum anahtarı
 * olursa hesap ele geçirilebilir. Oyuncu adı ve UUID gizli değil, hata ayıklamada
 * gerektiği için duruyor.
 */
const SECRET_FLAGS = new Set(['--accessToken', '--session', '--xuid', '--clientId']);
const MASK = '***';

/** Komut satırındaki gizli argümanların değerini maskeler. */
function redactArgs(args) {
  const out = (args || []).map(String);
  for (let i = 0; i < out.length; i++) {
    if (SECRET_FLAGS.has(out[i]) && i + 1 < out.length) {
      out[i + 1] = MASK;
      i++;
      continue;
    }
    // eski biçim: --session token:<anahtar>:<uuid>
    out[i] = out[i].replace(/^token:[^:]+:/, 'token:' + MASK + ':');
  }
  return out;
}

/**
 * Hesabın gerçek anahtarlarını metnin herhangi bir yerinde yakalayan maskeleyici.
 * Modlar da zaman zaman argümanları günlüğe basıyor; bayrak temelli maskeleme
 * tek başına yetmiyor.
 */
function makeRedactor(account) {
  const secrets = [account && account.accessToken, account && account.xuid]
    .filter((v) => v && String(v).length > 8)
    .map(String);
  if (!secrets.length) return (s) => String(s);
  return (s) => {
    let out = String(s);
    for (const sec of secrets) out = out.split(sec).join(MASK);
    return out;
  };
}

function instancesOf(profileId) {
  return [...running.values()].filter((e) => e.profileId === profileId);
}

function isRunning(profileId) {
  return instancesOf(profileId).length > 0;
}

function listRunning() {
  return [...new Set([...running.values()].map((e) => e.profileId))];
}

/**
 * @param {(evt:{type:string,[k:string]:any})=>void} emit
 */
async function launch({ profile, account, settings, world }, emit) {
  if (starting.has(profile.id)) throw new Error('Bu profil zaten başlatılıyor.');
  if (!account) throw new Error('Önce bir hesap ekleyin.');

  /**
   * Hazırlık dakikalar sürebiliyor (indirme, loader kurulumu). Kullanıcı bu
   * sırada durdur'a basarsa süreci iptal edebilmeliyiz; stop() bu kaydı bulup
   * cancelled'ı işaretliyor, biz de her adımdan sonra bakıyoruz.
   */
  const ctl = { cancelled: false };
  starting.set(profile.id, ctl);
  const abortIfCancelled = () => {
    if (ctl.cancelled) {
      const e = new Error('Başlatma iptal edildi.');
      e.cancelled = true;
      throw e;
    }
  };

  try {
    emit({ type: 'status', profileId: profile.id, state: 'preparing', stage: 'Başlatılıyor', percent: 0 });

    if (profile.loader === 'horizon') {
      // Horizon: Rust ile yazılmış 26.3. Önce sahiplik şartı, sonra vanilla
      // 26.3 dosyaları (hazırlama bunları okuyor), sonra Horizon'un kendisi.
      const horizon = require('../horizon');
      if (account.type !== 'microsoft') await horizon.buildLaunch({ profile, account, settings });
      const base = await installer.prepare(
        { ...profile, mcVersion: horizon.MC_VERSION, loader: 'vanilla', loaderVersion: '' },
        settings,
        (p) => emit({ type: 'status', profileId: profile.id, state: 'preparing', ...p, percent: (p.percent || 0) * 0.7 }),
        { isCancelled: () => ctl.cancelled }
      );
      abortIfCancelled();
      const cmd = await horizon.buildLaunch({
        profile,
        account,
        settings,
        java: base.java,
        onProgress: (p) => emit({ type: 'status', profileId: profile.id, state: 'preparing', stage: p.stage, percent: p.percent }),
      });
      abortIfCancelled();
      return spawnGame({ profile, cmd, account, emit });
    }

    const prepared = await installer.prepare(
      profile,
      settings,
      (p) => {
        emit({ type: 'status', profileId: profile.id, state: 'preparing', ...p });
      },
      { isCancelled: () => ctl.cancelled }
    );
    abortIfCancelled();

    const cmd = installer.buildCommand(prepared, profile, account, settings, { world });
    abortIfCancelled();
    return spawnGame({ profile, cmd, account, emit });
  } finally {
    starting.delete(profile.id);
  }
}

/** Süreci başlatır ve günlük akışını bağlar. */
function spawnGame({ profile, cmd, account, emit }) {

  const redact = makeRedactor(account);
  const logFile = path.join(P.logs(), `${profile.id}-${Date.now()}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });
  logStream.write(
    `# ParrotModL\n# java: ${cmd.javaPath}\n` +
      (cmd.argFile ? `# argüman dosyası: ${cmd.argFile}\n` : '') +
      `# oturum anahtarı ${MASK} ile gizlendi\n` +
      `# ${redact(redactArgs(cmd.rawArgs || cmd.args).join(' '))}\n\n`
  );

  emit({ type: 'status', profileId: profile.id, state: 'launching', stage: 'Oyun açılıyor', percent: 100 });

  /**
   * detached: true şart. Windows'ta Electron kendi alt süreçlerini bir "job
   * object" içinde tutuyor; launcher kapandığında oyun da onunla birlikte
   * öldürülüyordu. Ayrı süreç grubuna alınca launcher kapansa bile oyun
   * çalışmaya devam ediyor.
   */
  const child = spawn(cmd.javaPath, cmd.args, {
    cwd: cmd.cwd,
    windowsHide: true,
    detached: true,
    env: Object.assign({}, process.env, cmd.env || {}),
  });
  // Horizon: hesap oturumu standart girdiden verilir (komut satırında görünmesin)
  try {
    if (cmd.stdin) child.stdin.end(cmd.stdin);
    else child.stdin.end();
  } catch {}

  const instanceId = profile.id + '#' + ++instanceSeq;
  running.set(instanceId, { profileId: profile.id, child, startedAt: Date.now(), logFile, crashed: false });

  /**
   * Minecraft açılışta binlerce satır basıyor. Her satır için ayrı bir IPC
   * mesajı göndermek ana süreci de arayüzü de boğuyor, oyun açılana kadar
   * takılmalara sebep oluyordu. Satırları biriktirip ~90 ms'de bir toplu
   * gönderiyoruz.
   */
  let pendingLines = [];
  let flushTimer = null;
  const flush = () => {
    flushTimer = null;
    if (!pendingLines.length) return;
    const lines = pendingLines;
    pendingLines = [];
    emit({ type: 'log', profileId: profile.id, lines, line: lines[lines.length - 1] });
  };
  const queueLine = (line) => {
    pendingLines.push(line);
    if (pendingLines.length >= 400) {
      clearTimeout(flushTimer);
      flush();
    } else if (!flushTimer) {
      flushTimer = setTimeout(flush, 90);
    }
  };

  let sawWindow = false;
  const onLine = (raw) => {
    const line = redact(raw);
    logStream.write(line + '\n');
    queueLine(line.slice(0, 2000));
    if (!sawWindow && /(Setting user:|LWJGL Version|Created:|OpenAL initialized|Backend library|Horizon: audio output|Horizon: no sound)/i.test(line)) {
      sawWindow = true;
      emit({ type: 'status', profileId: profile.id, state: 'running', stage: 'Oyun çalışıyor', percent: 100 });
    }
  };

  attachLines(child.stdout, onLine);
  attachLines(child.stderr, onLine);

  child.on('error', (e) => {
    emit({ type: 'status', profileId: profile.id, state: 'error', stage: e.message, percent: 0 });
    running.delete(instanceId);
    clearTimeout(flushTimer);
    logStream.end();
  });

  child.on('close', (code) => {
    running.delete(instanceId);
    clearTimeout(flushTimer);
    flush(); // biriken son satırlar kaybolmasın
    logStream.end();
    // Argüman dosyası da oturum anahtarını içeriyor; oyun kapanınca silinmeli.
    if (cmd.argFile) {
      try {
        fs.unlinkSync(cmd.argFile);
      } catch {}
    }
    /* Aynı profilden başka bir kopya hâlâ açıksa profili "durdu" saymıyoruz. */
    if (instancesOf(profile.id).length) return;
    emit({
      type: 'exit',
      profileId: profile.id,
      code,
      logFile,
      state: code === 0 ? 'exited' : 'crashed',
    });
  });

  // Fallback: treat as running after a few seconds even without log markers
  setTimeout(() => {
    if (running.has(instanceId) && !sawWindow) {
      emit({ type: 'status', profileId: profile.id, state: 'running', stage: 'Oyun çalışıyor', percent: 100 });
    }
  }, 6000);

  /**
   * Launcher'ın çıkışını oyuna bağlama: unref sayesinde Electron kapanabilir,
   * oyun arkada kalır. Günlük akışı launcher açık olduğu sürece çalışır.
   */
  child.unref();

  return { pid: child.pid, logFile };
}

function attachLines(stream, cb) {
  if (!stream) return;
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      cb(buf.slice(0, i).replace(/\r$/, ''));
      buf = buf.slice(i + 1);
    }
    if (buf.length > 16384) {
      cb(buf);
      buf = '';
    }
  });
}

function stop(profileId) {
  /**
   * Oyun henüz açılmadıysa (indirme/loader kurulumu sürüyorsa) süreç yok;
   * iptal bayrağını kaldırıyoruz, launch() bir sonraki adımda duruyor.
   */
  const pending = starting.get(profileId);
  if (pending) pending.cancelled = true;

  // Bu profilin açık olan tüm kopyalarını kapat.
  const entries = instancesOf(profileId);
  if (!entries.length) return !!pending;
  for (const entry of entries) {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(entry.child.pid), '/f', '/t'], { windowsHide: true });
      } else {
        entry.child.kill('SIGTERM');
      }
    } catch {}
  }
  return true;
}

module.exports = { launch, stop, isRunning, listRunning, instancesOf, redactArgs, makeRedactor };
