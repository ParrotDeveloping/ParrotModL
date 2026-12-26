/**
 * Launcher güncelleyicisi.
 *
 * GitHub'daki en son sürüme (Releases → latest) bakar. Yayında bizden yeni
 * bir sürüm ve ona ekli bir "...Setup...exe" dosyası varsa başlık çubuğunda
 * "Güncelle" düğmesi çıkar. Basılınca kurulum dosyası indirilir, sessiz
 * kurulum (/S) olarak başlatılır ve launcher kapanır; kurulum bitince
 * launcher yeniden açılır (--force-run).
 *
 * Yeni sürüm yayınlamak için: GitHub'da yeni bir release aç, etiketini
 * package.json'daki sürümle aynı yap (örn. v1.6.1) ve Setup .exe dosyasını
 * release'e ekle. Taslak (draft) ve ön sürüm (pre-release) olanlar sayılmaz.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const net = require('./net');

const REPO = 'ParrotDeveloping/ParrotModL';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;

/** "v1.6.0" / "1.6.0-beta" → [1,6,0] */
function parseVersion(v) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(v || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
}

/** a > b ise 1, eşitse 0, küçükse -1 */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

/** Release içindeki Windows kurulum dosyasını seçer. */
function pickInstaller(assets) {
  const exes = (assets || []).filter((a) => /\.exe$/i.test(a.name || ''));
  return exes.find((a) => /setup/i.test(a.name)) || exes[0] || null;
}

class Updater {
  constructor({ currentVersion, isPackaged, onState }) {
    this.current = currentVersion;
    this.isPackaged = isPackaged;
    this.onState = onState || (() => {});
    this.state = { status: 'idle', current: currentVersion };
    this.busy = false;
  }

  set(patch) {
    this.state = Object.assign({}, this.state, patch);
    this.onState(this.state);
    return this.state;
  }

  async check() {
    if (this.state.status === 'downloading' || this.state.status === 'installing') return this.state;
    this.set({ status: 'checking' });
    try {
      const rel = await net.getJson(LATEST, {
        headers: { Accept: 'application/vnd.github+json' },
        timeout: 15000,
      });
      const asset = pickInstaller(rel && rel.assets);
      const latest = String((rel && rel.tag_name) || '').replace(/^v/i, '');
      const newer = latest && compareVersions(latest, this.current) > 0;
      if (newer && asset) {
        return this.set({
          status: 'available',
          latest,
          notes: String(rel.body || '').slice(0, 4000),
          page: rel.html_url || `https://github.com/${REPO}/releases/latest`,
          asset: { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 },
          checkedAt: Date.now(),
          error: '',
        });
      }
      return this.set({ status: 'latest', latest: latest || this.current, checkedAt: Date.now(), error: '' });
    } catch (e) {
      // ağ yoksa ya da GitHub sınırı dolduysa sessizce sürümü göstermeye devam et
      return this.set({ status: 'error', error: e.message, checkedAt: Date.now() });
    }
  }

  /** Kurulum dosyasını indirir ve sessiz kurulumu başlatır. true dönerse uygulama kapanmalı. */
  async install() {
    const st = this.state;
    if (st.status !== 'available' || !st.asset) throw new Error('Yüklenecek bir güncelleme yok.');
    if (this.busy) return false;
    if (!this.isPackaged) throw new Error('Geliştirme sürümünde otomatik kurulum yapılmaz.');
    if (!/^https:\/\/github\.com\//i.test(st.asset.url)) throw new Error('Güncelleme adresi GitHub dışında.');
    this.busy = true;
    try {
      const dir = path.join(os.tmpdir(), 'ParrotModL-Update');
      fs.mkdirSync(dir, { recursive: true });
      const safeName = path.basename(st.asset.name).replace(/[^\w.\-]/g, '_');
      const dest = path.join(dir, safeName);
      try {
        fs.unlinkSync(dest);
      } catch {}
      const total = st.asset.size || 0;
      let got = 0;
      let lastPct = -1;
      this.set({ status: 'downloading', percent: 0 });
      await net.streamTo(st.asset.url, dest, (n) => {
        got += n;
        const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this.set({ percent: pct });
        }
      });
      const size = fs.statSync(dest).size;
      if (total && size !== total) throw new Error('İndirilen dosya eksik (' + size + '/' + total + ').');
      this.set({ status: 'installing', percent: 100 });
      // electron-updater ile aynı bayraklar: sessiz kur, bitince uygulamayı aç
      const child = spawn(dest, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch (e) {
      this.set({ status: 'available', error: e.message });
      throw e;
    } finally {
      this.busy = false;
    }
  }
}

/** Bir sürümün GitHub'daki yayın notu (güncelleme sonrası pencere için). */
async function releaseNotes(version) {
  const tag = 'v' + String(version).replace(/^v/i, '');
  const rel = await net.getJson(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: { Accept: 'application/vnd.github+json' },
    timeout: 15000,
  });
  return { version: tag.slice(1), notes: String(rel.body || '').slice(0, 20000), page: rel.html_url || '' };
}

module.exports = { releaseNotes, Updater, compareVersions, parseVersion, pickInstaller, REPO };
