'use strict';
/** Profile (instance) management: CRUD, content install, import/export. */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const net = require('./net');
const P = require('./paths');
const content = require('./api/content');
const modrinth = require('./api/modrinth');
const curseforge = require('./api/curseforge');

/** Klasör taramasında listeye alınan dosyalar: [tür, klasör, uzantı] */
const DISK_SCAN = [
  ['mod', 'mods', /\.jar$/i],
  ['resourcepack', 'resourcepacks', /\.zip$/i],
  ['shader', 'shaderpacks', /\.(zip|hshader)$/i],
  ['mod', 'horizon-mods', /\.hmod$/i], // Horizon içerik modları
  ['datapack', 'datapacks', /\.zip$/i],
];

const CONTENT_DIRS = {
  mod: 'mods',
  modpack: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  datapack: 'datapacks',
  world: 'saves',
};

/**
 * ParrotModL'ün kendi paket biçimi (.pmlpack).
 *
 * .mrpack yalnızca "hangi dosya nereden inecek" bilgisini taşır; profil simgesi,
 * bellek ayarı, mod kimlikleri ve devre dışı bırakılmış modlar kaybolur. .pmlpack
 * bunların hepsini taşıdığı için ParrotModL'den ParrotModL'e aktarım birebir olur.
 * Dosya aslında bir zip: kökünde parrotmodl.pack.json, yanında icon.png ve
 * overrides/ klasörü bulunur.
 */
const PMLPACK_EXT = 'pmlpack';
const PMLPACK_MANIFEST = 'parrotmodl.pack.json';
const PMLPACK_FORMAT_VERSION = 1;

function slug(s) {
  return (
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'profil'
  );
}

class Profiles {
  constructor(store) {
    this.store = store;
  }

  list() {
    return this.store.profiles.map((p) => this.view(p));
  }

  view(p) {
    const dir = path.join(P.instances(), p.id);
    return {
      ...p,
      dir,
      modCount: (p.content || []).filter((c) => c.type === 'mod').length,
      totalContent: (p.content || []).length,
    };
  }

  get(id) {
    return this.store.profiles.find((p) => p.id === id) || null;
  }

  require(id) {
    const p = this.get(id);
    if (!p) throw new Error('Profil bulunamadı.');
    return p;
  }

  create(data) {
    const name = String(data.name || '').trim();
    if (!name) throw new Error('Profil adı gerekli.');
    if (!data.mcVersion) throw new Error('Minecraft sürümü seçin.');
    let id = slug(name);
    let n = 1;
    while (this.store.profiles.some((p) => p.id === id)) id = slug(name) + '-' + ++n;

    const profile = {
      id,
      name,
      mcVersion: data.mcVersion,
      loader: data.loader || 'vanilla',
      loaderVersion: data.loaderVersion || '',
      icon: data.icon || '',
      group: data.group || '',
      created: Date.now(),
      lastPlayed: 0,
      playTime: 0,
      memoryMb: data.memoryMb || null,
      jvmArgs: data.jvmArgs || '',
      width: data.width || null,
      height: data.height || null,
      fullscreen: data.fullscreen ?? null,
      content: [],
      source: data.source || 'manual',
      packInfo: data.packInfo || null,
    };
    P.instance(id);
    for (const d of ['mods', 'resourcepacks', 'shaderpacks', 'config', 'screenshots', 'saves']) {
      fs.mkdirSync(path.join(P.instance(id), d), { recursive: true });
    }
    if (data.iconData) profile.icon = this.saveIcon(id, data.iconData);
    this.store.profiles.unshift(profile);
    this.store.saveProfiles();
    return this.view(profile);
  }

  saveIcon(profileId, dataUrl) {
    try {
      const buf = Buffer.from(String(dataUrl).split(',').pop(), 'base64');
      const file = `${profileId}-${Date.now()}.png`;
      fs.writeFileSync(path.join(P.icons(), file), buf);
      return 'local:' + file;
    } catch {
      return '';
    }
  }

  iconDataUrl(icon) {
    if (!icon) return '';
    if (!icon.startsWith('local:')) return icon;
    try {
      const buf = fs.readFileSync(path.join(P.icons(), icon.slice(6)));
      return 'data:image/png;base64,' + buf.toString('base64');
    } catch {
      return '';
    }
  }

  update(id, patch) {
    const p = this.require(id);
    const allowed = [
      'name',
      'icon',
      'group',
      'memoryMb',
      'jvmArgs',
      'width',
      'height',
      'fullscreen',
      'loaderVersion',
      'quickPlayServer',
    ];
    for (const k of allowed) if (patch[k] !== undefined) p[k] = patch[k];
    if (patch.iconData) p.icon = this.saveIcon(id, patch.iconData);
    this.store.saveProfiles();
    return this.view(p);
  }

  async remove(id, deleteFiles = true) {
    const p = this.require(id);
    this.store.profiles = this.store.profiles.filter((x) => x.id !== id);
    this.store.saveProfiles();
    if (deleteFiles) {
      try {
        await fsp.rm(path.join(P.instances(), p.id), { recursive: true, force: true });
      } catch {}
    }
    return this.list();
  }

  async duplicate(id, newName) {
    const src = this.require(id);
    const copy = this.create({
      name: newName || src.name + ' kopya',
      mcVersion: src.mcVersion,
      loader: src.loader,
      loaderVersion: src.loaderVersion,
      icon: src.icon,
      group: src.group,
      memoryMb: src.memoryMb,
      jvmArgs: src.jvmArgs,
    });
    await fsp.cp(path.join(P.instances(), src.id), path.join(P.instances(), copy.id), {
      recursive: true,
      force: true,
    });
    const target = this.require(copy.id);
    target.content = JSON.parse(JSON.stringify(src.content || []));
    this.store.saveProfiles();
    return this.view(target);
  }

  /**
   * Profili başka bir Minecraft sürümünde yeniden kurar ("Versiyon Değiştir").
   * Eski profile dokunulmaz: ayarlar, dünyalar ve dosyalar yeni bir profile
   * kopyalanır, modlar yeni sürüme uyan sürümleriyle (bağımlılıklarıyla) yeniden
   * indirilir. Olmayanlar profil klasöründeki version-change.log dosyasına
   * yazılır ve özet olarak döner.
   */
  async changeVersion(id, { mcVersion, loaderVersion, name }, onProgress = () => {}) {
    const src = this.require(id);
    if (!mcVersion) throw new Error('Minecraft sürümü seçilmedi.');
    if (src.loader !== 'vanilla' && !loaderVersion) throw new Error('Loader sürümü seçilmedi.');
    onProgress({ stage: 'Profil kopyalanıyor', percent: 2 });
    const copy = this.create({
      name: name || `${src.name} ${mcVersion}`,
      mcVersion,
      loader: src.loader,
      loaderVersion: src.loader === 'vanilla' ? '' : loaderVersion,
      icon: src.icon,
      group: src.group,
      memoryMb: src.memoryMb,
      jvmArgs: src.jvmArgs,
      width: src.width,
      height: src.height,
      fullscreen: src.fullscreen,
    });
    onProgress({ profileId: copy.id });
    const from = P.instance(src.id);
    const to = P.instance(copy.id);
    // Modlar hariç her şey kopyalanır: ayarlar, dünyalar, config, ekran
    // görüntüleri, kaynak paketleri ve shader'lar (elle eklenmiş olsalar bile).
    // Modlar yeni sürüme uyan sürümleriyle yeniden indirilir.
    const modFiles = new Set((src.content || []).filter((c) => (c.type || 'mod') === 'mod').map((c) => c.file).filter(Boolean));
    await fsp.cp(from, to, {
      recursive: true,
      force: true,
      filter: (p) => {
        // Electron'da cp yolları uzun yol önekiyle veriyor; karşılaştırmadan önce at
        const rel = path.relative(from, String(p).replace(/^\\\\\?\\/, '')).split(path.sep).join('/');
        if (!rel) return true;
        if (rel === 'logs' || rel.startsWith('logs/') || rel === 'crash-reports' || rel.startsWith('crash-reports/')) return false;
        if (rel.startsWith('mods/')) return false;
        const base = rel.replace(/\.disabled$/, '');
        return !modFiles.has(base);
      },
    });
    const target = this.require(copy.id);
    // mod dışı içeriklerin kayıtları da dosyalarıyla birlikte taşınır
    target.content = JSON.parse(JSON.stringify((src.content || []).filter((c) => (c.type || 'mod') !== 'mod' && c.file && !modFiles.has(c.file))));
    this.store.saveProfiles();

    const items = (src.content || []).filter((c) => (c.type || 'mod') === 'mod' && (!c.isDependency || !c.projectId));
    const ok = [];
    const failed = [];
    const log = [
      `ParrotModL sürüm değiştirme günlüğü`,
      `Kaynak profil : ${src.name} (${src.loader} ${src.mcVersion}${src.loaderVersion ? ' / ' + src.loaderVersion : ''})`,
      `Yeni profil   : ${copy.name} (${copy.loader} ${mcVersion}${copy.loaderVersion ? ' / ' + copy.loaderVersion : ''})`,
      `Tarih         : ${new Date().toLocaleString('tr-TR')}`,
      '',
    ];
    let n = 0;
    for (const c of items) {
      n++;
      onProgress({ stage: `${c.name} (${n}/${items.length})`, percent: 5 + (n / Math.max(1, items.length)) * 90 });
      if (!c.projectId || !c.source || c.source === 'unknown') {
        failed.push({ name: c.name, reason: 'Kaynağı bilinmiyor (elle eklenmiş dosya); yeni sürümü elle eklemelisin.' });
        continue;
      }
      // zaten bağımlılık olarak geldiyse tekrar kurma
      if (target.content.some((x) => x.projectId === c.projectId && x.source === c.source)) {
        ok.push({ name: c.name, version: '', note: 'bağımlılık olarak kuruldu' });
        continue;
      }
      try {
        const r = await this.installContent(copy.id, { source: c.source, projectId: c.projectId, type: c.type || 'mod' });
        const main = r.installed[0];
        if (c.disabled && main) {
          const abs = path.join(to, main.file);
          try {
            fs.renameSync(abs, abs + '.disabled');
            main.disabled = true;
          } catch {}
        }
        ok.push({ name: c.name, version: main ? main.versionNumber : '', deps: r.installed.slice(1).map((d) => d.name) });
        for (const m of r.missing || []) failed.push({ name: `${c.name} → ${m.name || m.projectId || 'bağımlılık'}`, reason: 'Gerekli bağımlılığın bu sürüme uygun dosyası yok.' });
      } catch (e) {
        // CurseForge'da yoksa aynı adlı Modrinth projesini dene
        let alt = null;
        if (c.source === 'curseforge') {
          try {
            const res = await modrinth.search({ query: c.name.replace(/\s*\(indirilemedi\)$/, ''), type: c.type || 'mod', limit: 5 });
            // "Just Enough Items (JEI)" ile "Just Enough Items" aynı proje sayılsın
            const norm = (x) => String(x || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]/g, '');
            const hit = (res.hits || []).find((h) => norm(h.title) === norm(c.name));
            if (hit) {
              const r2 = await this.installContent(copy.id, { source: 'modrinth', projectId: hit.id, type: c.type || 'mod' });
              alt = r2.installed[0];
            }
          } catch {}
        }
        if (alt) ok.push({ name: c.name, version: alt.versionNumber, note: "Modrinth'ten" });
        else failed.push({ name: c.name, reason: e.message.split('\n')[0] });
      }
    }
    this.store.saveProfiles();

    log.push(`KURULANLAR (${ok.length})`);
    for (const o of ok) {
      log.push(`  + ${o.name}${o.version ? '  ' + o.version : ''}${o.note ? '  (' + o.note + ')' : ''}${o.deps && o.deps.length ? '  [bağımlılıklar: ' + o.deps.join(', ') + ']' : ''}`);
    }
    log.push('', `KURULAMAYANLAR (${failed.length})`);
    for (const f of failed) log.push(`  - ${f.name}: ${f.reason}`);
    const logFile = path.join(to, 'version-change.log');
    try {
      fs.writeFileSync(logFile, log.join('\r\n') + '\r\n');
    } catch {}
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return { profile: this.view(this.require(copy.id)), ok, failed, logFile };
  }

  markPlayed(id) {
    const p = this.get(id);
    if (!p) return;
    p.lastPlayed = Date.now();
    this.store.saveProfiles();
  }

  addPlayTime(id, seconds) {
    const p = this.get(id);
    if (!p) return;
    p.playTime = (p.playTime || 0) + Math.max(0, Math.round(seconds));
    this.store.saveProfiles();
  }

  // ---------------------------------------------------------------- content

  contentDir(profile, type) {
    return path.join(P.instance(profile.id), CONTENT_DIRS[type] || 'mods');
  }

  /**
   * Check whether a project version fits a profile.
   * @returns {{ok:boolean,reason?:string}}
   */
  compatibility(profile, version, type = 'mod') {
    if (!version) return { ok: false, reason: 'Sürüm bulunamadı.' };
    const gv = version.gameVersions || [];
    if (gv.length && !gv.includes(profile.mcVersion)) {
      return { ok: false, reason: `Bu dosya ${profile.mcVersion} sürümünü desteklemiyor (${gv.slice(0, 4).join(', ')}).` };
    }
    if (type === 'mod') {
      const ls = (version.loaders || []).map((l) => l.toLowerCase());
      if (ls.length && !ls.includes(profile.loader)) {
        // Quilt can load Fabric mods
        if (!(profile.loader === 'quilt' && ls.includes('fabric'))) {
          return { ok: false, reason: `Bu dosya ${profile.loader} için değil (${ls.join(', ')}).` };
        }
      }
      if (profile.loader === 'vanilla') {
        return { ok: false, reason: 'Vanilla profile mod kurulamaz. Fabric/Forge/Quilt/NeoForge profili kullanın.' };
      }
    }
    return { ok: true };
  }

  /**
   * Install a project version (plus required dependencies) into a profile.
   */
  async installContent(profileId, { source, projectId, versionId, type = 'mod', withDependencies = true }, onProgress = () => {}) {
    const profile = this.require(profileId);
    const api = content.provider(source);
    const loader = profile.loader === 'vanilla' ? null : profile.loader;

    onProgress({ stage: 'Sürüm seçiliyor', percent: 5 });
    let version;
    if (versionId) {
      version = source === 'modrinth' ? await modrinth.getVersion(versionId) : await curseforge.getVersion(versionId, projectId);
    } else {
      version = await api.bestVersion(projectId, {
        loader: type === 'mod' ? loader : null,
        gameVersion: profile.mcVersion,
      });
    }
    if (!version) throw new Error(`Bu profile uygun sürüm bulunamadı (${profile.mcVersion} / ${profile.loader}).`);

    const compat = this.compatibility(profile, version, type);
    if (!compat.ok) throw new Error(compat.reason);
    if (!version.file || !version.file.url) {
      throw new Error('Bu dosya doğrudan indirilemiyor (yazar üçüncü taraf indirmeyi kapatmış). Proje sayfasından indirin.');
    }

    let deps = [];
    let missing = [];
    if (withDependencies && type === 'mod') {
      onProgress({ stage: 'Bağımlılıklar çözümleniyor', percent: 15 });
      const res = await content.resolveWithDependencies(source, version, {
        loader,
        gameVersion: profile.mcVersion,
      });
      deps = res.deps;
      missing = res.missing;
    }

    let project = null;
    try {
      project = await api.getProject(projectId || version.projectId);
    } catch {}

    let targets = [{ version, project, type }, ...deps.map((d) => ({ version: d.version, project: d.project, type: 'mod' }))];
    const dir = this.contentDir(profile, type);
    fs.mkdirSync(dir, { recursive: true });

    /**
     * Aynı mod farklı kaynaktan bir kez daha inmesin.
     *
     * Modrinth ve CurseForge'un proje kimlikleri ortak değil; Modrinth'ten
     * kurulmuş bir kütüphane, başka bir modun CurseForge bağımlılığı olarak
     * gelince ikinci kez indiriliyor ve oyun aynı modu iki kez yükleyip
     * çöküyordu. Dosya adı, hash ve sadeleştirilmiş proje adıyla eşleştirip
     * zaten duran bağımlılıkları atlıyoruz.
     */
    const already = (cand) => skipIfInstalled(profile, cand);
    const skipped = [];
    targets = targets.filter((t, idx) => {
      if (idx === 0) return true; // kök isteği kullanıcının kendi seçimi
      const dup = already(t);
      if (dup) skipped.push(dup);
      return !dup;
    });

    const installed = [];
    let i = 0;
    for (const t of targets) {
      i++;
      const pct = 25 + (i / targets.length) * 70;
      const fname = t.version.file.name || `${t.version.id}.jar`;
      onProgress({ stage: `İndiriliyor: ${fname}`, percent: pct });
      const destDir = t === targets[0] ? dir : this.contentDir(profile, 'mod');
      const dest = path.join(destDir, sanitize(fname));
      await net.download({
        url: t.version.file.url,
        dest,
        sha1: t.version.file.sha1 || null,
        size: t.version.file.size || null,
      });
      const entry = {
        uid: crypto.randomBytes(6).toString('hex'),
        source,
        type: t.type,
        projectId: String(t.version.projectId || (t.project && t.project.id) || ''),
        versionId: String(t.version.id),
        name: (t.project && t.project.title) || t.version.name,
        icon: (t.project && t.project.icon) || '',
        fileName: path.basename(dest),
        file: path.relative(P.instance(profile.id), dest).split(path.sep).join('/'),
        versionNumber: t.version.versionNumber,
        size: t.version.file.size || 0,
        sha1: t.version.file.sha1 || null,
        url: t.version.file.url,
        disabled: false,
        installedAt: Date.now(),
        isDependency: t !== targets[0],
      };
      profile.content = (profile.content || []).filter(
        (c) =>
          !(c.projectId === entry.projectId && c.source === entry.source && c.type === entry.type) &&
          c.file !== entry.file // klasör eşitlemesi dosyayı önceden kaydetmiş olabilir
      );
      profile.content.push(entry);
      installed.push(entry);
    }

    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return { installed, missing, skipped };
  }

  /** Download a single file to an arbitrary folder (Discover -> "dosya olarak indir"). */
  async downloadToFolder({ source, projectId, versionId, gameVersion, loader, targetDir }, onProgress = () => {}) {
    const api = content.provider(source);
    let version;
    if (versionId) {
      version = source === 'modrinth' ? await modrinth.getVersion(versionId) : await curseforge.getVersion(versionId, projectId);
    } else {
      version = await api.bestVersion(projectId, { loader, gameVersion });
    }
    if (!version || !version.file || !version.file.url) throw new Error('İndirilebilir dosya bulunamadı.');
    const dest = path.join(targetDir, sanitize(version.file.name));
    let got = 0;
    await net.download({ url: version.file.url, dest, sha1: version.file.sha1, size: version.file.size }, (n) => {
      got += n;
      onProgress({ stage: version.file.name, percent: version.file.size ? (got / version.file.size) * 100 : 50 });
    });
    return { path: dest, name: version.file.name };
  }

  /**
   * İçerik listesini profil klasörüyle eşitler. Liste dosya gezgininin
   * aynası olmalı: klasörden elle silinen dosyanın kaydı düşer, elle atılan
   * .jar / .zip listeye eklenir, elle ".disabled" eklenip çıkarılanlar
   * da doğru durumda görünür.
   */
  syncContentWithDisk(p) {
    const dir = P.instance(p.id);
    const keep = [];
    const known = new Set();
    let changed = false;
    for (const c of p.content || []) {
      let abs = null;
      try {
        abs = safeJoin(dir, c.file);
      } catch {
        keep.push(c);
        continue;
      }
      const on = fs.existsSync(abs);
      const off = fs.existsSync(abs + '.disabled');
      // indirilemeyen kayıtlar hata bilgisini göstermek için kalıyor
      if (!on && !off && !c.failed) {
        changed = true;
        continue;
      }
      if (on && c.disabled && !off) {
        c.disabled = false;
        changed = true;
      } else if (!on && off && !c.disabled) {
        c.disabled = true;
        changed = true;
      }
      known.add(String(c.file).split('\\').join('/').toLowerCase());
      keep.push(c);
    }
    for (const [type, sub, re] of DISK_SCAN) {
      let entries = [];
      try {
        entries = fs.readdirSync(path.join(dir, sub), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of entries) {
        if (!d.isFile()) continue;
        const disabled = /\.disabled$/i.test(d.name);
        const base = disabled ? d.name.slice(0, -'.disabled'.length) : d.name;
        if (!re.test(base)) continue;
        const rel = sub + '/' + base;
        if (known.has(rel.toLowerCase())) continue;
        known.add(rel.toLowerCase());
        let size = 0;
        try {
          size = fs.statSync(path.join(dir, sub, d.name)).size;
        } catch {}
        keep.push(makeContentEntry({ type, name: base.replace(/\.(jar|zip)$/i, ''), size, disabled }, rel));
        changed = true;
      }
    }
    if (changed) {
      p.content = keep;
      this.store.saveProfiles();
    }
    return changed;
  }

  /**
   * Elle eklenmiş, kimliği bilinmeyen dosyaları hash ile tanır (ad + simge).
   * Her dosya bir kez sorulur; tanınamayanlar her açılışta yeniden sorulmaz.
   * @returns {Array|null} değişiklik olduysa yeni liste
   */
  async identifyContent(profileId) {
    const p = this.require(profileId);
    this.syncContentWithDisk(p);
    const todo = (p.content || []).filter((c) => !c.projectId && !c.lookedUp && !c.failed);
    // eski sürümlerde kurulan CurseForge içeriklerinin simgesi/adı eksik kalmıştı
    const noInfo = (p.content || []).filter((c) => c.projectId && !c.icon && !c.infoTried);
    if (!todo.length && noInfo.length) {
      await this.fillProjectInfo(noInfo);
      this.store.saveProfiles();
      return this.listContent(profileId);
    }
    if (!todo.length) return null;
    try {
      await this.matchContent(P.instance(p.id), todo);
    } catch {}
    for (const c of todo) c.lookedUp = true;
    this.store.saveProfiles();
    return this.listContent(profileId);
  }

  listContent(profileId) {
    const p = this.require(profileId);
    this.syncContentWithDisk(p);
    const dir = P.instance(p.id);
    return (p.content || []).map((c) => {
      let active = null;
      try {
        active = safeJoin(dir, c.file);
      } catch {
        return { ...c, exists: false, unsafe: true };
      }
      return {
        ...c,
        exists: fs.existsSync(active) || fs.existsSync(active + '.disabled'),
      };
    });
  }

  toggleContent(profileId, uid) {
    const p = this.require(profileId);
    const c = (p.content || []).find((x) => x.uid === uid);
    if (!c) throw new Error('İçerik bulunamadı.');
    const dir = P.instance(p.id);
    // Eski sürümle kurulmuş profillerde bu alan profil dışına işaret edebilir.
    const active = safeJoin(dir, c.file);
    const disabled = active + '.disabled';
    try {
      if (c.disabled && fs.existsSync(disabled)) fs.renameSync(disabled, active);
      else if (!c.disabled && fs.existsSync(active)) fs.renameSync(active, disabled);
    } catch (e) {
      throw new Error('Dosya durumu değiştirilemedi: ' + e.message);
    }
    c.disabled = !c.disabled;
    this.store.saveProfiles();
    return this.listContent(profileId);
  }

  removeContent(profileId, uid) {
    const p = this.require(profileId);
    const c = (p.content || []).find((x) => x.uid === uid);
    if (!c) throw new Error('İçerik bulunamadı.');
    const dir = P.instance(p.id);
    let active = null;
    try {
      active = safeJoin(dir, c.file); // profil dışındaki bir dosya asla silinmemeli
    } catch {
      active = null;
    }
    for (const f of active ? [active, active + '.disabled'] : []) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
    p.content = p.content.filter((x) => x.uid !== uid);
    this.store.saveProfiles();
    return this.listContent(profileId);
  }

  /** Check every installed mod for a newer version. */
  async checkUpdates(profileId) {
    const p = this.require(profileId);
    /**
     * Eskiden her mod sirayla sorgulaniyordu; 88 modlu bir profilde bu
     * dakikalarca suruyordu. Ayni anda 10 istek yapiyoruz ve kaynagi
     * olmayan kayitlari hic sormuyoruz.
     */
    const list = (p.content || []).filter((c) => c.projectId && c.source && c.source !== 'unknown');
    const out = [];
    const tasks = list.map((c) => async () => {
      try {
        const api = content.provider(c.source);
        const v = await api.bestVersion(c.projectId, {
          loader: c.type === 'mod' && p.loader !== 'vanilla' ? p.loader : null,
          gameVersion: p.mcVersion,
        });
        if (v && String(v.id) !== String(c.versionId)) {
          out.push({ uid: c.uid, name: c.name, current: c.versionNumber, latest: v.versionNumber, versionId: v.id });
        }
      } catch {}
    });
    await net.pool(tasks, 10);
    return out;
  }

  async updateContent(profileId, uid, versionId) {
    const p = this.require(profileId);
    const c = (p.content || []).find((x) => x.uid === uid);
    if (!c) throw new Error('İçerik bulunamadı.');
    this.removeContent(profileId, uid);
    return this.installContent(profileId, {
      source: c.source,
      projectId: c.projectId,
      versionId,
      type: c.type,
      withDependencies: true,
    });
  }

  // ----------------------------------------------------------- import/export

  /**
   * Profili paket olarak dışa aktarır.
   *
   * format = 'pmlpack' → ParrotModL'ün kendi biçimi (.pmlpack). Simge, profil
   *   ayarları, mod kimlikleri ve etkin/devre dışı durumu dahil her şey korunur.
   * format = 'mrpack'  → Modrinth biçimi (.mrpack). Diğer launcher'lar da açar
   *   ama ParrotModL'e özel alanlar taşınmaz.
   */
  async exportPack(profileId, options = {}) {
    if ((options.format || 'pmlpack') === 'pmlpack') return this.exportPmlpack(profileId, options);
    return this.exportMrpack(profileId, options);
  }

  /** ParrotModL'ün kendi paket biçimi: profilin tamamını birebir taşır. */
  async exportPmlpack(
    profileId,
    { destFile, includeConfigs = true, includeSaves = false, version = '1.0.0', author = '', summary = '', extraOverrides = [] } = {}
  ) {
    const p = this.require(profileId);
    const dir = P.instance(p.id);
    const zip = new AdmZip();

    /**
     * İki tür içerik var: uzaktan indirilebilenler (paket küçük kalsın diye
     * sadece adresi yazılır) ve elle eklenmiş dosyalar (pakete gömülür).
     */
    const embedded = new Set();
    const content = [];
    for (const c of p.content || []) {
      let rel = null;
      try {
        rel = path.relative(dir, safeJoin(dir, c.file)).split(path.sep).join('/');
      } catch {
        continue; // güvenli olmayan kayıt paketlenmez
      }
      const entry = {
        source: c.source || 'unknown',
        type: c.type || 'mod',
        projectId: c.projectId || '',
        versionId: c.versionId || '',
        name: c.name || path.basename(rel),
        icon: c.icon || '',
        fileName: c.fileName || path.basename(rel),
        file: rel,
        versionNumber: c.versionNumber || '',
        size: c.size || 0,
        sha1: c.sha1 || null,
        url: c.url || '',
        disabled: !!c.disabled,
        isDependency: !!c.isDependency,
      };
      // İndirilebilir değilse dosyanın kendisi pakete konur.
      let downloadable = false;
      if (entry.url) {
        try {
          checkDownloadUrl(entry.url);
          downloadable = true;
        } catch {}
      }
      entry.embedded = !downloadable;
      if (!downloadable) embedded.add(rel);
      content.push(entry);
    }

    const overrides = [];
    const addDir = (rel) => {
      const abs = path.join(dir, rel);
      if (!fs.existsSync(abs)) return;
      addFolderToZip(zip, abs, 'overrides/' + rel);
      overrides.push(rel);
    };
    if (includeConfigs) {
      addDir('config');
      addDir('options.txt');
    }
    if (includeSaves) addDir('saves');
    for (const rel of extraOverrides) addDir(rel);
    for (const rel of embedded) {
      const abs = path.join(dir, rel);
      // devre dışı bırakılmış dosyalar diskte .disabled ekiyle duruyor
      const src = fs.existsSync(abs) ? abs : fs.existsSync(abs + '.disabled') ? abs + '.disabled' : null;
      if (src) zip.addLocalFile(src, 'overrides/' + path.dirname(rel), path.basename(rel));
    }

    const iconData = this.iconDataUrl(p.icon) || '';
    if (iconData) {
      try {
        zip.addFile('icon.png', Buffer.from(iconData.split(',').pop(), 'base64'));
      } catch {}
    }

    const manifest = {
      format: 'pmlpack',
      formatVersion: PMLPACK_FORMAT_VERSION,
      generator: 'ParrotModL',
      created: Date.now(),
      name: p.name,
      version: String(version || '1.0.0'),
      author: String(author || ''),
      summary: String(summary || `${p.mcVersion} · ${p.loader}`),
      minecraft: {
        version: p.mcVersion,
        loader: p.loader || 'vanilla',
        loaderVersion: p.loaderVersion || '',
      },
      settings: {
        memoryMb: p.memoryMb ?? null,
        jvmArgs: p.jvmArgs || '',
        width: p.width ?? null,
        height: p.height ?? null,
        fullscreen: p.fullscreen ?? null,
        quickPlayServer: p.quickPlayServer || '',
        group: p.group || '',
      },
      hasIcon: !!iconData,
      overrides,
      content,
    };
    zip.addFile(PMLPACK_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

    zip.writeZip(destFile);
    return {
      path: destFile,
      format: 'pmlpack',
      files: content.filter((c) => !c.embedded).length,
      overrides: embedded.size,
    };
  }

  /** Export a profile as a .mrpack (Modrinth modpack format). */
  async exportMrpack(profileId, { destFile, includeConfigs = true, includeSaves = false, version = '1.0.0', extraOverrides = [] } = {}) {
    const p = this.require(profileId);
    const dir = P.instance(p.id);
    const zip = new AdmZip();

    const files = [];
    const embedded = new Set();
    for (const c of p.content || []) {
      if (c.disabled) continue;
      if (c.url && c.sha1) {
        files.push({
          path: c.file,
          hashes: { sha1: c.sha1 },
          env: { client: 'required', server: 'required' },
          downloads: [c.url],
          fileSize: c.size || 0,
        });
      } else {
        embedded.add(c.file);
      }
    }

    const deps = { minecraft: p.mcVersion };
    if (p.loader === 'fabric') deps['fabric-loader'] = p.loaderVersion;
    if (p.loader === 'quilt') deps['quilt-loader'] = p.loaderVersion;
    if (p.loader === 'forge') deps.forge = String(p.loaderVersion).replace(p.mcVersion + '-', '');
    if (p.loader === 'neoforge') deps.neoforge = p.loaderVersion;

    const index = {
      formatVersion: 1,
      game: 'minecraft',
      versionId: version,
      name: p.name,
      summary: `ParrotModL ile dışa aktarıldı - ${p.mcVersion} ${p.loader}`,
      files,
      dependencies: deps,
    };
    zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf8'));

    // ParrotModL specific metadata so re-import keeps icon/settings
    zip.addFile(
      'parrotmodl.json',
      Buffer.from(
        JSON.stringify(
          {
            name: p.name,
            mcVersion: p.mcVersion,
            loader: p.loader,
            loaderVersion: p.loaderVersion,
            memoryMb: p.memoryMb,
            jvmArgs: p.jvmArgs,
            group: p.group,
            content: p.content,
            iconData: this.iconDataUrl(p.icon) || '',
          },
          null,
          2
        ),
        'utf8'
      )
    );

    const addDir = (rel) => {
      const abs = path.join(dir, rel);
      if (!fs.existsSync(abs)) return;
      addFolderToZip(zip, abs, 'overrides/' + rel);
    };
    if (includeConfigs) {
      addDir('config');
      addDir('options.txt');
    }
    if (includeSaves) addDir('saves');
    for (const rel of extraOverrides) addDir(rel);
    for (const rel of embedded) {
      const abs = path.join(dir, rel);
      if (fs.existsSync(abs)) zip.addLocalFile(abs, 'overrides/' + path.dirname(rel));
    }
    // options.txt is a file not a dir
    zip.writeZip(destFile);
    return { path: destFile, format: 'mrpack', files: files.length, overrides: embedded.size };
  }

  /**
   * Paketi içe aktarır. Uzantıya değil içeriğe bakılır, çünkü üç biçim de zip:
   *   parrotmodl.pack.json → ParrotModL paketi (.pmlpack)
   *   modrinth.index.json  → Modrinth paketi (.mrpack)
   *   manifest.json        → CurseForge paketi (.zip)
   */
  async importPack(zipPath, { name } = {}, onProgress = () => {}) {
    onProgress({ stage: 'Paket okunuyor', percent: 3 });
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries();
    const byName = (n) => entries.find((e) => e.entryName.replace(/\\/g, '/') === n);

    const pmlManifest = byName(PMLPACK_MANIFEST);
    const mrIndex = byName('modrinth.index.json');
    const cfManifest = byName('manifest.json');
    if (pmlManifest) return this.importPmlpack(zip, pmlManifest, { name }, onProgress);
    if (mrIndex) return this.importMrpack(zip, mrIndex, { name }, onProgress);
    if (cfManifest) return this.importCursePack(zip, cfManifest, { name }, onProgress);
    throw new Error('Desteklenmeyen paket. .pmlpack, .mrpack veya CurseForge .zip bekleniyor.');
  }

  /** ParrotModL paketini (.pmlpack) profile geri çevirir. */
  async importPmlpack(zip, manifestEntry, { name }, onProgress) {
    let manifest;
    try {
      manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
    } catch {
      throw new Error('Paket bilgisi okunamadı (bozuk ' + PMLPACK_MANIFEST + ').');
    }
    if (manifest.format !== 'pmlpack') throw new Error('Bu bir ParrotModL paketi değil.');
    if (Number(manifest.formatVersion) > PMLPACK_FORMAT_VERSION) {
      throw new Error(
        `Paket daha yeni bir ParrotModL sürümüyle oluşturulmuş (biçim ${manifest.formatVersion}). Launcher'ı güncelleyin.`
      );
    }
    const mc = manifest.minecraft || {};
    if (!mc.version) throw new Error('Pakette Minecraft sürümü yazmıyor.');
    const set = manifest.settings || {};

    let iconData;
    const iconEntry = zip.getEntries().find((e) => e.entryName.replace(/\\/g, '/') === 'icon.png');
    if (iconEntry) {
      try {
        iconData = 'data:image/png;base64,' + iconEntry.getData().toString('base64');
      } catch {}
    }

    onProgress({ stage: 'Profil oluşturuluyor', percent: 8 });
    const profile = this.create({
      name: name || manifest.name || 'İçe aktarılan paket',
      mcVersion: mc.version,
      loader: mc.loader || 'vanilla',
      loaderVersion: mc.loaderVersion || '',
      iconData,
      memoryMb: set.memoryMb ?? null,
      jvmArgs: set.jvmArgs || '',
      width: set.width ?? null,
      height: set.height ?? null,
      fullscreen: set.fullscreen ?? null,
      group: set.group || '',
      source: 'import',
      packInfo: {
        format: 'pmlpack',
        version: manifest.version,
        name: manifest.name,
        author: manifest.author || '',
        summary: manifest.summary || '',
      },
    });
    /* Profil artık veritabanında; kitaplık yenilenirse hem hayalet kart hem
     * gerçek kart görünmesin diye kimliği hemen bildiriyoruz. */
    onProgress({ profileId: profile.id });
    const dir = P.instance(profile.id);
    const p = this.require(profile.id);
    if (set.quickPlayServer) p.quickPlayServer = set.quickPlayServer;

    onProgress({ stage: 'Ek dosyalar açılıyor', percent: 14 });
    extractOverrides(zip, dir, ['overrides/']);

    const items = Array.isArray(manifest.content) ? manifest.content : [];
    const remote = items.filter((c) => !c.embedded && c.url);
    const total = remote.length || 1;
    let n = 0;
    p.content = [];

    /** Gömülü dosyalar zaten overrides ile açıldı; sadece kaydı kurulur. */
    for (const c of items.filter((x) => x.embedded || !x.url)) {
      let rel;
      try {
        rel = path.relative(dir, safeJoin(dir, c.file)).split(path.sep).join('/');
      } catch {
        continue;
      }
      // devre dışı kaydedilmiş dosyayı diskte de devre dışı bırak
      const abs = path.join(dir, rel);
      if (c.disabled && fs.existsSync(abs)) {
        try {
          fs.renameSync(abs, abs + '.disabled');
        } catch {}
      }
      p.content.push(makeContentEntry(c, rel));
    }

    const tasks = remote.map((c) => async () => {
      try {
        const dest = safeJoin(dir, c.file);
        const url = checkDownloadUrl(c.url);
        await net.download({ url, dest, sha1: c.sha1 || null, size: c.size || null });
        const rel = path.relative(dir, dest).split(path.sep).join('/');
        if (c.disabled) {
          try {
            fs.renameSync(dest, dest + '.disabled');
          } catch {}
        }
        p.content.push(makeContentEntry(c, rel));
      } catch (e) {
        const safeName = sanitize(path.basename(String(c.file || c.fileName || 'dosya').replace(/\\/g, '/')));
        p.content.push({
          uid: crypto.randomBytes(6).toString('hex'),
          source: c.source || 'unknown',
          type: c.type || 'mod',
          name: (c.name || safeName) + ' (indirilemedi)',
          fileName: safeName,
          file: (CONTENT_DIRS[c.type] || 'mods') + '/' + safeName,
          failed: true,
          error: e.message,
          disabled: true,
          installedAt: Date.now(),
        });
      }
      n++;
      onProgress({ stage: `İçerik indiriliyor (${n}/${total})`, percent: 15 + (n / total) * 80 });
    });
    await net.pool(tasks, 8);
    try { await this.matchContent(dir, p.content, onProgress); } catch {}

    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return this.view(p);
  }

  async importMrpack(zip, indexEntry, { name }, onProgress) {
    const index = JSON.parse(indexEntry.getData().toString('utf8'));
    const deps = index.dependencies || {};
    const mcVersion = deps.minecraft;
    let loader = 'vanilla';
    let loaderVersion = '';
    if (deps['fabric-loader']) {
      loader = 'fabric';
      loaderVersion = deps['fabric-loader'];
    } else if (deps['quilt-loader']) {
      loader = 'quilt';
      loaderVersion = deps['quilt-loader'];
    } else if (deps.forge) {
      loader = 'forge';
      loaderVersion = String(deps.forge).includes('-') ? deps.forge : `${mcVersion}-${deps.forge}`;
    } else if (deps.neoforge) {
      loader = 'neoforge';
      loaderVersion = deps.neoforge;
    }

    const pmEntry = zip.getEntries().find((e) => e.entryName === 'parrotmodl.json');
    let pm = null;
    if (pmEntry) {
      try {
        pm = JSON.parse(pmEntry.getData().toString('utf8'));
      } catch {}
    }

    onProgress({ stage: 'Profil oluşturuluyor', percent: 8 });
    const profile = this.create({
      name: name || index.name || (pm && pm.name) || 'İçe aktarılan paket',
      mcVersion,
      loader,
      loaderVersion,
      iconData: pm && pm.iconData ? pm.iconData : undefined,
      memoryMb: pm ? pm.memoryMb : null,
      jvmArgs: pm ? pm.jvmArgs : '',
      source: 'import',
      packInfo: { format: 'mrpack', version: index.versionId, name: index.name },
    });
    /* Profil artık veritabanında; kitaplık yenilenirse hem hayalet kart hem
     * gerçek kart görünmesin diye kimliği hemen bildiriyoruz. */
    onProgress({ profileId: profile.id });
    const dir = P.instance(profile.id);

    onProgress({ stage: 'Ek dosyalar açılıyor', percent: 14 });
    extractOverrides(zip, dir, ['overrides/', 'client-overrides/']);

    const files = (index.files || []).filter((f) => {
      const env = f.env || {};
      return env.client !== 'unsupported';
    });
    const total = files.length || 1;
    let n = 0;
    const p = this.require(profile.id);
    p.content = [];

    const tasks = files.map((f) => async () => {
      try {
        // Yol ve adres paketten geliyor; ikisi de doğrulanmadan kullanılmaz.
        const dest = safeJoin(dir, f.path);
        const url = checkDownloadUrl((f.downloads || [])[0]);
        await net.download({
          url,
          dest,
          sha1: (f.hashes && f.hashes.sha1) || null,
          size: f.fileSize || null,
        });
        const rel = path.relative(dir, dest).split(path.sep).join('/');
        p.content.push({
          uid: crypto.randomBytes(6).toString('hex'),
          source: /modrinth/.test(url) ? 'modrinth' : 'curseforge',
          type: rel.startsWith('mods') ? 'mod' : rel.startsWith('resourcepacks') ? 'resourcepack' : rel.startsWith('shaderpacks') ? 'shader' : 'mod',
          projectId: '',
          versionId: '',
          name: path.basename(rel),
          fileName: path.basename(rel),
          file: rel,
          versionNumber: '',
          size: f.fileSize || 0,
          sha1: (f.hashes && f.hashes.sha1) || null,
          url,
          disabled: false,
          installedAt: Date.now(),
        });
      } catch (e) {
        /**
         * Hata kaydında da yol saklıyoruz; "sil" ve "devre dışı bırak" bu alanı
         * doğrudan kullandığı için burada da güvenli hâle getirilmeli.
         */
        const safeName = sanitize(path.basename(String(f.path || 'dosya').replace(/\\/g, '/')));
        p.content.push({
          uid: crypto.randomBytes(6).toString('hex'),
          source: 'unknown',
          type: 'mod',
          name: safeName + ' (indirilemedi)',
          fileName: safeName,
          file: 'mods/' + safeName,
          failed: true,
          error: e.message,
          disabled: true,
          installedAt: Date.now(),
        });
      }
      n++;
      onProgress({ stage: `Modlar indiriliyor (${n}/${total})`, percent: 15 + (n / total) * 80 });
    });
    await net.pool(tasks, 8);

    // restore rich metadata when the pack came from ParrotModL
    if (pm && Array.isArray(pm.content) && pm.content.length) {
      for (const saved of pm.content) {
        const match = p.content.find((c) => c.file === saved.file);
        if (match) Object.assign(match, { projectId: saved.projectId, versionId: saved.versionId, name: saved.name, icon: saved.icon, source: saved.source, type: saved.type, versionNumber: saved.versionNumber });
      }
    }
    // kimliksiz kalanlari hash'ten tani (simge + "Indirildi" isareti icin)
    try { await this.matchContent(dir, p.content, onProgress); } catch {}
    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return this.view(p);
  }

  async importCursePack(zip, manifestEntry, { name }, onProgress) {
    const manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
    const mcVersion = manifest.minecraft && manifest.minecraft.version;
    let loader = 'vanilla';
    let loaderVersion = '';
    const ml = (manifest.minecraft && manifest.minecraft.modLoaders && manifest.minecraft.modLoaders[0]) || null;
    if (ml && ml.id) {
      const [kind, ver] = ml.id.split('-');
      if (kind === 'forge') {
        loader = 'forge';
        loaderVersion = `${mcVersion}-${ver}`;
      } else if (kind === 'fabric') {
        loader = 'fabric';
        loaderVersion = ver;
      } else if (kind === 'quilt') {
        loader = 'quilt';
        loaderVersion = ver;
      } else if (kind === 'neoforge') {
        loader = 'neoforge';
        loaderVersion = ver;
      }
    }

    onProgress({ stage: 'Profil oluşturuluyor', percent: 8 });
    const profile = this.create({
      name: name || manifest.name || 'CurseForge paketi',
      mcVersion,
      loader,
      loaderVersion,
      source: 'import',
      packInfo: { format: 'curseforge', version: manifest.version, name: manifest.name, author: manifest.author },
    });
    /* Profil artık veritabanında; kitaplık yenilenirse hem hayalet kart hem
     * gerçek kart görünmesin diye kimliği hemen bildiriyoruz. */
    onProgress({ profileId: profile.id });
    const dir = P.instance(profile.id);

    onProgress({ stage: 'Ek dosyalar açılıyor', percent: 14 });
    const overridesDir = manifest.overrides || 'overrides';
    extractOverrides(zip, dir, [overridesDir.replace(/\/?$/, '/')]);

    const fileIds = (manifest.files || []).map((f) => f.fileID);
    onProgress({ stage: 'Mod bilgileri alınıyor', percent: 18 });
    let cfFiles = [];
    try {
      cfFiles = await curseforge.getFilesBulk(fileIds);
    } catch (e) {
      // fall back to one-by-one
      for (const f of manifest.files || []) {
        try {
          cfFiles.push(await curseforge.getVersion(f.fileID, f.projectID));
        } catch {}
      }
    }

    // CurseForge paketlerinde shader ve kaynak paketleri de "files" listesinde gelir.
    // Hepsini mods/ altına atarsak oyun içi menüde görünmezler ve mod yükleyici
    // bunları mod sanıp taramaya çalışır. Proje türünü sorup doğru klasöre koyuyoruz.
    onProgress({ stage: 'İçerik türleri belirleniyor', percent: 19 });
    const typeByProject = new Map();
    try {
      const mods = await curseforge.getModsBulk([...new Set(cfFiles.map((c) => c.projectId))]);
      for (const m of mods) typeByProject.set(String(m.id), m.projectType || 'mod');
    } catch {}

    const p = this.require(profile.id);
    p.content = [];
    const total = cfFiles.length || 1;
    let n = 0;
    const tasks = cfFiles.map((cf) => async () => {
      const kind = resolveContentKind(typeByProject.get(String(cf.projectId)), cf.file && cf.file.name);
      const rel = (CONTENT_DIRS[kind] || 'mods') + '/' + sanitize(cf.file && cf.file.name);
      const dest = safeJoin(dir, rel);
      try {
        if (!cf.file || !cf.file.url) throw new Error('Yazar üçüncü taraf indirmeye izin vermiyor.');
        const url = checkDownloadUrl(cf.file.url);
        await net.download({ url, dest, sha1: cf.file.sha1, size: cf.file.size });
        p.content.push({
          uid: crypto.randomBytes(6).toString('hex'),
          source: 'curseforge',
          type: kind,
          projectId: String(cf.projectId),
          versionId: String(cf.id),
          name: cf.name,
          fileName: cf.file.name,
          file: rel,
          versionNumber: cf.versionNumber,
          size: cf.file.size,
          sha1: cf.file.sha1,
          url: cf.file.url,
          disabled: false,
          installedAt: Date.now(),
        });
      } catch (e) {
        p.content.push({
          uid: crypto.randomBytes(6).toString('hex'),
          source: 'curseforge',
          type: kind,
          // indirilemese de proje sayfasına bağlı kalsın, simgesi gelsin
          projectId: String(cf.projectId || ''),
          versionId: String(cf.id || ''),
          name: (cf.name || 'Bilinmeyen') + ' (indirilemedi)',
          fileName: (cf.file && cf.file.name) || '',
          file: rel,
          failed: true,
          error: e.message,
          disabled: true,
          installedAt: Date.now(),
        });
      }
      n++;
      onProgress({ stage: `Modlar indiriliyor (${n}/${total})`, percent: 20 + (n / total) * 75 });
    });
    await net.pool(tasks, 8);
    try { await this.matchContent(dir, p.content, onProgress); } catch {}
    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return this.view(p);
  }

  /** Install a modpack straight from Modrinth / CurseForge search results. */
  async installModpack({ source, projectId, versionId, name }, onProgress = () => {}) {
    onProgress({ stage: 'Paket sürümü seçiliyor', percent: 3 });
    const api = content.provider(source);
    let version;
    if (versionId) {
      version = source === 'modrinth' ? await modrinth.getVersion(versionId) : await curseforge.getVersion(versionId, projectId);
    } else {
      const list = await api.getVersions(projectId, {});
      version = list[0];
    }
    if (!version || !version.file || !version.file.url) throw new Error('Paket dosyası indirilemiyor.');

    const tmp = path.join(P.temp(), sanitize(version.file.name));
    let got = 0;
    await net.download({ url: version.file.url, dest: tmp, sha1: version.file.sha1, size: version.file.size }, (n) => {
      got += n;
      onProgress({
        stage: 'Paket indiriliyor',
        percent: 3 + (version.file.size ? (got / version.file.size) * 12 : 5),
      });
    });
    const result = await this.importPack(tmp, { name }, (p) =>
      onProgress({ stage: p.stage, percent: 15 + (p.percent || 0) * 0.85 })
    );
    try {
      await fsp.unlink(tmp);
    } catch {}
    /**
     * Modrinth / CurseForge'dan kurulan paket, oradaki gibi hazır bir paket:
     * içerik kilitli, paketin sürümü değiştirilebiliyor. Simgesi de projeden.
     */
    const rec = this.require(result.id);
    rec.modpack = {
      source,
      projectId: String(projectId),
      versionId: String(version.id || versionId || ''),
      versionNumber: version.versionNumber || version.name || '',
      title: name || rec.name,
      locked: true,
    };
    await this.applyPackIcon(rec, source, projectId);
    this.store.saveProfiles();
    return this.view(rec);
  }

  /** Paket projesinin simgesini indirip profile kaydeder (çevrimdışıyken de görünsün). */
  async applyPackIcon(rec, source, projectId) {
    try {
      const proj = await content.getProject(source, projectId);
      if (!proj || !proj.icon) return;
      const buf = await net.getBuffer(proj.icon);
      const mime = /\.(jpe?g)(\?|$)/i.test(proj.icon) ? 'image/jpeg' : /\.gif(\?|$)/i.test(proj.icon) ? 'image/gif' : /\.webp(\?|$)/i.test(proj.icon) ? 'image/webp' : 'image/png';
      rec.icon = this.saveIcon(rec.id, `data:${mime};base64,` + buf.toString('base64'));
    } catch {}
  }

  /** Kilitli paketin düzenlenmesine izin verir ya da yeniden kilitler. */
  setModpackLock(profileId, locked) {
    const p = this.require(profileId);
    if (!p.modpack) throw new Error('Bu profil bir mod paketi değil.');
    p.modpack.locked = !!locked;
    this.store.saveProfiles();
    return this.view(p);
  }

  /** Paketin seçilebilecek sürümleri (yeniden eskiye). */
  async modpackVersions(profileId) {
    const p = this.require(profileId);
    if (!p.modpack) throw new Error('Bu profil bir mod paketi değil.');
    const api = content.provider(p.modpack.source);
    const list = await api.getVersions(p.modpack.projectId, {});
    return list.map((v) => ({
      id: String(v.id),
      name: v.name || v.versionNumber,
      versionNumber: v.versionNumber || v.name || '',
      gameVersions: v.gameVersions || [],
      loaders: v.loaders || [],
      date: v.date || v.published || '',
      current: String(v.id) === String(p.modpack.versionId),
    }));
  }

  /**
   * Paketi başka bir sürümüne geçirir. Yeni sürüm ayrı bir geçici profile
   * kurulur; oyuncunun dünyaları, ekran görüntüleri ve ayarları taşınır, sonra
   * geçici profil eski profilin yerine geçer. Profilin kimliği ve adı değişmez.
   */
  async changeModpackVersion(profileId, versionId, onProgress = () => {}) {
    const old = this.require(profileId);
    if (!old.modpack) throw new Error('Bu profil bir mod paketi değil.');
    const mp = old.modpack;
    const tmp = await this.installModpack(
      { source: mp.source, projectId: mp.projectId, versionId, name: old.name + ' (güncelleniyor)' },
      (x) => onProgress({ stage: x.stage, percent: Math.min(92, x.percent || 0) })
    );
    onProgress({ stage: 'Dünyalar ve ayarlar taşınıyor', percent: 94 });
    const oldDir = P.instance(old.id);
    const newDir = P.instance(tmp.id);
    const KEEP = ['saves', 'screenshots', 'options.txt', 'servers.dat', 'resourcepacks', 'shaderpacks', 'journeymap', 'xaero', 'schematics'];
    for (const k of KEEP) {
      const src = path.join(oldDir, k);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(newDir, k);
      try {
        if (fs.statSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true, force: k === 'saves' || k === 'screenshots' });
        else if (k === 'options.txt' || k === 'servers.dat') fs.copyFileSync(src, dst);
      } catch {}
    }
    const fresh = this.require(tmp.id);
    // eski klasörü kaldır, yenisini eskinin yerine taşı
    await fsp.rm(oldDir, { recursive: true, force: true });
    fs.renameSync(newDir, oldDir);
    Object.assign(old, {
      mcVersion: fresh.mcVersion,
      loader: fresh.loader,
      loaderVersion: fresh.loaderVersion,
      content: fresh.content,
      packInfo: fresh.packInfo,
      modpack: { ...fresh.modpack, title: mp.title, locked: mp.locked !== false },
      icon: old.icon || fresh.icon,
    });
    this.store.profiles = this.store.profiles.filter((x) => x.id !== tmp.id);
    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return this.view(old);
  }

  // ------------------------------------------------------------- dosya gezgini

  /** Profil klasörünün içeriğini listeler (tek seviye). */
  listFiles(profileId, rel = '') {
    const p = this.require(profileId);
    const root = P.instance(p.id);
    const dir = rel ? safeJoin(root, rel) : root;
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const abs = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        continue;
      }
      out.push({
        name,
        rel: path.relative(root, abs).split(path.sep).join('/'),
        dir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        mtime: st.mtimeMs,
      });
    }
    return out;
  }

  /** Verilen dosyaları profildeki hedef klasöre kopyalar. */
  addFiles(profileId, rel, files) {
    const p = this.require(profileId);
    const root = P.instance(p.id);
    const dir = rel ? safeJoin(root, rel) : root;
    fs.mkdirSync(dir, { recursive: true });
    let n = 0;
    for (const src of files || []) {
      try {
        const dest = path.join(dir, sanitize(path.basename(src)));
        fs.copyFileSync(src, dest);
        n++;
      } catch {}
    }
    return n;
  }

  /**
   * Profil sayfasına sürüklenip bırakılan dosyaları yerleştirir.
   *  mode 'content' → türüne göre mods / resourcepacks / shaderpacks / datapacks.
   *                   Bir tür süzgeci seçiliyse (prefer) zip'ler oraya gider.
   *  mode 'worlds'  → saves: dünya klasörü ya da içinde level.dat olan zip
   *  mode 'files'   → dosya gezgininde açık olan klasöre aynen (klasörler dahil)
   * @returns {{added:number, skipped:string[], dirs:string[]}}
   */
  dropFiles(profileId, { mode = 'content', rel = '', prefer = '' } = {}, paths = []) {
    const p = this.require(profileId);
    const root = P.instance(p.id);
    const out = { added: 0, skipped: [], dirs: [] };
    const note = (d) => {
      const r = path.relative(root, d).split(path.sep).join('/') || '.';
      if (!out.dirs.includes(r)) out.dirs.push(r);
    };
    for (const src of paths) {
      const name = sanitize(path.basename(String(src || '')));
      let st = null;
      try {
        if (!path.isAbsolute(String(src))) throw new Error('göreli yol');
        st = fs.statSync(src);
      } catch {
        out.skipped.push(name);
        continue;
      }
      try {
        if (mode === 'files') {
          const dir = rel ? safeJoin(root, rel) : root;
          const dest = path.join(dir, name);
          if (path.resolve(dest).startsWith(path.resolve(src) + path.sep) || path.resolve(dest) === path.resolve(src)) {
            throw new Error('kendi içine kopyalanamaz');
          }
          fs.mkdirSync(dir, { recursive: true });
          if (st.isDirectory()) fs.cpSync(src, dest, { recursive: true, force: true });
          else fs.copyFileSync(src, dest);
          note(dir);
        } else if (mode === 'worlds') {
          note(this.importWorld(root, src, st));
        } else {
          if (!st.isFile()) throw new Error('klasör');
          const sub = classifyDrop(src, name, prefer);
          if (!sub) throw new Error('tanınmayan tür');
          const dir = path.join(root, sub);
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(src, path.join(dir, name));
          note(dir);
        }
        out.added++;
      } catch {
        out.skipped.push(name);
      }
    }
    return out;
  }

  /** Klasör ya da zip halindeki bir dünyayı saves/ altına alır; hedef klasörü döner. */
  importWorld(root, src, st) {
    const saves = path.join(root, 'saves');
    fs.mkdirSync(saves, { recursive: true });
    const freeName = (base) => {
      let n = sanitize(base) || 'Dünya';
      for (let i = 2; fs.existsSync(path.join(saves, n)); i++) n = `${sanitize(base)} (${i})`;
      return n;
    };
    if (st.isDirectory()) {
      if (!fs.existsSync(path.join(src, 'level.dat'))) throw new Error('dünya değil');
      const dest = path.join(saves, freeName(path.basename(src)));
      fs.cpSync(src, dest, { recursive: true });
      return dest;
    }
    if (!/\.zip$/i.test(src)) throw new Error('dünya değil');
    const zip = new AdmZip(src);
    const entries = zip.getEntries();
    const levels = entries
      .map((e) => e.entryName.replace(/\\/g, '/'))
      .filter((n) => /(^|\/)level\.dat$/.test(n))
      .sort((a, b) => a.length - b.length);
    if (!levels.length) throw new Error('dünya değil');
    const prefix = levels[0].slice(0, -'level.dat'.length);
    const base = prefix ? prefix.replace(/\/$/, '').split('/').pop() : path.basename(src).replace(/\.zip$/i, '');
    const dest = path.join(saves, freeName(base));
    try {
      for (const e of entries) {
        const n = e.entryName.replace(/\\/g, '/');
        if (!n.startsWith(prefix) || n === prefix) continue;
        const relPath = n.slice(prefix.length);
        const target = safeJoin(dest, relPath); // zip içinden profil dışına yazılamaz
        if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
        else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, e.getData());
        }
      }
    } catch (err) {
      fs.rmSync(dest, { recursive: true, force: true }); // yarım dünya kalmasın
      throw err;
    }
    return dest;
  }

  deleteFile(profileId, rel) {
    const p = this.require(profileId);
    const target = safeJoin(P.instance(p.id), rel);
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  }

  /** Birden fazla dosya/klasörü tek seferde siler; kaç tanesinin gittiğini döner. */
  deleteFiles(profileId, rels) {
    const p = this.require(profileId);
    const base = P.instance(p.id);
    let n = 0;
    for (const rel of rels || []) {
      try {
        fs.rmSync(safeJoin(base, rel), { recursive: true, force: true });
        n++;
      } catch {}
    }
    return n;
  }

  /**
   * Açık klasörün içinde boş dosya ya da klasör oluşturur.
   * Ad tek parça olmalı — alt yol vermek profil dışına çıkma denemesi sayılır.
   */
  createEntry(profileId, rel, name, kind) {
    const p = this.require(profileId);
    const clean = String(name || '').trim();
    if (!clean || clean === '.' || clean === '..' || /[\\/:*?"<>|]/.test(clean)) {
      throw new Error('Geçersiz ad.');
    }
    // Kökteyken rel boş gelir; safeJoin boş yolu reddettiği için ayırıyoruz.
    const dir = rel ? safeJoin(P.instance(p.id), rel) : P.instance(p.id);
    const target = safeJoin(dir, clean);
    if (fs.existsSync(target)) throw new Error('EXISTS');
    if (kind === 'folder') fs.mkdirSync(target, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, '');
    }
    return true;
  }

  /** Dosyayı işletim sisteminin dosya yöneticisinde gösterir. */
  filePath(profileId, rel) {
    const p = this.require(profileId);
    return safeJoin(P.instance(p.id), rel);
  }

  // ------------------------------------------------------------------ dünyalar

  /**
   * saves/ altındaki dünyaları okur. İsim ve oyun kipi level.dat içinde NBT
   * olarak duruyor; tam NBT çözücü yazmak yerine gereken birkaç alanı
   * (LevelName, GameType, hardcore, LastPlayed) ham veriden çekiyoruz.
   */
  listWorlds(profileId) {
    const p = this.require(profileId);
    const savesDir = path.join(P.instance(p.id), 'saves');
    let names = [];
    try {
      names = fs.readdirSync(savesDir);
    } catch {
      return [];
    }
    const out = [];
    for (const folder of names) {
      const dir = path.join(savesDir, folder);
      let st;
      try {
        st = fs.statSync(dir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      const info = readLevelDat(path.join(dir, 'level.dat'));
      let iconUrl = '';
      try {
        const icon = path.join(dir, 'icon.png');
        if (fs.existsSync(icon)) {
          iconUrl = 'data:image/png;base64,' + fs.readFileSync(icon).toString('base64');
        }
      } catch {}
      out.push({
        folder,
        name: info.name || folder,
        gameMode: info.gameMode,
        hardcore: info.hardcore,
        lastPlayed: info.lastPlayed || st.mtimeMs,
        size: dirSize(dir),
        iconUrl,
      });
    }
    out.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
    return out;
  }

  deleteWorld(profileId, folder) {
    const p = this.require(profileId);
    const dir = safeJoin(path.join(P.instance(p.id), 'saves'), path.basename(String(folder)));
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /**
   * Ayarları bir profilden diğerine kopyalar.
   *
   * Minecraft bu ayarları profil klasöründe düz dosyalarda tutuyor:
   *   options.txt          — oyun ayarları (ve kullanılan kaynak paketi listesi)
   *   servers.dat          — çok oyunculu sunucu listesi
   *   command_history.txt  — sohbet/komut geçmişi
   *   hotbars.nbt          — yaratıcı modda kaydedilen hotbar'lar
   *   resourcepacks/       — kaynak paketi dosyaları
   *
   * Otomatik çalışmaz; kullanıcı profil menüsünden "Senkronize et" dediğinde
   * çağrılır. Oyun açıkken dosyaları değiştirmek üzerine yazılmalarına yol
   * açacağı için çalışan profile uygulanmaz (çağıran taraf kontrol eder).
   */
  syncFrom(sourceId, targetId, keys = {}) {
    if (sourceId === targetId) throw new Error('Kaynak ve hedef aynı profil.');
    const src = P.instance(this.require(sourceId).id);
    const dst = P.instance(this.require(targetId).id);
    const done = [];

    const copyFile = (name) => {
      const from = path.join(src, name);
      const to = path.join(dst, name);
      if (!fs.existsSync(from)) return false;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      return true;
    };

    if (keys.gameOptions) {
      /* options.txt hem oyun ayarlarını hem kaynak paketi listesini taşıyor.
       * Kaynak paketleri ayrıca seçilmediyse hedefin kendi listesi korunur. */
      const from = path.join(src, 'options.txt');
      const to = path.join(dst, 'options.txt');
      if (fs.existsSync(from)) {
        let text = fs.readFileSync(from, 'utf8');
        if (!keys.resourcePacks && fs.existsSync(to)) {
          const keep = {};
          for (const line of fs.readFileSync(to, 'utf8').split(/\r?\n/)) {
            const m = /^(resourcePacks|incompatibleResourcePacks):/.exec(line);
            if (m) keep[m[1]] = line;
          }
          text = text
            .split(/\r?\n/)
            .map((line) => {
              const m = /^(resourcePacks|incompatibleResourcePacks):/.exec(line);
              return m && keep[m[1]] ? keep[m[1]] : line;
            })
            .join('\n');
        }
        fs.writeFileSync(to, text);
        done.push('gameOptions');
      }
    }

    if (keys.servers && copyFile('servers.dat')) done.push('servers');
    if (keys.commandHistory && copyFile('command_history.txt')) done.push('commandHistory');
    if (keys.hotbars && copyFile('hotbars.nbt')) done.push('hotbars');

    if (keys.resourcePacks) {
      const from = path.join(src, 'resourcepacks');
      if (fs.existsSync(from)) {
        const to = path.join(dst, 'resourcepacks');
        fs.mkdirSync(to, { recursive: true });
        for (const name of fs.readdirSync(from)) {
          try {
            const f = path.join(from, name);
            if (fs.statSync(f).isDirectory()) continue;
            fs.copyFileSync(f, path.join(to, name));
          } catch {}
        }
        // Hangi paketin açık olduğu options.txt'de yazıyor, o satırları da taşı.
        const so = path.join(src, 'options.txt');
        const to2 = path.join(dst, 'options.txt');
        if (fs.existsSync(so) && fs.existsSync(to2)) {
          const picked = {};
          for (const line of fs.readFileSync(so, 'utf8').split(/\r?\n/)) {
            const m = /^(resourcePacks|incompatibleResourcePacks):/.exec(line);
            if (m) picked[m[1]] = line;
          }
          const out = fs.readFileSync(to2, 'utf8').split(/\r?\n/).map((line) => {
            const m = /^(resourcePacks|incompatibleResourcePacks):/.exec(line);
            return m && picked[m[1]] ? picked[m[1]] : line;
          });
          fs.writeFileSync(to2, out.join('\n'));
        }
        done.push('resourcePacks');
      }
    }

    return done;
  }

  /**
   * Bu profile ait kayıtlı günlük dosyaları, en yenisi başta.
   * Launcher her açılışta P.logs() altına "<profilId>-<zaman>.log" yazıyor.
   */
  listLogs(profileId) {
    const p = this.require(profileId);
    const dir = P.logs();
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const prefix = p.id + '-';
    const out = [];
    for (const n of names) {
      if (!n.startsWith(prefix) || !n.endsWith('.log')) continue;
      try {
        const st = fs.statSync(path.join(dir, n));
        // Dosya adındaki damga oyunun başlama anı; mtime oyun yazdıkça değişiyor.
        const started = Number(n.slice(prefix.length, -4)) || st.mtimeMs;
        out.push({ file: n, size: st.size, mtime: st.mtimeMs, started });
      } catch {}
    }
    out.sort((a, b) => b.started - a.started);
    return out;
  }

  /**
   * Bir günlük dosyasının içeriği. Dosya adı P.logs() içinde kalmak ve bu
   * profile ait olmak zorunda — dışarıdan gelen ada güvenmiyoruz.
   */
  readLog(profileId, file, maxLines = 5000) {
    const p = this.require(profileId);
    const name = path.basename(String(file || ''));
    if (!name.startsWith(p.id + '-') || !name.endsWith('.log')) throw new Error('Geçersiz günlük dosyası.');
    const full = safeJoin(P.logs(), name);
    let text = '';
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch {
      return { file: name, lines: [], truncated: false };
    }
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const truncated = lines.length > maxLines;
    return { file: name, lines: truncated ? lines.slice(-maxLines) : lines, truncated };
  }

  /**
   * Aktarılan profildeki mod dosyalarını kaynağıyla eşleştirir.
   *
   * Harici launcher'lardan gelen profillerde sadece dosya adı oluyor; proje
   * kimliği olmadığı için ne simge görünüyor ne de "İndirildi" işareti çıkıyordu.
   * Dosyaların SHA1'ini alıp Modrinth'in toplu sorgusuna, kalanları da
   * CurseForge'un parmak izi servisine soruyoruz.
   */
  async matchContent(dir, entries, onProgress = () => {}) {
    const files = entries.filter((c) => c.file && !c.projectId);
    // kimliği belli olanların da simgesi/adı eksik olabilir: aşağıdaki 4. adım yine çalışsın
    if (!files.length) {
      await this.fillProjectInfo(entries);
      return 0;
    }

    // 1) dosya hash'lerini çıkar
    const withHash = [];
    for (const c of files) {
      try {
        const abs = path.join(dir, c.file);
        const real = fs.existsSync(abs) ? abs : fs.existsSync(abs + '.disabled') ? abs + '.disabled' : null;
        if (!real) continue;
        c.sha1 = c.sha1 || (await net.sha1File(real));
        withHash.push(c);
      } catch {}
    }
    if (!withHash.length) {
      await this.fillProjectInfo(entries);
      return 0;
    }

    let matched = 0;
    onProgress({ stage: 'Modlar tanınıyor', percent: 90 });

    // 2) Modrinth toplu sorgu (100'lük gruplar)
    const remaining = new Map(withHash.map((c) => [c.sha1.toLowerCase(), c]));
    for (let i = 0; i < withHash.length; i += 100) {
      const chunk = withHash.slice(i, i + 100).map((c) => c.sha1);
      let res = null;
      try {
        res = await net.postJson(`${modrinth.BASE}/version_files`, { hashes: chunk, algorithm: 'sha1' });
      } catch {}
      if (!res) continue;
      for (const [hash, version] of Object.entries(res)) {
        const c = remaining.get(String(hash).toLowerCase());
        if (!c || !version) continue;
        c.source = 'modrinth';
        c.projectId = String(version.project_id || '');
        c.versionId = String(version.id || '');
        c.versionNumber = version.version_number || c.versionNumber || '';
        const primary = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
        if (primary && primary.url) c.url = primary.url;
        remaining.delete(String(hash).toLowerCase());
        matched++;
      }
    }

    // 3) kalanları CurseForge parmak iziyle dene
    const leftovers = [...remaining.values()];
    if (leftovers.length) {
      const byPrint = new Map();
      for (const c of leftovers) {
        try {
          const abs = path.join(dir, c.file);
          const real = fs.existsSync(abs) ? abs : abs + '.disabled';
          const fp = curseforge.murmurFingerprint(fs.readFileSync(real));
          byPrint.set(fp, c);
        } catch {}
      }
      if (byPrint.size) {
        try {
          const hits = await curseforge.matchFingerprints([...byPrint.keys()]);
          for (const h of hits) {
            const c = byPrint.get(h.fingerprint);
            if (!c) continue;
            c.source = 'curseforge';
            c.projectId = String(h.projectId || '');
            c.versionId = String(h.fileId || '');
            if (h.url) c.url = h.url;
            matched++;
          }
        } catch {}
      }
    }

    await this.fillProjectInfo(entries);
    return matched;
  }

  /** Kimliği bilinen içeriklerin eksik adını ve simgesini projeden doldurur. */
  async fillProjectInfo(entries) {
    // 4) proje bilgilerini (ad + simge) çek
    const byProject = new Map();
    for (const c of entries) {
      if (!c.projectId || c.icon || c.infoTried) continue;
      const key = c.source + ':' + c.projectId;
      if (!byProject.has(key)) byProject.set(key, []);
      byProject.get(key).push(c);
    }
    const mrIds = [...byProject.keys()].filter((k) => k.startsWith('modrinth:')).map((k) => k.split(':')[1]);
    const cfIds = [...byProject.keys()].filter((k) => k.startsWith('curseforge:')).map((k) => k.split(':')[1]);

    // indirilemeyenlerin adında bu ek kalsın
    const named = (c, title) => (title ? title + (c.failed ? ' (indirilemedi)' : '') : c.name);
    // büyük paketlerde 200'den fazla proje olabiliyor: parça parça sor
    for (let i = 0; i < mrIds.length; i += 200) {
      try {
        const projects = await net.getJson(
          `${modrinth.BASE}/projects?ids=${encodeURIComponent(JSON.stringify(mrIds.slice(i, i + 200)))}`
        );
        for (const p of projects || []) {
          for (const c of byProject.get('modrinth:' + p.id) || []) {
            c.icon = p.icon_url || c.icon || '';
            c.name = named(c, p.title);
            c.type = p.project_type === 'mod' ? c.type : p.project_type || c.type;
          }
        }
      } catch {}
    }
    for (let i = 0; i < cfIds.length; i += 200) {
      try {
        const mods = await curseforge.getModsBulk(cfIds.slice(i, i + 200));
        for (const m of mods || []) {
          for (const c of byProject.get('curseforge:' + m.id) || []) {
            c.icon = m.icon || c.icon || '';
            c.name = named(c, m.title);
          }
        }
      } catch {}
    }
    for (const list of byProject.values()) for (const c of list) c.infoTried = true;
    return true;
  }

  // --------------------------------------------------- harici paketleri çekme

  /**
   * CurseForge / Modrinth masaüstü uygulamalarında kurulu profilleri bulur.
   * Kendi veri klasörlerini bilinen yerlerde arar; bulunamazsa kullanıcı
   * klasörü elle seçebiliyor.
   */
  scanExternalPacks(source, manualDir) {
    const roots = manualDir ? [manualDir] : externalRoots(source);
    const out = [];
    for (const root of roots) {
      let names = [];
      try {
        names = fs.readdirSync(root);
      } catch {
        continue;
      }
      for (const name of names) {
        const dir = path.join(root, name);
        try {
          if (!fs.statSync(dir).isDirectory()) continue;
        } catch {
          continue;
        }
        const info = source === 'curseforge' ? readCursePack(dir) : readModrinthPack(dir);
        if (info) out.push({ ...info, path: dir, source });
      }
    }
    return out;
  }

  /**
   * Harici bir profil klasörünü ParrotModL profiline çevirir.
   * Dosyalar kopyalanır; mod listesi varsa meta veriyle birlikte taşınır.
   */
  async importExternalPack(dir, { name } = {}, onProgress = () => {}) {
    if (!fs.existsSync(dir)) throw new Error('Klasör bulunamadı: ' + dir);
    const cf = readCursePack(dir);
    const mr = readModrinthPack(dir);
    const info = cf || mr;
    if (!info) throw new Error('Bu klasörde tanınan bir profil yok.');

    onProgress({ stage: 'Profil oluşturuluyor', percent: 8 });
    const profile = this.create({
      name: name || info.name,
      mcVersion: info.mcVersion,
      loader: info.loader || 'vanilla',
      loaderVersion: info.loaderVersion || '',
      iconData: info.iconUrl || undefined,
      source: 'import',
      packInfo: { format: cf ? 'curseforge-app' : 'modrinth-app', name: info.name },
    });
    /* Profil artık veritabanında; kitaplık yenilenirse hem hayalet kart hem
     * gerçek kart görünmesin diye kimliği hemen bildiriyoruz. */
    onProgress({ profileId: profile.id });
    const dest = P.instance(profile.id);

    // Oyun dosyalarını kopyala (kurulum/önbellek klasörleri hariç)
    const SKIP = new Set(['minecraftinstance.json', 'profile.json', 'manifest.json', 'modlist.html', '.fabric', 'logs', 'crash-reports']);
    const entries = fs.readdirSync(dir);
    let done = 0;
    for (const entry of entries) {
      if (SKIP.has(entry)) continue;
      try {
        await fsp.cp(path.join(dir, entry), path.join(dest, entry), { recursive: true, force: true });
      } catch {}
      done++;
      onProgress({ stage: 'Dosyalar kopyalanıyor', percent: 10 + (done / entries.length) * 80 });
    }

    // İçerik listesi
    const p = this.require(profile.id);
    p.content = [];
    for (const c of info.content || []) {
      let rel;
      try {
        rel = path.relative(dest, safeJoin(dest, c.file)).split(path.sep).join('/');
      } catch {
        continue;
      }
      if (!fs.existsSync(path.join(dest, rel))) continue;
      p.content.push(makeContentEntry(c, rel));
    }
    // listede olmayan mod dosyalarını da yakala
    for (const kind of ['mods', 'resourcepacks', 'shaderpacks']) {
      const sub = path.join(dest, kind);
      let files = [];
      try {
        files = fs.readdirSync(sub);
      } catch {
        continue;
      }
      for (const f of files) {
        const rel = kind + '/' + f;
        if (p.content.some((c) => c.file === rel)) continue;
        if (!/\.(jar|zip)(\.disabled)?$/i.test(f)) continue;
        const clean = f.replace(/\.disabled$/i, '');
        let size = 0;
        try {
          size = fs.statSync(path.join(sub, f)).size;
        } catch {}
        p.content.push(
          makeContentEntry(
            {
              source: 'unknown',
              type: kind === 'mods' ? 'mod' : kind === 'shaderpacks' ? 'shader' : 'resourcepack',
              name: clean,
              fileName: clean,
              size,
              disabled: /\.disabled$/i.test(f),
            },
            kind + '/' + clean
          )
        );
      }
    }

    // dosyaları kaynağıyla eşleştir: simgeler ve "İndirildi" işareti için şart
    try {
      await this.matchContent(dest, p.content, onProgress);
    } catch {}

    this.store.saveProfiles();
    onProgress({ stage: 'Tamamlandı', percent: 100 });
    return this.view(p);
  }

  // -------------------------------------------------------------- screenshots

  screenshots() {
    const out = [];
    for (const p of this.store.profiles) {
      const dir = path.join(P.instances(), p.id, 'screenshots');
      let files = [];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const f of files) {
        if (!/\.(png|jpg|jpeg)$/i.test(f)) continue;
        const abs = path.join(dir, f);
        let st;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        out.push({
          id: p.id + '/' + f,
          profileId: p.id,
          profileName: p.name,
          file: f,
          path: abs,
          size: st.size,
          time: st.mtimeMs,
        });
      }
    }
    out.sort((a, b) => b.time - a.time);
    return out;
  }

  deleteScreenshot(id) {
    const [profileId, ...rest] = id.split('/');
    const file = rest.join('/');
    const abs = path.join(P.instances(), profileId, 'screenshots', path.basename(file));
    fs.unlinkSync(abs);
    return true;
  }
}

/**
 * Bir dosyanın hangi klasöre gideceğini belirler. Önce CurseForge'un proje türü,
 * o yoksa dosya uzantısı: .jar mod, .zip ise shader mı kaynak paketi mi olduğunu
 * dosya adından tahmin eder (ikisi de .zip olduğu için tek ipucu isimdir).
 */
function resolveContentKind(projectType, fileName) {
  if (projectType && CONTENT_DIRS[projectType]) return projectType;
  const name = String(fileName || '').toLowerCase();
  if (name.endsWith('.jar')) return 'mod';
  if (name.endsWith('.zip')) {
    if (/shader|bsl|seus|complementary|sildur|rethinking|photon|nostalgia/.test(name)) return 'shader';
    return 'resourcepack';
  }
  return 'mod';
}

function sanitize(name) {
  return String(name || 'dosya')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+$/, '_') // "." / ".." üst klasöre çıkmasın
    .slice(0, 180);
}

/**
 * Bırakılan dosya hangi klasöre gider? .jar her zaman mods. Zip'te bir tür
 * süzgeci seçiliyse oraya, değilse içine bakılır: shaders/ → shaderpacks,
 * yalnız data/ olan pack.mcmeta → datapacks, diğerleri → resourcepacks.
 */
function classifyDrop(src, name, prefer) {
  if (/\.jar(\.disabled)?$/i.test(name)) return 'mods';
  if (!/\.zip(\.disabled)?$/i.test(name)) return null;
  const byPrefer = { resourcepack: 'resourcepacks', shader: 'shaderpacks', datapack: 'datapacks' }[prefer];
  if (byPrefer) return byPrefer;
  try {
    const names = new AdmZip(src).getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
    if (names.some((n) => /^([^/]+\/)?shaders\//.test(n))) return 'shaderpacks';
    const hasMeta = names.some((n) => /^([^/]+\/)?pack\.mcmeta$/.test(n));
    const hasData = names.some((n) => /^([^/]+\/)?data\//.test(n));
    const hasAssets = names.some((n) => /^([^/]+\/)?assets\//.test(n));
    if (hasMeta && hasData && !hasAssets) return 'datapacks';
  } catch {}
  return 'resourcepacks';
}

/** Bir klasörün toplam boyutu (dünya listesi için; derinlik sınırlı). */
function dirSize(dir, depth = 0) {
  if (depth > 4) return 0;
  let total = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const d of names) {
    const abs = path.join(dir, d.name);
    try {
      if (d.isDirectory()) total += dirSize(abs, depth + 1);
      else total += fs.statSync(abs).size;
    } catch {}
  }
  return total;
}

/**
 * level.dat'tan dünya adını ve kipini okur.
 *
 * Dosya gzip'li NBT. Tam bir NBT çözücü yazmak yerine açtıktan sonra ihtiyacımız
 * olan birkaç etiketi ham tampondan çekiyoruz: NBT'de her etiket
 * <tip><ad uzunluğu:2><ad><değer> biçiminde olduğu için adı bulup hemen
 * ardından değeri okumak yeterli ve bozuk dosyada da güvenli.
 */
function readLevelDat(file) {
  const out = { name: '', gameMode: null, hardcore: false, lastPlayed: 0 };
  let buf;
  try {
    buf = zlib.gunzipSync(fs.readFileSync(file));
  } catch {
    return out;
  }

  const findTag = (tag) => {
    const nameBuf = Buffer.from(tag, 'utf8');
    let i = 0;
    while (i < buf.length - nameBuf.length - 2) {
      const idx = buf.indexOf(nameBuf, i);
      if (idx < 2) return -1;
      // adın hemen öncesinde 2 baytlık uzunluk ve ondan önce 1 baytlık tip olmalı
      if (buf.readUInt16BE(idx - 2) === nameBuf.length) return idx + nameBuf.length;
      i = idx + 1;
    }
    return -1;
  };

  try {
    const n = findTag('LevelName');
    if (n > 0) {
      const len = buf.readUInt16BE(n);
      if (len > 0 && len < 512) out.name = buf.slice(n + 2, n + 2 + len).toString('utf8');
    }
  } catch {}
  try {
    const g = findTag('GameType');
    if (g > 0) {
      const v = buf.readInt32BE(g);
      out.gameMode = ['survival', 'creative', 'adventure', 'spectator'][v] || null;
    }
  } catch {}
  try {
    const h = findTag('hardcore');
    if (h > 0) out.hardcore = buf.readUInt8(h) === 1;
  } catch {}
  try {
    const l = findTag('LastPlayed');
    if (l > 0) {
      const v = Number(buf.readBigInt64BE(l));
      if (v > 1e12 && v < 4e12) out.lastPlayed = v;
    }
  } catch {}
  return out;
}

/** CurseForge / Modrinth masaüstü uygulamalarının varsayılan profil klasörleri. */
function externalRoots(source) {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  if (source === 'curseforge') {
    return [
      path.join(home, 'curseforge', 'minecraft', 'Instances'),
      path.join(home, 'Documents', 'curseforge', 'minecraft', 'Instances'),
      path.join(home, 'Twitch', 'Minecraft', 'Instances'),
      path.join(appData, 'CurseForge', 'minecraft', 'Instances'),
    ];
  }
  return [
    path.join(appData, 'com.modrinth.theseus', 'profiles'),
    path.join(appData, 'ModrinthApp', 'profiles'),
    path.join(home, '.local', 'share', 'com.modrinth.theseus', 'profiles'),
    path.join(home, '.local', 'share', 'ModrinthApp', 'profiles'),
    path.join(home, '.var', 'app', 'com.modrinth.ModrinthApp', 'data', 'ModrinthApp', 'profiles'),
    path.join(home, 'Library', 'Application Support', 'com.modrinth.theseus', 'profiles'),
  ];
}

function iconFromFile(file) {
  try {
    if (!fs.existsSync(file)) return '';
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > 4 * 1024 * 1024) return '';
    const ext = path.extname(file).slice(1).toLowerCase();
    return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + fs.readFileSync(file).toString('base64');
  } catch {
    return '';
  }
}

/**
 * Harici bir profil klasörünün simgesini arar.
 *
 * CurseForge simgeyi klasörün içine koyuyor, Modrinth App ise kendi önbellek
 * klasörüne (caches/icons) atıp veritabanında tutuyor. Klasörde bir şey yoksa
 * önbellekte profil adıyla eşleşen bir görsel arıyoruz.
 */
function findPackIcon(dir, source, meta) {
  // 1) CurseForge: minecraftinstance.json içindeki profileImagePath
  if (meta && meta.profileImagePath) {
    const got = iconFromFile(String(meta.profileImagePath));
    if (got) return got;
  }
  // 2) CurseForge ayrıca profileImage/ klasörüne koyuyor
  for (const sub of ['profileImage', '.curseclient']) {
    const folder = path.join(dir, sub);
    try {
      const hit = fs.readdirSync(folder).find((n) => /\.(png|jpg|jpeg|webp)$/i.test(n));
      if (hit) {
        const got = iconFromFile(path.join(folder, hit));
        if (got) return got;
      }
    } catch {}
  }
  // 3) klasörün kökünde duran bilinen adlar
  for (const name of ['instance.png', 'icon.png', 'pack.png', 'instance.jpg', 'icon.jpg']) {
    const got = iconFromFile(path.join(dir, name));
    if (got) return got;
  }
  return '';
}

/**
 * Modrinth App simgeleri kendi önbelleğinde SHA1 adlı dosyalarda tutuyor ve
 * hangi profile ait olduğunu SQLite veritabanında saklıyor. Veritabanını
 * okumak yerine, dosyayı ham metin olarak tarayıp profil klasörü adının
 * geçtiği yere yakın bir ikon adı arıyoruz — bulunamazsa simge boş kalır,
 * kullanıcı aktardıktan sonra kendi seçebiliyor.
 */
/**
 * Modrinth App'in app.db dosyasından "profil adı -> ikon dosyası" eşlemesini çıkarır.
 *
 * SQLite satırında alanlar peş peşe duruyor ve ikonun tam yolu profilin
 * GÖRÜNEN adının hemen ardından geliyor:
 *   ...release1.21.11 PVPC:\...\caches\icons\<sha1>.png
 * Görünen ad klasör adından farklı olabildiği için (klasör "X 1.0.0",
 * veritabanı "X") eşlemeyi bir kez çıkarıp sonra esnek eşleştiriyoruz.
 * Tam SQLite çözücü yazmaya değmez; dosya salt okunur açılıyor.
 */
let mrDbCache = null;
function modrinthDbText(appRoot) {
  if (mrDbCache && mrDbCache.root === appRoot) return mrDbCache.txt;
  let txt = '';
  try {
    const db = path.join(appRoot, 'app.db');
    if (fs.existsSync(db)) txt = fs.readFileSync(db).toString('latin1');
  } catch {}
  mrDbCache = { root: appRoot, txt };
  return txt;
}

function modrinthIconFromDb(appRoot, profileFolder) {
  const txt = modrinthDbText(appRoot);
  if (!txt) return '';

  /**
   * Görünen ad klasör adından farklı olabiliyor: klasör "X 1.0.0" iken
   * veritabanında "X" yazıyor. Bu yüzden birkaç varyant deniyoruz.
   */
  const folder = String(profileFolder);
  const variants = [folder];
  const push = (v) => {
    const t = String(v || '').trim();
    if (t && !variants.includes(t)) variants.push(t);
  };
  push(folder.replace(/\s+\d+(\.\d+)*$/, '')); // "Ad 1.0.0" -> "Ad"
  push(folder.replace(/\s*\(\d+\)$/, '')); // "Ad (1)" -> "Ad"
  push(folder.replace(/\s*\(\d+\)$/, '').replace(/\s+\d+(\.\d+)*$/, ''));

  const iconRe = /^[A-Za-z]:\\[^\0\n"]*?[\\/]caches[\\/]icons[\\/]([0-9a-f]{40}\.(?:png|jpg|jpeg|webp))/i;

  for (const name of variants) {
    let from = 0;
    for (;;) {
      const at = txt.indexOf(name, from);
      if (at < 0) break;
      from = at + 1;
      // ad birden çok yerde geçiyor; hemen ardından ikon yolu geleni al
      const after = txt.slice(at + name.length, at + name.length + 260);
      const m = iconRe.exec(after);
      if (m) {
        const got = iconFromFile(path.join(appRoot, 'caches', 'icons', m[1]));
        if (got) return got;
      }
    }
  }
  return '';
}

/** CurseForge App profili: minecraftinstance.json */
function readCursePack(dir) {
  const file = path.join(dir, 'minecraftinstance.json');
  if (!fs.existsSync(file)) return null;
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const mc = j.baseModLoader || {};
  let loader = 'vanilla';
  let loaderVersion = '';
  const forgeName = String(mc.name || '');
  if (/fabric/i.test(forgeName)) {
    loader = 'fabric';
    loaderVersion = String(mc.forgeVersion || '');
  } else if (/neoforge/i.test(forgeName)) {
    loader = 'neoforge';
    loaderVersion = String(mc.forgeVersion || '');
  } else if (/quilt/i.test(forgeName)) {
    loader = 'quilt';
    loaderVersion = String(mc.forgeVersion || '');
  } else if (forgeName) {
    loader = 'forge';
    /* CurseForge "forge-43.5.0" yazıyor; Forge'un kendi sürüm adı ise
     * "1.19.2-43.5.0". Eksik önek indirme adresini 404 yapıyordu. */
    const short = String(mc.name || '').replace(/^forge-/, '');
    const mcv = String(j.baseModLoader && j.baseModLoader.minecraftVersion ? j.baseModLoader.minecraftVersion : j.gameVersion || '').trim();
    loaderVersion = short && mcv && !short.startsWith(mcv + '-') ? `${mcv}-${short}` : short;
  }

  const content = [];
  for (const m of j.installedAddons || []) {
    const f = m.installedFile || {};
    if (!f.fileName) continue;
    content.push({
      source: 'curseforge',
      type: 'mod',
      projectId: String(m.addonID || ''),
      versionId: String(f.id || ''),
      name: (m.name || f.fileName).toString(),
      fileName: f.fileName,
      file: 'mods/' + f.fileName,
      size: f.fileLength || 0,
      url: f.downloadUrl || '',
    });
  }

  return {
    name: j.name || path.basename(dir),
    mcVersion: (j.gameVersion || (j.baseModLoader && j.baseModLoader.minecraftVersion) || '').toString(),
    loader,
    loaderVersion,
    modCount: content.length,
    iconUrl: findPackIcon(dir, 'curseforge', j),
    content,
  };
}

/**
 * Profilin sürümünü ve loader'ını klasörün kendisinden çıkarır.
 *
 * Modrinth App profil bilgisini SQLite veritabanında tutuyor, klasöre meta dosyası
 * bırakmıyor. Ama oyun bir kez açıldıysa logs/latest.log'un ilk satırı tam olarak
 * gerekeni yazıyor:
 *   "Loading Minecraft 1.21.1 with Fabric Loader 0.18.4"
 * Forge/NeoForge ise başlatma argümanlarını günlüğe basıyor.
 * Günlük yoksa işaret klasörlerinden (.fabric gibi) en azından loader'ı buluyoruz.
 */
function sniffProfile(dir) {
  const out = { mcVersion: '', loader: '', loaderVersion: '' };

  let head = '';
  for (const rel of ['logs/latest.log', 'logs/debug.log']) {
    try {
      const f = path.join(dir, rel.replace('/', path.sep));
      if (!fs.existsSync(f)) continue;
      const fd = fs.openSync(f, 'r');
      const buf = Buffer.alloc(16384);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      head = buf.slice(0, n).toString('utf8');
      if (head) break;
    } catch {}
  }

  if (head) {
    let m = /Loading Minecraft ([\w.\-]+) with (Fabric|Quilt) Loader ([\w.\-+]+)/i.exec(head);
    if (m) {
      out.mcVersion = m[1];
      out.loader = m[2].toLowerCase();
      out.loaderVersion = m[3];
    }
    if (!out.mcVersion) {
      m = /--fml\.mcVersion,?\s*([\w.\-]+)/i.exec(head);
      if (m) out.mcVersion = m[1];
    }
    if (!out.loader) {
      m = /--fml\.neoForgeVersion,?\s*([\w.\-+]+)/i.exec(head);
      if (m) {
        out.loader = 'neoforge';
        out.loaderVersion = m[1];
      } else {
        m = /--fml\.forgeVersion,?\s*([\w.\-+]+)/i.exec(head);
        if (m) {
          out.loader = 'forge';
          out.loaderVersion = m[1];
        }
      }
    }
    if (!out.mcVersion) {
      m = /Loading Minecraft ([\w.\-]+)/i.exec(head);
      if (m) out.mcVersion = m[1];
    }
  }

  // günlük yoksa en azından loader'ı işaret klasörlerinden bul
  if (!out.loader) {
    if (fs.existsSync(path.join(dir, '.fabric'))) out.loader = 'fabric';
    else if (fs.existsSync(path.join(dir, '.quilt'))) out.loader = 'quilt';
    else if (fs.existsSync(path.join(dir, '.neoforge'))) out.loader = 'neoforge';
    else if (fs.existsSync(path.join(dir, '.forge'))) out.loader = 'forge';
  }
  return out;
}

/** Klasördeki mod/kaynak paketi sayısı (liste yoksa kabaca bilgi için). */
function countMods(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'mods')).filter((f) => /\.jar(\.disabled)?$/i.test(f)).length;
  } catch {
    return 0;
  }
}

/** Modrinth App profili. */
function readModrinthPack(dir) {
  const file = path.join(dir, 'profile.json');
  if (!fs.existsSync(file)) {
    // Meta dosyası yok: klasörün kendisinden çıkar.
    if (!fs.existsSync(path.join(dir, 'mods')) && !fs.existsSync(path.join(dir, 'options.txt'))) return null;
    const s = sniffProfile(dir);
    return {
      name: path.basename(dir),
      mcVersion: s.mcVersion,
      loader: s.loader || 'vanilla',
      loaderVersion: s.loaderVersion,
      modCount: countMods(dir),
      iconUrl: findPackIcon(dir, 'modrinth') || modrinthIconFromDb(path.dirname(path.dirname(dir)), path.basename(dir)),
      content: [],
    };
  }
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const meta = j.metadata || j;
  const loaderRaw = String((meta.loader && meta.loader.type) || meta.loader || '').toLowerCase();
  const sniffed = sniffProfile(dir);
  const loader = ['fabric', 'forge', 'neoforge', 'quilt'].includes(loaderRaw)
    ? loaderRaw
    : sniffed.loader || 'vanilla';
  return {
    name: meta.name || j.name || path.basename(dir),
    mcVersion: String(meta.game_version || meta.gameVersion || '') || sniffed.mcVersion,
    loader,
    loaderVersion:
      String((meta.loader_version && meta.loader_version.id) || meta.loaderVersion || '') || sniffed.loaderVersion,
    modCount: countMods(dir),
    iconUrl: findPackIcon(dir, 'modrinth') || modrinthIconFromDb(path.dirname(path.dirname(dir)), path.basename(dir)),
    content: [],
  };
}

/** Ad/dosya adını karşılaştırmak için sadeleştirir. */
function normKey(v) {
  return String(v || '')
    .toLowerCase()
    .replace(/\.(jar|zip|disabled)$/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

/** Bir jar dosya adından sürüm/loader eklerini atıp mod adını çıkarır. */
function modKeyFromFile(name) {
  let base = String(name || '').replace(/\.(jar|zip)(\.disabled)?$/i, '');
  // "architectury-13.0.11-neoforge" -> "architectury"
  base = base.split(/[-_+]/)[0];
  return normKey(base);
}

/**
 * Bu aday içerik profilde zaten var mı? Kaynaklar arası eşleştirme yapar:
 * önce proje kimliği, sonra sha1, sonra dosya/proje adı.
 */
function skipIfInstalled(profile, cand) {
  const list = profile.content || [];
  const vProject = String((cand.version && cand.version.projectId) || (cand.project && cand.project.id) || '');
  const vSha = cand.version && cand.version.file ? cand.version.file.sha1 : null;
  const vFile = cand.version && cand.version.file ? cand.version.file.name : '';
  const vName = (cand.project && cand.project.title) || (cand.version && cand.version.name) || '';

  for (const c of list) {
    if (c.type !== (cand.type || 'mod')) continue;
    if (vProject && String(c.projectId) === vProject) return c;
    if (vSha && c.sha1 && c.sha1 === vSha) return c;
    if (vFile && c.fileName && normKey(c.fileName) === normKey(vFile)) return c;
    if (vFile && c.fileName && modKeyFromFile(c.fileName) && modKeyFromFile(c.fileName) === modKeyFromFile(vFile)) return c;
    if (vName && c.name && normKey(c.name) === normKey(vName)) return c;
  }
  return null;
}

function makeContentEntry(c, rel) {
  return {
    uid: crypto.randomBytes(6).toString('hex'),
    source: c.source || 'unknown',
    type: c.type || 'mod',
    projectId: c.projectId || '',
    versionId: c.versionId || '',
    name: c.name || path.basename(rel),
    icon: c.icon || '',
    fileName: c.fileName || path.basename(rel),
    file: rel,
    versionNumber: c.versionNumber || '',
    size: c.size || 0,
    sha1: c.sha1 || null,
    url: c.url || '',
    disabled: !!c.disabled,
    isDependency: !!c.isDependency,
    installedAt: Date.now(),
  };
}

/**
 * Paket içindeki göreli bir yolu profil klasörüne güvenle bağlar.
 *
 * Paketler dışarıdan geliyor ve içindeki yol alanına güvenilemez: "../../.." ile
 * başlayan bir yol dosyayı profilin dışına, örneğin Windows Başlangıç klasörüne
 * yazdırabilir. Sürücü harfi, mutlak yol ve üst klasöre çıkan her şey reddedilir.
 *
 * Not: startsWith karşılaştırması ayırıcıyla birlikte yapılıyor; aksi halde
 * ".../instances/profil" ile ".../instances/profil-kotu" aynı sayılırdı.
 */
function safeJoin(baseDir, rel) {
  const clean = String(rel == null ? '' : rel)
    .replace(/\\/g, '/')
    .trim();
  /**
   * Mutlak yol sessizce göreliye çevrilmez, reddedilir: geçerli hiçbir paket
   * mutlak yol kullanmaz, kullanan paket zaten bir şey denemektedir.
   */
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.includes('\0')) {
    throw new Error('Paket güvenli olmayan bir dosya yolu içeriyor: ' + rel);
  }
  const base = path.resolve(baseDir);
  const dest = path.resolve(base, clean);
  if (dest !== base && !dest.startsWith(base + path.sep)) {
    throw new Error('Paket güvenli olmayan bir dosya yolu içeriyor: ' + rel);
  }
  return dest;
}

/**
 * .mrpack biçiminin izin verdiği indirme adresleri (Modrinth şartnamesi) artı
 * CurseForge CDN'i. Paket, dosyayı istediği yerden indirtemesin diye sınırlı.
 * Yeni bir kaynak gerekirse listeye eklemek yeterli.
 */
const ALLOWED_DOWNLOAD_HOSTS = [
  'cdn.modrinth.com',
  'api.modrinth.com',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'gitlab.com',
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
  'media.forgecdn.net',
];

function checkDownloadUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error('Geçersiz indirme adresi: ' + url);
  }
  if (u.protocol !== 'https:') throw new Error('Yalnızca https adresleri indirilir: ' + url);
  const host = u.hostname.toLowerCase();
  const ok = ALLOWED_DOWNLOAD_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  if (!ok) throw new Error('İzin verilmeyen indirme adresi: ' + host);
  return u.toString();
}

function addFolderToZip(zip, absPath, zipPath) {
  const st = fs.statSync(absPath);
  if (st.isFile()) {
    zip.addLocalFile(absPath, path.dirname(zipPath));
    return;
  }
  for (const entry of fs.readdirSync(absPath)) {
    addFolderToZip(zip, path.join(absPath, entry), zipPath + '/' + entry);
  }
}

function extractOverrides(zip, destDir, prefixes) {
  for (const e of zip.getEntries()) {
    const name = e.entryName.replace(/\\/g, '/');
    const prefix = prefixes.find((p) => name.startsWith(p));
    if (!prefix) continue;
    const rel = name.slice(prefix.length);
    if (!rel || e.isDirectory) continue;
    let dest;
    try {
      dest = safeJoin(destDir, rel); // zip-slip guard
    } catch {
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.writeFileSync(dest, e.getData());
    } catch {}
  }
}

module.exports = {
  readCursePack,
  skipIfInstalled,
  modKeyFromFile,
  Profiles,
  CONTENT_DIRS,
  sanitize,
  resolveContentKind,
  safeJoin,
  checkDownloadUrl,
  PMLPACK_MANIFEST,
  PMLPACK_EXT,
};
