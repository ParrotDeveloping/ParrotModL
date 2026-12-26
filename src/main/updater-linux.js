'use strict';
/**
 * Linux sürümünün güncelleyicisi. Windows'unkinden (updater.js) bilerek ayrı.
 *
 * İki uygulama aynı GitHub deposunu paylaşıyor ama birbirini görmüyor:
 *  - Windows: "releases/latest" adresine bakar ve .exe arar. Etiket: v1.7.2
 *  - Linux  : yalnız "linux-v..." etiketli sürümlere bakar ve .AppImage arar.
 *
 * Bu yüzden Linux sürümleri MUTLAKA "Latest" yapılmadan yayınlanmalı:
 *   gh release create linux-v1.7.3 ... --latest=false
 * "Latest" olursa Windows launcher'ları yeni sürüm göremez.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('./net');
const { Updater: BaseUpdater, compareVersions, parseVersion, REPO } = require('./updater');

const API = `https://api.github.com/repos/${REPO}/releases`;
const TAG_RE = /^linux-v(\d+\.\d+\.\d+)$/;
const HEADERS = { Accept: 'application/vnd.github+json' };

/** Sürüm listesinden en yeni Linux sürümünü seçer; Windows sürümlerini atlar. */
function pickLinuxRelease(releases, arch = process.arch) {
  let best = null;
  for (const r of releases || []) {
    if (!r || r.draft || r.prerelease) continue;
    const m = TAG_RE.exec(r.tag_name || '');
    if (!m) continue;
    const asset = pickAppImage(r.assets, arch);
    if (!asset) continue;
    if (!best || compareVersions(m[1], best.version) > 0) best = { version: m[1], release: r, asset };
  }
  return best;
}

function pickAppImage(assets, arch = process.arch) {
  const want = arch === 'arm64' ? /(arm64|aarch64)\.AppImage$/i : /x86_64\.AppImage$/i;
  return (assets || []).find((a) => want.test(a.name || '')) || null;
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

class Updater extends BaseUpdater {
  async check() {
    if (this.state.status === 'downloading' || this.state.status === 'installing') return this.state;
    this.set({ status: 'checking' });
    try {
      let found = null;
      // Windows sürümleri de aynı listede; araya çok girerse sonraki sayfalara da bak
      for (let page = 1; page <= 3 && !found; page++) {
        const list = await net.getJson(`${API}?per_page=100&page=${page}`, { headers: HEADERS, timeout: 15000 });
        found = pickLinuxRelease(list);
        if (!Array.isArray(list) || list.length < 100) break;
      }
      if (found && compareVersions(found.version, this.current) > 0) {
        return this.set({
          status: 'available',
          latest: found.version,
          notes: String(found.release.body || '').slice(0, 4000),
          page: found.release.html_url,
          asset: {
            name: found.asset.name,
            url: found.asset.browser_download_url,
            size: found.asset.size || 0,
            digest: found.asset.digest || '',
          },
          checkedAt: Date.now(),
          error: '',
        });
      }
      return this.set({ status: 'latest', latest: found ? found.version : this.current, checkedAt: Date.now(), error: '' });
    } catch (e) {
      return this.set({ status: 'error', error: e.message, checkedAt: Date.now() });
    }
  }

  /**
   * AppImage tek dosya: yenisi yanına indirilir, doğrulanır ve eskisinin yerine
   * konur. Çalışan dosyanın üstüne yazılmıyor, adı değiştiriliyor; açık olan
   * kopya bozulmaz. true dönerse uygulama kapanıp yenisiyle açılmalı.
   */
  async install() {
    const st = this.state;
    if (st.status !== 'available' || !st.asset) throw new Error('Yüklenecek bir güncelleme yok.');
    if (this.busy) return false;
    if (!this.isPackaged) throw new Error('Geliştirme sürümünde otomatik kurulum yapılmaz.');
    if (!st.asset.url.startsWith(`https://github.com/${REPO}/releases/download/linux-v`)) {
      throw new Error('Güncelleme adresi beklenen yerde değil.');
    }
    const { app, shell } = require('electron');
    const target = process.env.APPIMAGE;
    if (!target) {
      // tar.gz ile kullanılıyor: kendini değiştiremez, sayfayı aç
      await shell.openExternal(st.page);
      return false;
    }
    this.busy = true;
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.yeni`);
    try {
      try {
        fs.accessSync(path.dirname(target), fs.constants.W_OK);
      } catch {
        throw new Error(`AppImage'ın bulunduğu klasöre yazılamıyor: ${path.dirname(target)}`);
      }
      fs.rmSync(tmp, { force: true });
      const total = st.asset.size || 0;
      let got = 0;
      let last = -1;
      this.set({ status: 'downloading', percent: 0 });
      await net.streamTo(st.asset.url, tmp, (n) => {
        got += n;
        const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0;
        if (pct !== last) {
          last = pct;
          this.set({ percent: pct });
        }
      });
      const size = fs.statSync(tmp).size;
      if (total && size !== total) throw new Error(`İndirilen dosya eksik (${size}/${total}).`);
      const want = /^sha256:([0-9a-f]{64})$/i.exec(st.asset.digest || '');
      if (want && (await sha256File(tmp)) !== want[1].toLowerCase()) throw new Error('İndirilen dosya doğrulanamadı.');
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, target);
      this.set({ status: 'installing', percent: 100 });
      app.relaunch({ execPath: target, args: [] });
      return true;
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      this.set({ status: 'available', error: e.message });
      throw e;
    } finally {
      this.busy = false;
    }
  }
}

/** Linux sürümünün yayın notu. */
async function releaseNotes(version) {
  const v = String(version).replace(/^(linux-)?v/i, '');
  const rel = await net.getJson(`${API}/tags/${encodeURIComponent('linux-v' + v)}`, { headers: HEADERS, timeout: 15000 });
  return { version: v, notes: String(rel.body || '').slice(0, 20000), page: rel.html_url || '' };
}

module.exports = { Updater, releaseNotes, pickLinuxRelease, pickAppImage, compareVersions, parseVersion, REPO };
