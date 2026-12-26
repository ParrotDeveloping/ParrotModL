'use strict';
/**
 * Horizon: Minecraft Java Edition 26.3'ün Rust ile yeniden yazılmış hâli
 * (https://github.com/horizon-rust/horizon, MIT).
 *
 * ParrotModL, Horizon'un resmi "Launch API"sini (docs/api/launch.md) izler:
 *  1. Sürüm: GitHub release'leri. En yenisi `nightly`; her biri ayrıca
 *     `nightly-<tarih>` olarak 7 gün tutuluyor.
 *  2. Arşiv SHA256SUMS ile doğrulanır, kendi klasörüne açılır.
 *  3. Kaynak hazırlama (horizon-prepare): oyuncunun kendi Minecraft 26.3
 *     dosyalarından ve sunucu jar'ından Horizon'un okuyacağı kaynaklar üretilir.
 *  4. Başlatma (horizon-client): profil klasörü oyun klasörü olur, hesap
 *     oturumu standart girdiden verilir (asla komut satırında değil).
 *
 * Horizon'un istediği gibi bunların hepsi yalnız Minecraft: Java Edition'a
 * sahip, Microsoft hesabıyla giriş yapmış oyuncu için yapılır.
 *
 * Modlar Horizon'un kendi mağazasından (horizon-rust/horizon-mods) gelir:
 * içerik modları (.hmod), shader paketleri (.hshader) ve kaynak paketleri.
 * Yerel modlar (.hnmod) oyunun oyuncunun bilgisayarında Rust ile yeniden
 * derlenmesini gerektirdiği için şimdilik desteklenmiyor.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const net = require('./net');
const P = require('./paths');

const REPO = 'horizon-rust/horizon';
const MC_VERSION = '26.3';
const INDEX_URL = 'https://horizon-rust.github.io/horizon-mods/index.json';
const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';
const ASSET = !WIN ? 'horizon-linux-x86_64.tar.gz' : process.arch === 'arm64' ? 'horizon-windows-arm64.zip' : 'horizon-windows-x64.zip';
const OK_DOWNLOAD = [
  /^https:\/\/github\.com\/horizon-rust\/horizon-mods\/releases\/download\//,
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\//,
];

const root = () => P.ensure(path.join(P.root(), 'horizon'));
const buildsDir = () => P.ensure(path.join(root(), 'builds'));
const preparedDir = (key) => P.ensure(path.join(root(), 'prepared', key));
const safeKey = (s) => String(s).replace(/[^\w.-]/g, '_');

// ------------------------------------------------------------ sürümler
let buildCache = null;
let buildTime = 0;

/** Seçilebilecek Horizon yapıları, yeniden eskiye. */
async function listBuilds() {
  if (buildCache && Date.now() - buildTime < 10 * 60 * 1000) return buildCache;
  const rels = await net.getJson(`https://api.github.com/repos/${REPO}/releases?per_page=40`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  const out = [];
  for (const r of rels || []) {
    const tag = r.tag_name || '';
    if (r.draft || !/^(nightly(-\d{4}-\d{2}-\d{2})?|v\d+\.\d+\.\d+)$/.test(tag)) continue;
    const asset = (r.assets || []).find((a) => a.name === ASSET);
    const sums = (r.assets || []).find((a) => a.name === 'SHA256SUMS');
    if (!asset || !sums) continue;
    out.push({
      tag,
      name: r.name || tag,
      date: r.published_at || r.created_at || '',
      latest: tag === 'nightly',
      // v0.2.x yayınları artık eski; Horizon yalnız Nightly'yi güncel tutuyor
      outdated: /^v/.test(tag),
      size: asset.size,
      url: asset.browser_download_url,
      sumsUrl: sums.browser_download_url,
    });
  }
  out.sort((a, b) => (a.latest ? -1 : b.latest ? 1 : a.outdated - b.outdated || String(b.date).localeCompare(String(a.date))));
  buildCache = out;
  buildTime = Date.now();
  return out;
}

/** Bir yapının kurulu klasörü (yoksa null). Klasör adı etiket + arşiv özetinden oluşur. */
function installedBuild(key) {
  if (!key) return null;
  const dir = path.join(buildsDir(), safeKey(key));
  const exe = path.join(dir, 'horizon-client' + EXE);
  return fs.existsSync(exe) ? dir : null;
}

/**
 * Yapıyı indirir, SHA256SUMS ile doğrular ve açar. Dönen `key` profile
 * yazılır: `nightly` zamanla değişen bir etiket olduğu için içeriğin özetini
 * de anahtara katıyoruz, böylece her profil kurduğu yapıyla açılır.
 */
async function installBuild(tag, onProgress = () => {}) {
  const builds = await listBuilds();
  const b = builds.find((x) => x.tag === tag);
  if (!b) throw new Error(`Horizon sürümü bulunamadı: ${tag}. Nightly yapıları 7 gün sonra siliniyor.`);
  onProgress({ stage: 'Horizon sağlama listesi alınıyor', percent: 2 });
  const sums = await net.getText(b.sumsUrl);
  const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(ASSET));
  const want = line ? line.trim().split(/\s+/)[0].toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('Horizon arşivinin SHA-256 değeri bulunamadı.');
  const key = `${safeKey(tag)}-${want.slice(0, 10)}`;
  const existing = installedBuild(key);
  if (existing) return { key, dir: existing, tag };

  const tmp = path.join(P.temp(), key + (WIN ? '.zip' : '.tar.gz'));
  let got = 0;
  await net.download({ url: b.url, dest: tmp, size: b.size }, (n) => {
    got += n;
    onProgress({ stage: 'Horizon indiriliyor', percent: 3 + (got / (b.size || 1)) * 60 });
  });
  const have = await sha256File(tmp);
  if (have !== want) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw new Error('İndirilen Horizon arşivi doğrulanamadı (SHA-256 uyuşmuyor).');
  }
  onProgress({ stage: 'Horizon açılıyor', percent: 66 });
  const staging = path.join(buildsDir(), `.${key}-${Date.now()}`);
  if (WIN) {
    const extractZip = require('extract-zip');
    await extractZip(tmp, { dir: staging });
  } else {
    fs.mkdirSync(staging, { recursive: true });
    const r = await run('tar', ['-xzf', tmp, '-C', staging], { cwd: staging });
    if (r.code !== 0) throw new Error('Horizon arşivi açılamadı: ' + r.err.trim().slice(-200));
  }
  try {
    fs.unlinkSync(tmp);
  } catch {}
  // arşivde tek üst klasör var (horizon-windows-x64/)
  let inner = staging;
  const kids = fs.readdirSync(staging);
  if (kids.length === 1 && fs.statSync(path.join(staging, kids[0])).isDirectory()) inner = path.join(staging, kids[0]);
  if (!fs.existsSync(path.join(inner, 'horizon-client' + EXE))) throw new Error('Horizon arşivinde horizon-client yok.');
  const dest = path.join(buildsDir(), key);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(inner, dest);
  fs.rmSync(staging, { recursive: true, force: true });
  return { key, dir: dest, tag };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

// ------------------------------------------------------------ yapıya sorular
function run(exe, args, { cwd, onLine, stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: cwd || path.dirname(exe), windowsHide: true });
    let out = '';
    let err = '';
    let rest = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (!onLine) return;
      const parts = (rest + d).split(/\r?\n/);
      rest = parts.pop();
      for (const l of parts) if (l.trim()) onLine(l);
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

const apiCache = new Map();
async function launchApi(dir, which = 'client') {
  const k = dir + '|' + which;
  if (apiCache.has(k)) return apiCache.get(k);
  const exe = path.join(dir, (which === 'client' ? 'horizon-client' : 'horizon-prepare') + EXE);
  const r = await run(exe, ['--launch-api']);
  if (r.code !== 0) throw new Error(`Horizon ${which} --launch-api başarısız (kod ${r.code}): ${r.err.trim().slice(-300)}`);
  // yanıt çok satırlı (girintili) tek bir JSON nesnesi
  const text = r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1);
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    throw new Error(`Horizon ${which} --launch-api yanıtı okunamadı: ${e.message}`);
  }
  apiCache.set(k, j);
  return j;
}
const optionNames = (api) => new Set((api.options || []).map((o) => o.name));

// ------------------------------------------------------------ hazırlama
/**
 * Kaynakları hazırlar (gerekirse). `vanilla` 26.3 dosyaları launcher'ın
 * kendi veri klasöründe resmi launcher düzeninde duruyor; --minecraft-dir
 * olarak orayı veriyoruz.
 */
async function ensurePrepared({ dir, key, javaPath, onProgress = () => {} }) {
  const out = preparedDir(key);
  const prep = path.join(dir, 'horizon-prepare' + EXE);
  const check = await run(prep, ['--check', '--output', out]);
  if (check.code === 0) return out;

  const papi = await launchApi(dir, 'prepare');
  const mc = papi.minecraft || MC_VERSION;
  const opts = optionNames(papi);
  // sunucu jar'ı: resmi Mojang dosyası, sürüm JSON'undaki downloads.server
  const mojang = require('./game/mojang');
  const vj = await mojang.getVersionJson(mc);
  const srv = vj.downloads && vj.downloads.server;
  if (!srv) throw new Error(`Minecraft ${mc} için sunucu dosyası yok.`);
  const serverJar = path.join(root(), `server-${mc}.jar`);
  onProgress({ stage: 'Minecraft sunucu dosyası indiriliyor', percent: 72 });
  await net.download({ url: srv.url, dest: serverJar, sha1: srv.sha1, size: srv.size });

  const args = ['--prepare', '--output', out, '--minecraft-dir', P.root(), '--server-jar', serverJar];
  // ParrotModL'in eski sürümleri versions/<mc>/<mc>.json'u yeniden biçimlendirerek
  // kaydediyordu; Horizon onu Mojang'ın orijinaliyle karşılaştırıp reddediyor.
  // Doğrulanmış orijinal kopyayı ayrıca veriyoruz.
  // Mojang 26.3'ün JSON'unu sonradan yeniden yayınladı; Horizon ise kendi
  // research-lock.json'unda sabitlediği kopyayı istiyor. O kopya Mojang'ın
  // sunucusunda özetiyle adreslenmiş olarak duruyor: onu indirip doğruluyoruz.
  if (opts.has('--version-json')) {
    let pin = '';
    try {
      const lock = JSON.parse(fs.readFileSync(path.join(dir, 'research-lock.json'), 'utf8'));
      pin = String((lock.minecraft && lock.minecraft.manifest_sha1) || '').toLowerCase();
    } catch {}
    const metaDir = P.ensure(path.join(root(), 'meta'));
    let vjFile;
    if (/^[0-9a-f]{40}$/.test(pin)) {
      vjFile = path.join(metaDir, `${mc}-${pin.slice(0, 10)}.json`);
      await net.download({ url: `https://piston-meta.mojang.com/v1/packages/${pin}/${mc}.json`, dest: vjFile, sha1: pin });
    } else {
      vjFile = await mojang.pristineVersionJson(mc, metaDir);
    }
    args.push('--version-json', vjFile);
  }
  if (opts.has('--complete')) args.push('--complete');
  if (opts.has('--progress')) args.push('--progress', 'json');
  if (javaPath && opts.has('--java-home')) {
    let real = javaPath;
    // Linux'ta /usr/bin/java bir bağlantı; Java'nın gerçek klasörünü bul
    if (!WIN) {
      try {
        real = fs.realpathSync(javaPath);
      } catch {}
    }
    args.push('--java-home', path.dirname(path.dirname(real)));
  }
  let lastErr = '';
  const r = await run(prep, args, {
    onLine: (l) => {
      let j = null;
      try {
        j = JSON.parse(l);
      } catch {
        return;
      }
      if (j.error) lastErr = j.error;
      if (j.message) onProgress({ stage: 'Horizon: ' + String(j.message).slice(0, 120) });
      if (typeof j.fraction === 'number') onProgress({ percent: 74 + j.fraction * 24 });
    },
  });
  if (r.code !== 0) {
    throw new Error('Horizon kaynakları hazırlanamadı: ' + (lastErr || r.err.trim().split(/\r?\n/).pop() || 'kod ' + r.code));
  }
  return out;
}

/**
 * Başlatma komutu. launcher.spawnGame bunu çalıştırır; `stdin` oturum JSON'u.
 * Yalnız yapının --launch-api ile bildirdiği seçenekler geçilir.
 */
async function buildLaunch({ profile, account, settings, java, onProgress = () => {} }) {
  if (!account || account.type !== 'microsoft') {
    throw new Error(
      "Horizon yalnız Minecraft: Java Edition'a sahip bir Microsoft hesabıyla açılabilir. Horizon'un kuralı bu: oyun dosyalarını oyuncunun kendi Minecraft kopyasından hazırlıyor. Hesaplar'dan Microsoft hesabıyla giriş yap."
    );
  }
  let dir = installedBuild(profile.horizonBuild);
  if (!dir) {
    const b = await installBuild(profile.loaderVersion || 'nightly', onProgress);
    profile.horizonBuild = b.key;
    dir = b.dir;
  }
  const resources = await ensurePrepared({ dir, key: profile.horizonBuild, javaPath: java && java.path, onProgress });
  const capi = await launchApi(dir, 'client');
  const opts = optionNames(capi);
  const inst = P.instance(profile.id);
  const args = [];
  const add = (name, ...vals) => {
    if (opts.has(name)) args.push(name, ...vals);
  };
  add('--resources', resources);
  add('--game-dir', inst);
  add('--home', inst);
  if (profile.fullscreen ?? settings.fullscreen) add('--fullscreen');
  else {
    add('--width', String(profile.width || settings.windowWidth || 1280));
    add('--height', String(profile.height || settings.windowHeight || 720));
  }
  if (profile.quickPlayServer) add('--quickPlayMultiplayer', String(profile.quickPlayServer));
  const session = JSON.stringify({
    name: account.name,
    uuid: account.uuid,
    access_token: account.accessToken,
    user_type: 'msa',
  });
  if (opts.has('--session-stdin')) args.push('--session-stdin');
  return {
    javaPath: path.join(dir, 'horizon-client' + EXE),
    args,
    rawArgs: args,
    cwd: inst,
    env: {},
    stdin: opts.has('--session-stdin') ? session : null,
    horizon: true,
  };
}

// ------------------------------------------------------------ mod mağazası
let indexCache = null;
let indexTime = 0;
async function index() {
  if (indexCache && Date.now() - indexTime < 10 * 60 * 1000) return indexCache;
  const j = await net.getJson(INDEX_URL);
  if (Number(j.schema) > 1) throw new Error('Horizon mod dizini daha yeni bir biçimde; ParrotModL’i güncelle.');
  indexCache = j;
  indexTime = Date.now();
  return j;
}

/** Bu profile kurulabilecek türler. Yerel modlar derleme gerektiriyor. */
const INSTALLABLE = { mod: 'horizon-mods', shader: 'shaderpacks', resourcepack: 'resourcepacks' };

async function searchStore({ query = '', kind = '' } = {}) {
  const j = await index();
  const revoked = new Set((j.revoked || []).filter((r) => !r.sha256).map((r) => r.id));
  const q = String(query).toLowerCase().trim();
  return (j.projects || [])
    .filter((p) => !revoked.has(p.id))
    .filter((p) => !kind || p.kind === kind)
    .filter((p) => !q || [p.name, p.summary, p.id, ...(p.tags || [])].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.downloads || 0) - (a.downloads || 0))
    .map((p) => {
      const v = (p.versions || [])[0] || {};
      return {
        id: p.id,
        kind: p.kind,
        title: p.name,
        description: p.summary || '',
        icon: p.icon || '',
        authors: p.authors || [],
        downloads: p.downloads || 0,
        version: v.version || '',
        game: v.game || '',
        signed: !!p.key,
        installable: !!INSTALLABLE[p.kind] && (!v.game || v.game === MC_VERSION),
        reason: INSTALLABLE[p.kind] ? '' : p.kind === 'native-mod' ? 'native' : 'kind',
        source: p.source || '',
      };
    });
}

/** Mağazadan bir projeyi profile kurar; SHA-256 ve iptal listesi denetlenir. */
async function installFromStore(profileId, projectId, store) {
  const j = await index();
  const p = (j.projects || []).find((x) => x.id === projectId);
  if (!p) throw new Error('Horizon mağazasında bulunamadı.');
  const sub = INSTALLABLE[p.kind];
  if (!sub) throw new Error(p.kind === 'native-mod' ? 'Yerel modlar oyunun Rust ile derlenmesini gerektirir; ParrotModL bunu henüz desteklemiyor.' : 'Bu tür Horizon profiline kurulamıyor.');
  const v = (p.versions || []).find((x) => !x.game || x.game === MC_VERSION);
  if (!v || !v.file) throw new Error(`Bu projenin ${MC_VERSION} için sürümü yok.`);
  const f = v.file;
  if (!OK_DOWNLOAD.some((re) => re.test(f.url))) throw new Error('Dosya adresi Horizon dizininin izin verdiği biçimde değil.');
  if ((j.revoked || []).some((r) => r.id === p.id && (!r.sha256 || r.sha256 === f.sha256))) throw new Error('Bu dosya Horizon tarafından yayından kaldırılmış.');
  const name = path.basename(String(f.name)).replace(/[^\w.+-]/g, '_');
  const inst = P.instance(profileId);
  const destDir = path.join(inst, sub);
  fs.mkdirSync(destDir, { recursive: true });
  const tmp = path.join(P.temp(), `hz-${crypto.randomBytes(4).toString('hex')}-${name}`);
  await net.download({ url: f.url, dest: tmp, size: f.size || null });
  const have = await sha256File(tmp);
  if (f.sha256 && have !== String(f.sha256).toLowerCase()) {
    fs.unlinkSync(tmp);
    throw new Error('İndirilen dosya doğrulanamadı (SHA-256 uyuşmuyor).');
  }
  // içerik modu: horizon-mods/<id>.hmod ve horizon-mods.txt'de açık
  const finalName = p.kind === 'mod' ? `${p.id}.hmod` : name;
  const dest = path.join(destDir, finalName);
  fs.renameSync(tmp, dest);
  if (p.kind === 'mod') setModEnabled(inst, p.id, true);
  return {
    uid: crypto.randomBytes(6).toString('hex'),
    source: 'horizon',
    type: p.kind === 'mod' ? 'mod' : p.kind === 'shader' ? 'shader' : 'resourcepack',
    projectId: p.id,
    versionId: v.version,
    name: p.name,
    icon: p.icon || '',
    fileName: finalName,
    file: `${sub}/${finalName}`,
    versionNumber: v.version,
    size: f.size || 0,
    sha256: f.sha256,
    disabled: false,
    installedAt: Date.now(),
  };
}

/** horizon-mods.txt: `mod.<id>:true|false` satırları. */
function setModEnabled(inst, id, on) {
  const file = path.join(inst, 'horizon-mods.txt');
  let lines = [];
  try {
    lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {}
  const key = `mod.${id}:`;
  lines = lines.filter((l) => !l.startsWith(key));
  lines.push(`${key}${on ? 'true' : 'false'}`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

module.exports = {
  MC_VERSION,
  listBuilds,
  installBuild,
  installedBuild,
  buildLaunch,
  searchStore,
  installFromStore,
  setModEnabled,
  INSTALLABLE,
};
