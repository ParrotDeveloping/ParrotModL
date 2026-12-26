'use strict';
/** Java detection + automatic JRE provisioning via Adoptium. */
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const { execFile } = require('child_process');
const net = require('../net');
const P = require('../paths');

const EXE = process.platform === 'win32' ? 'java.exe' : 'java';
const EXE_W = process.platform === 'win32' ? 'javaw.exe' : 'java';

function version(javaPath) {
  return new Promise((resolve) => {
    execFile(javaPath, ['-version'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
      const out = String(stderr || stdout || '');
      const m = /version "(\d+)(?:\.(\d+))?[^"]*"/.exec(out);
      if (!m) return resolve(null);
      let major = parseInt(m[1], 10);
      if (major === 1 && m[2]) major = parseInt(m[2], 10);
      resolve({ path: javaPath, major, raw: out.split('\n')[0].trim() });
    });
  });
}

function candidateDirs() {
  const dirs = [];
  if (process.env.JAVA_HOME) dirs.push(path.join(process.env.JAVA_HOME, 'bin', EXE));
  if (process.platform === 'win32') {
    const roots = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
    ].filter(Boolean);
    const vendors = ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Zulu', 'Microsoft', 'Amazon Corretto', 'BellSoft', 'Semeru'];
    for (const r of roots) {
      for (const v of vendors) {
        const base = path.join(r, v);
        try {
          for (const d of fs.readdirSync(base)) {
            dirs.push(path.join(base, d, 'bin', EXE));
            dirs.push(path.join(base, d, 'jre', 'bin', EXE));
          }
        } catch {}
      }
    }
    // Runtimes shipped with the official Minecraft launcher
    const officialRoots = [
      path.join(process.env.ProgramFiles || '', 'Minecraft Launcher', 'runtime'),
      path.join(process.env.LOCALAPPDATA || '', 'Packages'),
    ];
    for (const rootDir of officialRoots) {
      try {
        for (const d of fs.readdirSync(rootDir)) {
          const p1 = path.join(rootDir, d, 'windows-x64');
          try {
            for (const e of fs.readdirSync(p1)) dirs.push(path.join(p1, e, 'bin', EXE));
          } catch {}
        }
      } catch {}
    }
  } else {
    dirs.push('/usr/bin/java', '/usr/local/bin/java');
    try {
      const base = '/usr/lib/jvm';
      for (const d of fs.readdirSync(base)) dirs.push(path.join(base, d, 'bin', EXE));
    } catch {}
    if (process.platform === 'darwin') {
      try {
        const base = '/Library/Java/JavaVirtualMachines';
        for (const d of fs.readdirSync(base)) dirs.push(path.join(base, d, 'Contents', 'Home', 'bin', EXE));
      } catch {}
    }
  }
  // managed runtimes downloaded by ParrotModL
  try {
    const base = P.java();
    for (const d of fs.readdirSync(base)) {
      dirs.push(path.join(base, d, 'bin', EXE));
      try {
        for (const inner of fs.readdirSync(path.join(base, d))) {
          dirs.push(path.join(base, d, inner, 'bin', EXE));
        }
      } catch {}
    }
  } catch {}
  dirs.push(EXE); // PATH
  return [...new Set(dirs)];
}

let scanCache = null;
/**
 * `java -version` her Java için ayrı bir süreç açıyor (~150 ms). Sonuçları
 * dosyanın boyutu ve değişiklik zamanıyla diske yazıyoruz; Java değişmediyse
 * launcher'ın her açılışında yeniden sorulmuyor.
 */
function diskCacheFile() {
  try {
    return path.join(P.cache(), 'java-versions.json');
  } catch {
    return null;
  }
}
async function scan(force = false) {
  if (scanCache && !force) return scanCache;
  const found = [];
  const seen = new Set();
  const cf = diskCacheFile();
  let disk = {};
  try {
    disk = JSON.parse(fs.readFileSync(cf, 'utf8'));
  } catch {}
  const next = {};
  for (const c of candidateDirs()) {
    if (c !== EXE && !fs.existsSync(c)) continue;
    const real = c === EXE ? c : path.resolve(c);
    if (seen.has(real)) continue;
    seen.add(real);
    let sig = '';
    try {
      if (real !== EXE) {
        const st = fs.statSync(real);
        sig = st.size + ':' + Math.round(st.mtimeMs);
      }
    } catch {}
    const hit = !force && sig && disk[real] && disk[real].sig === sig ? disk[real].v : null;
    const v = hit || (await version(real));
    if (v && v.major) {
      found.push(v);
      if (sig) next[real] = { sig, v };
    }
  }
  if (cf) {
    try {
      fs.writeFileSync(cf, JSON.stringify(next));
    } catch {}
  }
  found.sort((a, b) => b.major - a.major);
  scanCache = found;
  return found;
}

/** Which Java major a Minecraft version needs. */
function requiredMajor(versionJson) {
  if (versionJson && versionJson.javaVersion && versionJson.javaVersion.majorVersion) {
    return versionJson.javaVersion.majorVersion;
  }
  return 8;
}

/**
 * Kurulu Java'lar arasından uygun olanı seçer. Saf fonksiyon: kendi başına
 * test edilebilsin diye listeyi dışarıdan alıyor, pick() diskten tarayıp buraya
 * veriyor.
 *
 * @param {{path:string,major:number}[]} list kurulu Java sürümleri
 * @param {number} required Minecraft'ın istediği ana sürüm
 */
function chooseJava(list, required, { allowHigher = true } = {}) {
  const all = (list || []).filter((j) => j && j.major);
  const exact = all.find((j) => j.major === required);
  if (exact) return exact;
  if (!allowHigher) return null;
  const higher = all.filter((j) => j.major > required).sort((a, b) => a.major - b.major)[0];
  /**
   * Modül sistemine geçen sürümler (1.17+, Java 16 ister) daha yeni Java ile de
   * çalışır. Eşik 17 yazılıysa Java 16 isteyen 1.17/1.17.1 profilleri sistemdeki
   * Java 17/21'i reddeder ve Adoptium'da JRE 16 olmadığı için hiç açılmaz.
   */
  if (higher && required >= 16) return higher;
  /**
   * 1.16 ve öncesi LWJGL 2 kullanır; Java 8'den yenisinde çoğu zaman çöker.
   * Bu yüzden burada bilerek yedek sürüm döndürmüyoruz: null dönünce çağıran
   * taraf ya Adoptium'dan Java 8 indirir ya da kullanıcıya net bir hata verir.
   */
  return null;
}

/**
 * Elle seçilen Java bu Minecraft sürümüne uyuyor mu?
 * Eskiden Ayarlar > Java'da seçilen yol HER profil için zorla kullanılıyordu:
 * Java 21 seçilince 1.16 profilleri, Java 8 seçilince 1.21 profilleri açılmıyordu.
 * Artık elle seçilen Java yalnız uyduğu sürümlerde kullanılıyor, diğerlerinde
 * otomatik seçime dönülüyor.
 */
function manualFits(major, required) {
  if (!major) return false;
  /* Yalnız TAM eşleşme: "daha yenisi de olur" demek 1.20.1 Forge'a Java 25
   * vermek demekti ve oyun çöküyordu. 1.17'nin istediği 16 yerine 17 sayılır. */
  return major === (required === 16 ? 17 : required);
}

async function pick(required, manualPath, { allowHigher = true } = {}) {
  if (manualPath && fs.existsSync(manualPath)) {
    const v = await version(manualPath);
    if (v && manualFits(v.major, required)) return v;
  }
  let list = await scan();
  // önbellekteki bir Java sonradan silinmiş olabilir
  if (list.some((j) => j.path !== EXE && !fs.existsSync(j.path))) list = await scan(true);
  return chooseJava(list, required, { allowHigher });
}

const ADOPTIUM = 'https://api.adoptium.net/v3';

/**
 * Adoptium'da indirilebilen sürümler. Minecraft 1.17 Java 16 ister ama öyle bir
 * JRE yayımlanmadı; gerekenden büyük en yakın sürüme yuvarlıyoruz.
 *
 * Liste yalnızca yedek: asıl kaynak Adoptium'un kendi "available_releases"
 * uçtur (aşağıdaki availableMajors). Böylece Minecraft Java 25, 26 derken
 * launcher'ı güncellemek gerekmiyor.
 */
const ADOPTIUM_FALLBACK = [8, 11, 17, 21, 25];
let availableCache = null;
let availableTime = 0;

async function availableMajors() {
  if (availableCache && Date.now() - availableTime < 6 * 60 * 60 * 1000) return availableCache;
  try {
    const r = await net.getJson(`${ADOPTIUM}/info/available_releases`);
    const list = [...new Set([...(r.available_releases || []), ...(r.available_lts_releases || [])])]
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    if (list.length) {
      availableCache = list;
      availableTime = Date.now();
    }
  } catch {}
  return availableCache || ADOPTIUM_FALLBACK;
}

/**
 * Hangi Java sürümü indirilmeli? Gerekenden küçüğüne asla düşmez —
 * düşerse oyun UnsupportedClassVersionError ile açılmaz.
 */
function pickInstallable(required, list) {
  const pool = (list && list.length ? list : ADOPTIUM_FALLBACK).slice().sort((a, b) => a - b);
  const exact = pool.find((v) => v === required);
  if (exact) return exact;
  const higher = pool.find((v) => v > required);
  if (higher) return higher;
  // listede gerekenden büyüğü yoksa gerekeni doğrudan dene (yeni çıkmış olabilir)
  return required;
}

/** Ağ gerektirmeyen, testlerde kullanılan eşleniği. */
function installableMajor(required, list) {
  return pickInstallable(required, list || ADOPTIUM_FALLBACK);
}

function osName() {
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
}
function archName() {
  return process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'aarch64' : 'x32';
}

/** Download a JRE from Adoptium into <root>/java/<major>. */
async function install(major, onProgress = () => {}) {
  const extractZip = require('extract-zip');
  const dir = path.join(P.java(), `jre-${major}`);
  // Adoptium arşivi tek üst klasörle açılıyor; daha önce indirildiyse tekrar indirme
  let inner = [];
  try {
    inner = fs.readdirSync(dir);
  } catch {}
  for (const cand of [path.join(dir, 'bin', EXE), ...inner.map((d) => path.join(dir, d, 'bin', EXE))]) {
    if (!fs.existsSync(cand)) continue;
    const v = await version(cand);
    if (v && v.major === major) return v;
  }
  onProgress({ stage: 'Java sürümü sorgulanıyor', percent: 2 });
  const info = await net.getJson(
    `${ADOPTIUM}/assets/latest/${major}/hotspot?os=${osName()}&architecture=${archName()}&image_type=jre&vendor=eclipse`
  );
  const asset = Array.isArray(info) ? info[0] : null;
  if (!asset || !asset.binary || !asset.binary.package) throw new Error(`Java ${major} indirilemedi.`);
  const pkg = asset.binary.package;
  const archive = path.join(P.temp(), pkg.name);
  let received = 0;
  await net.download({ url: pkg.link, dest: archive, size: pkg.size, sha1: null }, (n) => {
    received += n;
    onProgress({
      stage: `Java ${major} indiriliyor`,
      percent: Math.min(85, Math.round((received / (pkg.size || 1)) * 85)),
    });
  });
  onProgress({ stage: `Java ${major} açılıyor`, percent: 90 });
  fs.mkdirSync(dir, { recursive: true });
  if (archive.endsWith('.zip')) {
    await extractZip(archive, { dir });
  } else {
    await new Promise((resolve, reject) => {
      execFile('tar', ['-xzf', archive, '-C', dir], (e) => (e ? reject(e) : resolve()));
    });
  }
  try {
    await fsp.unlink(archive);
  } catch {}
  // Adoptium archives contain a single top level folder
  let bin = path.join(dir, 'bin', EXE);
  if (!fs.existsSync(bin)) {
    for (const d of fs.readdirSync(dir)) {
      const cand = path.join(dir, d, 'bin', EXE);
      const candMac = path.join(dir, d, 'Contents', 'Home', 'bin', EXE);
      if (fs.existsSync(cand)) {
        bin = cand;
        break;
      }
      if (fs.existsSync(candMac)) {
        bin = candMac;
        break;
      }
    }
  }
  if (!fs.existsSync(bin)) throw new Error('Java arşivi açıldı ama çalıştırılabilir bulunamadı.');
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(bin, 0o755);
    } catch {}
  }
  scanCache = null;
  onProgress({ stage: `Java ${major} hazır`, percent: 100 });
  return await version(bin);
}

/**
 * Bu Minecraft sürümü için Java döndürür.
 *
 * Sıra: uyan elle seçilmiş Java → kurulu TAM sürüm → (otomatik indirme açıksa)
 * tam sürümü indir → kurulu daha yeni sürüm. Tam sürümü indirmeyi daha yeni
 * Java'ya tercih ediyoruz; eski Forge (1.17–1.20.x) Java 21+ ile çöküyordu.
 */
async function ensure(required, { manualPath, autoDownload = true } = {}, onProgress = () => {}) {
  // 1.17 Java 16 ister ama Java 16 JRE'si yok ve 17 sorunsuz çalışıyor
  const want = required === 16 ? 17 : required;
  if (manualPath && fs.existsSync(manualPath)) {
    const v = await version(manualPath);
    if (v && manualFits(v.major, required)) return v;
  }
  const exact = await pick(want, null, { allowHigher: false });
  if (exact) return exact;
  if (autoDownload) {
    const target = pickInstallable(want, await availableMajors());
    try {
      return await install(target, onProgress);
    } catch (e) {
      const fallback = await pick(required, null);
      if (fallback) return fallback;
      throw e;
    }
  }
  const any = await pick(required, null);
  if (any) return any;
  throw new Error(
    `Java ${required} bulunamadı. Ayarlar > Java bölümünden bir yol seçin veya otomatik indirmeyi açın.`
  );
}

/** javaw.exe next to java.exe (no console window on Windows) */
function windowless(javaPath) {
  if (process.platform !== 'win32') return javaPath;
  const w = path.join(path.dirname(javaPath), EXE_W);
  return fs.existsSync(w) ? w : javaPath;
}

function totalMemoryMb() {
  return Math.floor(os.totalmem() / 1024 / 1024);
}

module.exports = {
  scan,
  version,
  pick,
  chooseJava,
  manualFits,
  install,
  ensure,
  requiredMajor,
  installableMajor,
  availableMajors,
  ADOPTIUM_FALLBACK,
  windowless,
  totalMemoryMb,
  EXE,
};
