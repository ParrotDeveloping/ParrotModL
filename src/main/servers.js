'use strict';
/**
 * Yerel Minecraft sunucuları: oluşturma, kurma, çalıştırma, konsol, ayarlar.
 *
 * Her sunucu <veri klasörü>/servers/<id> altında duruyor; liste
 * servers.json'da. Türler: vanilla, paper, fabric, forge, neoforge.
 *  - vanilla : Mojang'ın server.jar'ı
 *  - paper   : PaperMC "Fill" API'sinden en yeni kararlı yapı
 *  - fabric  : Fabric'in hazır sunucu başlatıcı jar'ı
 *  - forge / neoforge : resmi kurucu "--installServer" ile çalıştırılır;
 *    yeni sürümler libraries/.../win_args.txt üretir, eskiler bir jar.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const net = require('./net');
const P = require('./paths');
const mojang = require('./game/mojang');
const loaders = require('./game/loaders');
const javaMgr = require('./game/java');
const upnp = require('./upnp');

const TYPES = ['vanilla', 'paper', 'fabric', 'forge', 'neoforge'];
const PAPER = 'https://fill.papermc.io/v3/projects/paper';
const FABRIC = 'https://meta.fabricmc.net/v2';
const MAX_LOG = 1500;

const DEFAULT_PROPS = {
  motd: 'ParrotModL sunucusu',
  'server-port': 25565,
  'max-players': 10,
  'online-mode': true,
  pvp: true,
  difficulty: 'normal',
  gamemode: 'survival',
  'white-list': false,
  'view-distance': 10,
  'simulation-distance': 10,
  'spawn-protection': 0,
  'allow-flight': true,
};

function serversRoot() {
  const d = path.join(P.root(), 'servers');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const listFile = () => path.join(P.root(), 'servers.json');

// ------------------------------------------------------------ server.properties
function parseProps(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Var olan dosyadaki sırayı ve yorumları koruyarak değerleri günceller. */
function writeProps(file, patch) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {}
  const lines = text ? text.split(/\r?\n/) : ['#Minecraft server properties (ParrotModL)'];
  const left = new Map(Object.entries(patch).map(([k, v]) => [k, String(v).replace(/[\r\n]/g, ' ')]));
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([^#=\s][^=]*?)\s*=/.exec(lines[i]);
    if (m && left.has(m[1])) {
      lines[i] = `${m[1]}=${left.get(m[1])}`;
      left.delete(m[1]);
    }
  }
  for (const [k, v] of left) lines.push(`${k}=${v}`);
  fs.writeFileSync(file, lines.filter((l, i) => l || i < lines.length - 1).join('\n') + '\n');
}

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      // Hyper-V / WSL / sanal makine bağdaştırıcıları arkadaşlar için anlamsız
      if (/vEthernet|VirtualBox|VMware|WSL|Loopback/i.test(name)) continue;
      // Radmin VPN / Hamachi / ZeroTier / Tailscale gibi sanal ağları ayrıca işaretle
      const vpn = /radmin|hamachi|zerotier|tailscale|wireguard|vpn/i.test(name) ? name : '';
      out.push({ name, ip: a.address, vpn });
    }
  }
  return out;
}

class Servers {
  constructor({ send }) {
    this.send = send || (() => {});
    this.list = [];
    this.procs = new Map(); // id -> { child, status, players:Set, stopTimer }
    this.logs = new Map(); // id -> string[]
    this.pending = new Map(); // id -> satır tamponu (toplu gönderim)
    this.installing = new Map(); // id -> { percent, stage }
    this.mapped = new Map(); // id -> port (UPnP)
    this.load();
  }

  // -------------------------------------------------------------- kayıt
  load() {
    try {
      const j = JSON.parse(fs.readFileSync(listFile(), 'utf8'));
      this.list = Array.isArray(j) ? j : [];
    } catch {
      this.list = [];
    }
  }
  save() {
    fs.writeFileSync(listFile(), JSON.stringify(this.list, null, 2));
  }
  dir(id) {
    return path.join(serversRoot(), id);
  }
  require(id) {
    const s = this.list.find((x) => x.id === id);
    if (!s) throw new Error('Sunucu bulunamadı.');
    return s;
  }
  view(s) {
    const proc = this.procs.get(s.id);
    const inst = this.installing.get(s.id);
    let props = {};
    try {
      props = parseProps(fs.readFileSync(path.join(this.dir(s.id), 'server.properties'), 'utf8'));
    } catch {}
    return {
      ...s,
      status: inst ? 'installing' : proc ? proc.status : s.installed ? 'stopped' : 'notInstalled',
      install: inst || null,
      players: proc ? [...proc.players] : [],
      port: Number(props['server-port']) || s.port || 25565,
      motd: props.motd || '',
      maxPlayers: Number(props['max-players']) || 20,
      upnp: this.mapped.has(s.id),
    };
  }
  all() {
    return this.list.map((s) => this.view(s));
  }
  get(id) {
    return this.view(this.require(id));
  }

  emit(id, payload) {
    this.send('server:event', { id, ...payload });
  }

  log(id, line) {
    const arr = this.logs.get(id) || [];
    arr.push(line);
    if (arr.length > MAX_LOG) arr.splice(0, arr.length - MAX_LOG);
    this.logs.set(id, arr);
    // açılışta saniyede yüzlerce satır gelebiliyor: 80 ms'de bir toplu gönder
    let buf = this.pending.get(id);
    if (!buf) {
      buf = [];
      this.pending.set(id, buf);
      setTimeout(() => {
        this.pending.delete(id);
        this.emit(id, { type: 'log', lines: buf });
      }, 80);
    }
    buf.push(line);
  }
  getLog(id) {
    return this.logs.get(id) || [];
  }

  /** Bu sunucu türü için seçilebilecek Minecraft sürümleri (yeniden eskiye). */
  async gameVersions(type) {
    const releases = (await mojang.listVersions({ snapshots: false }))
      .filter((v) => v.type === 'release')
      .map((v) => v.id);
    if (type === 'vanilla') return releases;
    if (type === 'paper') {
      const j = await net.getJson(PAPER);
      const all = new Set(
        Object.values(j.versions || {})
          .flat()
          .filter((v) => !/(rc|pre|snapshot)/i.test(v))
      );
      return releases.filter((v) => all.has(v));
    }
    if (type === 'fabric') {
      const games = await net.getJson(`${FABRIC}/versions/game`);
      const ok = new Set(games.filter((g) => g.stable).map((g) => g.version));
      return releases.filter((v) => ok.has(v));
    }
    const supported = await loaders.supportedGameVersions(type);
    const ok = new Set((supported || []).map((x) => (typeof x === 'string' ? x : x.version || x.id)));
    return releases.filter((v) => ok.has(v));
  }

  // -------------------------------------------------------------- oluşturma
  create({ name, type, mcVersion, loaderVersion, ram, port, eula, motd, onlineMode }) {
    if (!TYPES.includes(type)) throw new Error('Bilinmeyen sunucu türü.');
    if (!mcVersion) throw new Error('Minecraft sürümü seçilmedi.');
    if (['fabric', 'forge', 'neoforge'].includes(type) && !loaderVersion) throw new Error('Loader sürümü seçilmedi.');
    if (!eula) throw new Error('Sunucu kurmak için Minecraft EULA kabul edilmeli.');
    const id = crypto.randomBytes(5).toString('hex');
    const s = {
      id,
      name: String(name || '').trim().slice(0, 60) || `${type} ${mcVersion}`,
      type,
      mcVersion,
      loaderVersion: loaderVersion || '',
      ram: Math.max(512, Math.min(65536, Number(ram) || 2048)),
      createdAt: Date.now(),
      installed: false,
    };
    fs.mkdirSync(this.dir(id), { recursive: true });
    fs.writeFileSync(
      path.join(this.dir(id), 'eula.txt'),
      '# Kabul eden: ParrotModL kullanıcısı (https://aka.ms/MinecraftEULA)\neula=true\n'
    );
    writeProps(path.join(this.dir(id), 'server.properties'), {
      ...DEFAULT_PROPS,
      'server-port': Number(port) || 25565,
      motd: motd || s.name,
      'online-mode': onlineMode !== false,
    });
    this.list.push(s);
    this.save();
    this.install(id).catch(() => {});
    return this.view(s);
  }

  async install(id) {
    const s = this.require(id);
    if (this.installing.has(id)) return;
    const dir = this.dir(id);
    // her indirme parçasında değil, yalnız yüzde ya da aşama değişince bildir
    const step = (stage, percent) => {
      const prev = this.installing.get(id);
      const next = { stage, percent: Math.round(percent) };
      this.installing.set(id, next);
      if (prev && prev.stage === next.stage && prev.percent === next.percent) return;
      this.emit(id, { type: 'status', server: this.view(s) });
    };
    const say = (line) => this.log(id, `[ParrotModL] ${line}`);
    step('Hazırlanıyor', 1);
    try {
      const vj = await mojang.getVersionJson(s.mcVersion);
      const need = javaMgr.requiredMajor(vj);
      step(`Java ${need} hazırlanıyor`, 4);
      const java = await javaMgr.ensure(need, { autoDownload: true }, (p) => step(p.stage, 4 + (p.percent || 0) * 0.2));
      s.javaPath = java.path;
      say(`Java ${java.major}: ${java.path}`);

      const dl = async (url, dest, label, size) => {
        let got = 0;
        await net.download({ url, dest, size: size || null }, (n) => {
          got += n;
          if (size) step(label, 25 + (got / size) * 65);
        });
      };

      if (s.type === 'vanilla') {
        const srv = vj.downloads && vj.downloads.server;
        if (!srv) throw new Error(`${s.mcVersion} için resmi sunucu dosyası yok.`);
        step('Sunucu indiriliyor', 25);
        await net.download({ url: srv.url, dest: path.join(dir, 'server.jar'), sha1: srv.sha1, size: srv.size });
        s.launch = { jar: 'server.jar' };
      } else if (s.type === 'paper') {
        step('Paper yapısı aranıyor', 22);
        const b = await net.getJson(`${PAPER}/versions/${encodeURIComponent(s.mcVersion)}/builds/latest`);
        const d = b && b.downloads && b.downloads['server:default'];
        if (!d || !d.url) throw new Error(`${s.mcVersion} için Paper yapısı bulunamadı.`);
        say(`Paper yapı #${b.id} (${b.channel})`);
        await dl(d.url, path.join(dir, 'server.jar'), 'Paper indiriliyor', d.size);
        s.loaderVersion = String(b.id);
        s.launch = { jar: 'server.jar' };
      } else if (s.type === 'fabric') {
        step('Fabric kurucusu aranıyor', 22);
        const inst = await net.getJson(`${FABRIC}/versions/installer`);
        const installer = (inst.find((x) => x.stable) || inst[0]).version;
        const url = `${FABRIC}/versions/loader/${encodeURIComponent(s.mcVersion)}/${encodeURIComponent(
          s.loaderVersion
        )}/${encodeURIComponent(installer)}/server/jar`;
        step('Fabric sunucusu indiriliyor', 30);
        await net.download({ url, dest: path.join(dir, 'server.jar') });
        s.launch = { jar: 'server.jar' };
      } else {
        // forge / neoforge
        const lv = s.type === 'forge' ? await loaders.resolveForgeVersion(s.mcVersion, s.loaderVersion, say) : s.loaderVersion;
        s.loaderVersion = lv;
        const installer = path.join(dir, `${s.type}-installer.jar`);
        step(`${s.type} kurucusu indiriliyor`, 25);
        await net.download({ url: loaders.forgeInstallerUrl(s.type, lv), dest: installer });
        step(`${s.type} kuruluyor (birkaç dakika sürebilir)`, 40);
        const run = (flag) =>
          new Promise((resolve, reject) => {
            const child = spawn(java.path, ['-jar', installer, flag], { cwd: dir, windowsHide: true });
            let lines = 0;
            const onData = (d) => {
              for (const l of String(d).split(/\r?\n/)) {
                if (!l.trim()) continue;
                lines++;
                this.log(id, l.slice(0, 400));
                step(`${s.type} kuruluyor`, Math.min(92, 40 + lines / 25));
              }
            };
            child.stdout.on('data', onData);
            child.stderr.on('data', onData);
            child.on('error', reject);
            child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Kurucu ${code} koduyla çıktı.`))));
          });
        try {
          await run('--installServer');
        } catch (e) {
          say('Alternatif kurulum parametresi deneniyor');
          await run('--install-server');
        }
        try {
          fs.unlinkSync(installer);
          fs.unlinkSync(installer + '.log');
        } catch {}
        s.launch = detectForgeLaunch(dir);
        if (!s.launch) throw new Error('Kurulum bitti ama başlatma dosyası bulunamadı.');
      }
      s.installed = true;
      s.installError = '';
      say('Kurulum tamamlandı. Sunucuyu başlatabilirsin.');
    } catch (e) {
      s.installError = e.message;
      say('Kurulum başarısız: ' + e.message);
    } finally {
      this.installing.delete(id);
      this.save();
      this.emit(id, { type: 'status', server: this.view(s) });
    }
  }

  // -------------------------------------------------------------- çalıştırma
  async start(id) {
    const s = this.require(id);
    if (this.procs.has(id)) return this.view(s);
    if (!s.installed || !s.launch) throw new Error('Sunucu henüz kurulmadı.');
    const dir = this.dir(id);
    const props = parseProps(fs.readFileSync(path.join(dir, 'server.properties'), 'utf8'));
    const port = Number(props['server-port']) || 25565;
    for (const [otherId, p] of this.procs) {
      const o = this.list.find((x) => x.id === otherId);
      if (o && this.view(o).port === port && p) throw new Error(`${port} portunu "${o.name}" kullanıyor.`);
    }
    // Java sonradan silinmiş olabilir
    let javaPath = s.javaPath;
    if (!javaPath || !fs.existsSync(javaPath)) {
      const vj = await mojang.getVersionJson(s.mcVersion);
      javaPath = (await javaMgr.ensure(javaMgr.requiredMajor(vj), { autoDownload: true })).path;
      s.javaPath = javaPath;
      this.save();
    }
    const mem = [`-Xms${Math.min(1024, s.ram)}M`, `-Xmx${s.ram}M`];
    const args = s.launch.argsFile
      ? [...mem, `@${s.launch.argsFile}`, 'nogui']
      : [...mem, '-jar', s.launch.jar, 'nogui'];
    this.logs.set(id, []);
    this.log(id, `[ParrotModL] Başlatılıyor: ${s.name} (${s.type} ${s.mcVersion}, ${s.ram} MB)`);
    const child = spawn(javaPath, args, { cwd: dir, windowsHide: true });
    const proc = { child, status: 'starting', players: new Set(), stopTimer: null };
    this.procs.set(id, proc);
    const setStatus = (st) => {
      proc.status = st;
      this.emit(id, { type: 'status', server: this.view(s) });
    };
    let rest = '';
    const onData = (d) => {
      const parts = (rest + String(d)).split(/\r?\n/);
      rest = parts.pop();
      for (const l of parts) {
        if (!l) continue;
        this.log(id, l);
        if (proc.status === 'starting' && /Done \([\d.,]+s\)!/.test(l)) setStatus('running');
        let m = /: (\w{1,16}) joined the game/.exec(l);
        if (m) {
          proc.players.add(m[1]);
          setStatus(proc.status);
        }
        m = /: (\w{1,16}) left the game/.exec(l);
        if (m) {
          proc.players.delete(m[1]);
          setStatus(proc.status);
        }
        if (/FAILED TO BIND TO PORT/i.test(l)) this.log(id, `[ParrotModL] ${port} portu başka bir program tarafından kullanılıyor.`);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => this.log(id, `[ParrotModL] Başlatılamadı: ${e.message}`));
    child.on('close', (code) => {
      if (rest) this.log(id, rest);
      clearTimeout(proc.stopTimer);
      this.procs.delete(id);
      this.log(id, `[ParrotModL] Sunucu kapandı (kod ${code}).`);
      this.unmap(id).catch(() => {});
      this.emit(id, { type: 'status', server: this.view(s) });
    });
    s.lastStarted = Date.now();
    this.save();
    setStatus('starting');
    return this.view(s);
  }

  command(id, cmd) {
    const proc = this.procs.get(id);
    if (!proc) throw new Error('Sunucu çalışmıyor.');
    const line = String(cmd || '').replace(/^\//, '').replace(/[\r\n]/g, ' ').trim();
    if (!line) return false;
    this.log(id, `> ${line}`);
    proc.child.stdin.write(line + '\n');
    return true;
  }

  /** Düzgün kapat ("stop"); 40 sn içinde kapanmazsa zorla. */
  stop(id, { force = false } = {}) {
    const proc = this.procs.get(id);
    if (!proc) return false;
    if (force) {
      try {
        proc.child.kill();
      } catch {}
      return true;
    }
    if (proc.status === 'stopping') return true;
    proc.status = 'stopping';
    this.emit(id, { type: 'status', server: this.get(id) });
    try {
      proc.child.stdin.write('stop\n');
    } catch {}
    proc.stopTimer = setTimeout(() => {
      try {
        proc.child.kill();
      } catch {}
    }, 40000);
    return true;
  }

  async stopAll() {
    const ids = [...this.procs.keys()];
    for (const id of ids) this.stop(id);
    await Promise.all(
      ids.map(
        (id) =>
          new Promise((r) => {
            const p = this.procs.get(id);
            if (!p) return r();
            p.child.once('close', r);
            setTimeout(r, 15000);
          })
      )
    );
    await Promise.all([...this.mapped.keys()].map((id) => this.unmap(id).catch(() => {})));
  }

  // -------------------------------------------------------------- ayarlar
  getSettings(id) {
    const s = this.require(id);
    let props = {};
    try {
      props = parseProps(fs.readFileSync(path.join(this.dir(id), 'server.properties'), 'utf8'));
    } catch {}
    return { name: s.name, ram: s.ram, props };
  }

  updateSettings(id, { name, ram, props }) {
    const s = this.require(id);
    if (name !== undefined) s.name = String(name).trim().slice(0, 60) || s.name;
    if (ram !== undefined) s.ram = Math.max(512, Math.min(65536, Number(ram) || s.ram));
    if (props && typeof props === 'object') {
      const clean = {};
      for (const [k, v] of Object.entries(props)) {
        if (/^[a-z0-9\-.]+$/i.test(k)) clean[k] = v;
      }
      writeProps(path.join(this.dir(id), 'server.properties'), clean);
    }
    this.save();
    const v = this.view(s);
    this.emit(id, { type: 'status', server: v });
    return v;
  }

  remove(id) {
    if (this.procs.has(id)) throw new Error('Önce sunucuyu durdur.');
    if (this.installing.has(id)) throw new Error('Kurulum sürerken silinemez.');
    this.require(id);
    fs.rmSync(this.dir(id), { recursive: true, force: true });
    this.list = this.list.filter((x) => x.id !== id);
    this.logs.delete(id);
    this.save();
    return true;
  }

  folder(id) {
    this.require(id);
    return this.dir(id);
  }

  // -------------------------------------------------------------- mod / plugin
  /**
   * Paper sunucularda eklentiler "plugins", Fabric/Forge/NeoForge'da modlar
   * "mods" klasöründe. Liste klasörün aynası; Modrinth'ten kurulanların adı,
   * simgesi ve sürümü ayrıca saklanıyor.
   */
  contentInfo(s) {
    if (s.type === 'paper') return { dir: 'plugins', kind: 'plugin', loaders: ['paper', 'spigot', 'bukkit'] };
    if (['fabric', 'forge', 'neoforge'].includes(s.type)) return { dir: 'mods', kind: 'mod', loaders: [s.type] };
    return null;
  }

  listContent(id) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) return { supported: false, items: [] };
    const dir = path.join(this.dir(id), info.dir);
    const meta = s.content || {};
    let files = [];
    try {
      files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.jar(\.disabled)?$/i.test(e.name));
    } catch {}
    const items = files.map((e) => {
      const disabled = /\.disabled$/i.test(e.name);
      const file = disabled ? e.name.slice(0, -'.disabled'.length) : e.name;
      const m = meta[file] || {};
      let size = 0;
      try {
        size = fs.statSync(path.join(dir, e.name)).size;
      } catch {}
      return { file, disabled, size, name: m.title || file.replace(/\.jar$/i, ''), icon: m.icon || '', version: m.version || '', projectId: m.projectId || '' };
    });
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { supported: true, kind: info.kind, dir: info.dir, items };
  }

  toggleContent(id, file) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) throw new Error('Bu sunucu türü mod/plugin desteklemiyor.');
    const base = path.join(this.dir(id), info.dir, path.basename(String(file)));
    if (fs.existsSync(base)) fs.renameSync(base, base + '.disabled');
    else if (fs.existsSync(base + '.disabled')) fs.renameSync(base + '.disabled', base);
    return this.listContent(id);
  }

  removeContent(id, file) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) throw new Error('Bu sunucu türü mod/plugin desteklemiyor.');
    const name = path.basename(String(file));
    const base = path.join(this.dir(id), info.dir, name);
    for (const f of [base, base + '.disabled']) {
      try {
        fs.unlinkSync(f);
      } catch {}
    }
    if (s.content) delete s.content[name];
    this.save();
    return this.listContent(id);
  }

  /** Modrinth'te bu sunucuya uyan mod/plugin arar. */
  async searchContent(id, { query = '', offset = 0 } = {}) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) return { total: 0, hits: [] };
    const facets =
      info.kind === 'plugin'
        ? [['project_type:plugin'], info.loaders.map((l) => 'categories:' + l), ['versions:' + s.mcVersion]]
        : [['project_type:mod'], ['categories:' + s.type], ['versions:' + s.mcVersion], ['server_side:required', 'server_side:optional']];
    const url =
      `https://api.modrinth.com/v2/search?limit=20&offset=${Number(offset) || 0}` +
      `&index=${query ? 'relevance' : 'downloads'}&query=${encodeURIComponent(query)}` +
      `&facets=${encodeURIComponent(JSON.stringify(facets))}`;
    const r = await net.getJson(url);
    return {
      total: r.total_hits || 0,
      hits: (r.hits || []).map((h) => ({
        id: h.project_id,
        slug: h.slug,
        title: h.title,
        description: h.description,
        icon: h.icon_url || '',
        author: h.author,
        downloads: h.downloads,
      })),
    };
  }

  /** Projenin bu sunucuya uyan en yeni sürümünü (ve zorunlu bağımlılıklarını) kurar. */
  async installContent(id, projectId, depth = 0, seen = new Set()) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) throw new Error('Bu sunucu türü mod/plugin desteklemiyor.');
    if (seen.has(projectId)) return [];
    seen.add(projectId);
    const installed = Object.values(s.content || {}).some((m) => m.projectId === projectId);
    if (installed && depth > 0) return [];
    const qs =
      `loaders=${encodeURIComponent(JSON.stringify(info.loaders))}` +
      `&game_versions=${encodeURIComponent(JSON.stringify([s.mcVersion]))}`;
    const versions = await net.getJson(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version?${qs}`);
    const v = versions.find((x) => x.version_type === 'release') || versions[0];
    if (!v) throw new Error(`Bu proje ${s.mcVersion} ${info.kind === 'plugin' ? 'Paper' : s.type} için sürüm yayınlamamış.`);
    const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
    if (!file || !/^https:\/\/cdn\.modrinth\.com\//.test(file.url)) throw new Error('İndirilecek dosya bulunamadı.');
    const dir = path.join(this.dir(id), info.dir);
    fs.mkdirSync(dir, { recursive: true });
    const name = path.basename(file.filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    // aynı projenin eski sürümünü kaldır
    for (const [f, m] of Object.entries(s.content || {})) {
      if (m.projectId === projectId && f !== name) {
        for (const p of [path.join(dir, f), path.join(dir, f + '.disabled')]) {
          try {
            fs.unlinkSync(p);
          } catch {}
        }
        delete s.content[f];
      }
    }
    await net.download({ url: file.url, dest: path.join(dir, name), sha1: file.hashes && file.hashes.sha1, size: file.size });
    let title = name;
    let icon = '';
    try {
      const p = await net.getJson(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}`);
      title = p.title || title;
      icon = p.icon_url || '';
    } catch {}
    s.content = s.content || {};
    s.content[name] = { projectId, title, icon, version: v.version_number || '' };
    this.save();
    const done = [title];
    if (depth < 3) {
      for (const d of v.dependencies || []) {
        if (d.dependency_type !== 'required' || !d.project_id) continue;
        try {
          done.push(...(await this.installContent(id, d.project_id, depth + 1, seen)));
        } catch {}
      }
    }
    return done;
  }

  /** Bilgisayardan seçilen .jar dosyalarını mods/plugins klasörüne kopyalar. */
  addContentFiles(id, files) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    if (!info) throw new Error('Bu sunucu türü mod/plugin desteklemiyor.');
    const dir = path.join(this.dir(id), info.dir);
    fs.mkdirSync(dir, { recursive: true });
    let n = 0;
    for (const f of files || []) {
      if (!/\.jar$/i.test(f)) continue;
      try {
        fs.copyFileSync(f, path.join(dir, path.basename(f)));
        n++;
      } catch {}
    }
    return n;
  }

  contentFolder(id) {
    const s = this.require(id);
    const info = this.contentInfo(s);
    const d = path.join(this.dir(id), info ? info.dir : '');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  // -------------------------------------------------------------- erişim
  async access(id) {
    const v = this.get(id);
    const lan = lanAddresses();
    let publicIp = '';
    try {
      publicIp = (await net.getJson('https://api.ipify.org?format=json', { timeout: 6000 })).ip || '';
    } catch {}
    return { port: v.port, lan, publicIp, upnp: this.mapped.has(id) };
  }

  /** Modemde portu UPnP ile açar; olmuyorsa nedenini anlaşılır döndürür. */
  async openPublic(id) {
    const v = this.get(id);
    upnp.reset();
    let svc;
    try {
      svc = await upnp.gateway();
    } catch (e) {
      return { ok: false, reason: 'noUpnp' };
    }
    let routerIp = '';
    try {
      routerIp = await upnp.externalIp();
    } catch {}
    if (routerIp && upnp.isPrivateIp(routerIp)) {
      // modemin kendi dış adresi bile özel: operatör NAT'ı (CGNAT) ya da çift modem
      return { ok: false, reason: 'cgnat', routerIp };
    }
    try {
      await upnp.addMapping(v.port, `ParrotModL ${v.name}`.slice(0, 40));
    } catch (e) {
      return { ok: false, reason: 'refused', detail: e.message };
    }
    this.mapped.set(id, v.port);
    let publicIp = routerIp;
    if (!publicIp) {
      try {
        publicIp = (await net.getJson('https://api.ipify.org?format=json', { timeout: 6000 })).ip;
      } catch {}
    }
    this.emit(id, { type: 'status', server: this.get(id) });
    return { ok: true, address: publicIp ? `${publicIp}:${v.port}` : '', localIp: svc.localIp };
  }

  async unmap(id) {
    const port = this.mapped.get(id);
    if (!port) return;
    this.mapped.delete(id);
    try {
      await upnp.removeMapping(port);
    } catch {}
  }

  /** Sunucu internetten görünüyor mu? mcsrvstat.us üzerinden dışarıdan sorar. */
  async checkPublic(id) {
    const v = this.get(id);
    const ip = (await net.getJson('https://api.ipify.org?format=json', { timeout: 6000 })).ip;
    const r = await net.getJson(`https://api.mcsrvstat.us/3/${ip}:${v.port}`, { timeout: 15000 });
    return { online: !!(r && r.online), address: `${ip}:${v.port}` };
  }
}

/** Forge/NeoForge sunucu kurulumundan sonra nasıl başlatılacağını bulur. */
function detectForgeLaunch(dir) {
  const argsName = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
  const found = [];
  const walk = (d, depth) => {
    if (depth > 7) return;
    let list = [];
    try {
      list = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name === argsName) found.push(full);
    }
  };
  walk(path.join(dir, 'libraries'), 0);
  if (found.length) {
    const rel = path.relative(dir, found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]);
    return { argsFile: rel.split(path.sep).join('/') };
  }
  // eski Forge: kökte forge-*.jar (kurucu ve "universal" hariç)
  const jars = fs.readdirSync(dir).filter((f) => /^(forge|neoforge).*\.jar$/i.test(f) && !/installer/i.test(f));
  const jar = jars.find((f) => !/universal/i.test(f)) || jars[0];
  return jar ? { jar } : null;
}

module.exports = { Servers, TYPES, parseProps, writeProps, detectForgeLaunch, lanAddresses };
