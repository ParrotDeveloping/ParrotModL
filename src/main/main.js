'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, clipboard, protocol, net: enet } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
require('./linux-env'); // Linux dışında etkisiz

/**
 * Duman testi ve ekran görüntüsü koşuları kullanıcının GERÇEK verisine
 * dokunmamalı. Eskiden ikisi de gerçek ayarları ve profilleri kullanıyordu;
 * her koşu "Survival Dunyam", "Teknik Modpack" gibi deneme profillerini
 * kullanıcının listesine ekliyordu. Artık geçici klasördeki ayrı bir veri
 * alanında çalışıyorlar.
 */
if (process.env.PARROTMODL_SMOKE || process.env.PARROTMODL_SHOT || process.env.PARROTMODL_PROBE) {
  const testBase = path.join(require('os').tmpdir(), 'parrotmodl-test');
  app.setPath('userData', path.join(testBase, 'userData'));
  process.env.PARROTMODL_DATA_ROOT = path.join(testBase, 'data');
}
const P = require('./paths');
const { Store } = require('./store');
const { Accounts } = require('./auth/accounts');
const ms = require('./auth/microsoft');
const { Profiles } = require('./profiles');
const { Skins } = require('./skins');
const contentApi = require('./api/content');
const modrinth = require('./api/modrinth');
const curseforge = require('./api/curseforge');
const mojang = require('./game/mojang');
const loaders = require('./game/loaders');
const javaMgr = require('./game/java');
const launcher = require('./game/launcher');
const net = require('./net');
const discord = require('./discord');
// Linux ayrı bir uygulama: kendi etiketlerine bakar, Windows'un güncelleme akışına karışmaz
const { Updater, releaseNotes } = require(process.platform === 'linux' ? './updater-linux' : './updater');
const { Servers } = require('./servers');
const horizon = require('./horizon');

let win = null;
let store = null;
let accounts = null;
let profiles = null;
let skins = null;
let servers = null;
const updater = new Updater({
  // yalnız probe testlerinde eski bir sürümmüş gibi davranıp güncelleme penceresini denemek için
  currentVersion: (process.env.PARROTMODL_PROBE && process.env.PARROTMODL_FAKE_VERSION) || app.getVersion(),
  isPackaged: app.isPackaged,
  onState: (st) => send('update:state', st),
});
const loginSessions = new Map();

app.setAppUserModelId('app.parrotmodl.launcher');

/**
 * Ekran görüntüleri gibi yerel görselleri <img src> ile doğrudan gösterebilmek
 * için özel bir protokol. Önceden her görsel base64'e çevrilip IPC'den
 * geçiriliyordu; yüzlerce görüntüde bu arayüzü kilitliyordu.
 * Yalnızca veri klasörünün içi servis edilir.
 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'pml', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } },
]);

function registerFileProtocol() {
  protocol.handle('pml', async (request) => {
    try {
      const u = new URL(request.url);
      if (u.hostname !== 'file') return new Response('Not found', { status: 404 });
      const rel = decodeURIComponent(u.pathname.replace(/^\//, ''));
      const target = path.resolve(P.root(), rel);
      const root = path.resolve(P.root());
      // veri klasörünün dışına çıkılamaz
      if (target !== root && !target.startsWith(root + path.sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      return enet.fetch(pathToFileURL(target).toString());
    } catch {
      return new Response('Error', { status: 500 });
    }
  });
}

/** Mutlak bir yolu renderer'ın gösterebileceği pml:// adresine çevirir. */
function toPmlUrl(abs) {
  const rel = path.relative(P.root(), abs).split(path.sep).join('/');
  if (!rel || rel.startsWith('..')) return '';
  return 'pml://file/' + rel.split('/').map(encodeURIComponent).join('/');
}
/**
 * Komut satırından gelen paket dosyasını bulur.
 * Kullanıcı .pmlpack / .mrpack dosyasına çift tıkladığında Windows yolu
 * argüman olarak veriyor; onu yakalayıp içe aktarma akışını başlatıyoruz.
 */
function packFromArgv(argv) {
  for (const a of argv || []) {
    if (typeof a !== 'string' || a.startsWith('-')) continue;
    if (/\.(pmlpack|mrpack|zip)$/i.test(a) && fs.existsSync(a)) return a;
  }
  return null;
}

/** Pencere hazır olmadan gelen dosya burada bekler. */
let pendingPackFile = packFromArgv(process.argv.slice(1));

function handlePackFile(file) {
  if (!file) return;
  pendingPackFile = file;
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    // renderer hazırsa doğrudan haber ver
    send('app:openPack', { file });
  }
}

/**
 * Tek örnek kilidi. Duman testi / ekran görüntüsü koşularında atlanıyor:
 * kullanıcının kurulu ParrotModL'i açıkken test çalıştırılamıyordu.
 */
const SINGLE_INSTANCE = !process.env.PARROTMODL_SMOKE && !process.env.PARROTMODL_SHOT && !process.env.PARROTMODL_PROBE;
if (SINGLE_INSTANCE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
    handlePackFile(packFromArgv(argv.slice(1)));
  });
  // macOS
  app.on('open-file', (e, filePath) => {
    e.preventDefault();
    handlePackFile(filePath);
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    backgroundColor: '#0d1526',
    title: 'ParrotModL',
    icon: path.join(__dirname, '..', 'renderer', 'assets', 'logo.png'),
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  /**
   * Test koşuları (smoke / ekran görüntüsü / probe) kullanıcının işini
   * bölmesin: pencere en soldaki ekranda açılır, odağı çalmaz ve görev
   * çubuğunda görünmez.
   */
  const testRun = !!(process.env.PARROTMODL_SMOKE || process.env.PARROTMODL_SHOT || process.env.PARROTMODL_PROBE);
  if (testRun) {
    try {
      const { screen } = require('electron');
      const left = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x)[0];
      const wa = left.workArea;
      win.setBounds({ x: wa.x + 20, y: wa.y + 20, width: Math.min(1280, wa.width - 40), height: Math.min(820, wa.height - 40) });
    } catch {}
    win.setSkipTaskbar(true);
    win.setFocusable(false);
    // odaksız ve başka pencerenin altında kalsa da çizmeye devam etsin (ekran görüntüleri bayat çıkmasın)
    win.webContents.setBackgroundThrottling(false);
  }
  win.once('ready-to-show', () => (testRun ? win.showInactive() : win.show()));

  if (process.env.PARROTMODL_SMOKE) runSmokeTest();
  if (process.env.PARROTMODL_SHOT) runShots(process.env.PARROTMODL_SHOT);
  if (process.env.PARROTMODL_PROBE) {
    // geliştirici aracı: verilen betiği arayüzde çalıştırıp sonucu yazar (yalıtılmış veriyle)
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2500));
      try {
        const code = fs.readFileSync(process.env.PARROTMODL_PROBE, 'utf8');
        const res = await win.webContents.executeJavaScript('(async()=>{' + code + '\n})()', true);
        console.log('PROBE_RESULT ' + JSON.stringify(res));
      } catch (e) {
        console.log('PROBE_ERROR ' + e.message);
      }
      setTimeout(() => app.exit(0), 200);
    });
  }

  // Pencereye dosya bırakılınca sayfa o dosyaya gitmesin (launcher boş ekrana düşüyordu)
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('maximize', () => send('window:state', { maximized: true }));
  win.on('unmaximize', () => send('window:state', { maximized: false }));
  win.on('closed', () => (win = null));
}

/**
 * Discord durumunu güncel tutar: bir oyun açıkken oynanan profili, aksi hâlde
 * yalnızca "ParrotModL kullanıyor" yazar. Profil adını göstermek ayrıca
 * kapatılabiliyor.
 */
let lastRoute = 'home'; // renderer hangi sayfada? Discord durumunda yazılıyor.

function refreshDiscord() {
  if (!store || store.settings.discordRpc === false) return;
  const runningIds = launcher.listRunning();
  if (!runningIds.length) return discord.setActivity({ playing: false, route: lastRoute });
  const id = runningIds[0];
  let p = null;
  try {
    p = profiles.require(id);
  } catch {}
  if (!p || store.settings.discordShowProfile === false) {
    return discord.setActivity({ playing: true, profileName: 'Minecraft', since: Date.now() });
  }
  const inst = launcher.instancesOf(id)[0];
  discord.setActivity({
    playing: true,
    profileName: p.name,
    mcVersion: p.mcVersion,
    loader: p.loader,
    since: inst ? inst.startedAt : Date.now(),
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Tasarım kontrolü için her sekmenin ekran görüntüsünü alır. */
function runShots(outDir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  win.webContents.once('did-finish-load', async () => {
    fs.mkdirSync(outDir, { recursive: true });
    const shot = async (name) => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    };
    await wait(250);
    await shot('00-splash');
    await wait(1400);
    // executeJavaScript sonucu IPC'den gececegi icin DOM nesnesi donmemeli
    const js = (code) => win.webContents.executeJavaScript('(async()=>{ await (' + code + '); return "ok"; })()', true);
    // değer döndüren sürüm (yalnız düz JSON değerleri için)
    const jsv = (code) => win.webContents.executeJavaScript('(async()=>{ return await (' + code + '); })()', true);
    try {
      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "window.Views.accounts.offlineFlow(); await w(350);" +
          "const i=document.querySelector('.overlay .modal input');" +
          "if(i){i.value='ParrotUser';[...document.querySelectorAll('.modal-foot .btn')].pop().click();}" +
          "await w(450);" +
          "for (const d of [" +
          "{name:'Survival Dunyam',mcVersion:'1.20.1',loader:'fabric',loaderVersion:'0.15.11'}," +
          "{name:'Teknik Modpack',mcVersion:'1.20.1',loader:'forge',loaderVersion:'1.20.1-47.2.20'}," +
          "{name:'Shader Vitrini',mcVersion:'1.21.1',loader:'vanilla',loaderVersion:''}]) {" +
          "try { await window.api.profiles.create(d); } catch(e) {}}" +
          "await window.UI.loadProfiles(); await window.UI.go('home'); await w(400);})()"
      );
      await wait(1000);
      await shot('01-home');

      await js("window.Views.home.pickInstanceType()");
      await wait(700);
      await shot('02-instance-type');
      // mod paketi cek -> kaynak secimi (marka logolari)
      await js("[...document.querySelectorAll('.option-card')][2].click()");
      await wait(700);
      await shot('02b-pull-source');
      await js("(()=>{const o=document.querySelector('.overlay'); if(o)o.remove();})()");
      await wait(200);
      await js("window.Views.home.setViewMode('list')");
      await wait(700);
      await shot('01b-home-list');
      await js("window.Views.home.setViewMode('md')");
      await wait(500);

      await js("window.UI.go('discover')");
      await wait(2400);
      await shot('03-discover');

      // icerik dolu gercek bir profilin icerik sekmesi (satir eylemleri)
      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "await window.UI.loadProfiles();" +
          "let best=null,n=-1;" +
          "for(const p of window.State.profiles){try{const c=await window.api.profiles.content(p.id); if(c.length>n){n=c.length;best=p;}}catch(e){}}" +
          "if(best){await window.UI.go('profile',best.id); await w(1500);}})()"
      );
      await wait(1200);
      await shot('12-profile-content');

      await js("window.Views.settings.open('sync')");
      await wait(900);
      await shot('13-settings-sync');
      await js("(()=>{const b=document.querySelector('.settings-pane-head .btn'); if(b)b.click();})()");
      await wait(300);

      await js("window.Views.accounts.microsoftFlow()");
      await wait(2500);
      await shot('14-microsoft-login');
      await js("(()=>{const b=document.querySelector('.overlay .modal-head button'); if(b)b.click();})()");
      await wait(300);

      // olcek %120'de menu gercekten nerede aciliyor?
      const zoomState = await win.webContents.executeJavaScript(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "await window.api.settings.set({uiScale:120});" +
          "window.State.settings=await window.api.settings.get();" +
          "window.UI.applyTheme(window.State.settings); await w(700);" +
          "await window.UI.go('home'); await w(800);" +
          "const b=[...document.querySelectorAll('.library-bar .btn')][0]; if(b)b.click(); await w(600);" +
          "const c=document.querySelector('.ctx');" +
          "return { zoom: document.documentElement.style.zoom, menu: !!c, " +
          "  menuRect: c ? [Math.round(c.getBoundingClientRect().left), Math.round(c.getBoundingClientRect().top)] : null," +
          "  btnRect: b ? [Math.round(b.getBoundingClientRect().left), Math.round(b.getBoundingClientRect().bottom)] : null," +
          "  hit: (()=>{ if(!c) return null; let x0=1e9,y0=1e9,x1=-1,y1=-1;" +
          "    for(let x=0;x<1280;x+=8) for(let y=0;y<820;y+=8){ const e=document.elementFromPoint(x,y); if(e&&c.contains(e)){ if(x<x0)x0=x; if(y<y0)y0=y; if(x>x1)x1=x; if(y>y1)y1=y; } }" +
          "    return x1<0?null:[x0,y0,x1,y1]; })()," +
          "  cs: c ? getComputedStyle(c).zoom : null };})()",
        true
      );
      console.log('ZOOM_STATE ' + JSON.stringify(zoomState));
      await wait(500);
      await shot('15-zoom120-menu');
      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "document.body.click(); await w(300);" +
          "await window.api.settings.set({uiScale:100});" +
          "window.State.settings=await window.api.settings.get();" +
          "window.UI.applyTheme(window.State.settings); await w(400);})()"
      );
      await wait(400);

      // profilden baslatip ana sayfaya donunce kart nasil gorunuyor?
      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "await window.UI.loadProfiles();" +
          "const p=window.State.profiles[0];" +
          "await window.UI.go('profile',p.id); await w(700);" +
          "window.State.progress.set(p.id,{stage:'Dosyalar indiriliyor',percent:35});" +
          "await window.UI.go('home'); await w(900);})()"
      );
      await wait(600);
      await shot('16-home-after-profile-launch');
      await js("(()=>{window.State.progress.clear();})()");

      await js("(()=>{window.Views.home.exportPackDialog(window.State.profiles[0]);})()");
      await wait(1100);
      await shot('17-export-pack');
      await js("(()=>{const b=document.querySelector('.overlay .modal-head button'); if(b)b.click();})()");
      await wait(300);

      await js("window.Views.settings.open('discord')");
      await wait(800);
      await shot('18-settings-discord');
      await js("(()=>{const b=document.querySelector('.settings-pane-head .btn'); if(b)b.click();})()");
      await wait(300);

      // gercek bir proje sayfasi: rozet satiri yan yana mi?
      await js("window.UI.go('project', { source: 'modrinth', id: 'entitytexturefeatures', title: 'ETF' })");
      await wait(4500);
      await js("(()=>{const m=document.querySelector('.markdown'); if(m) m.scrollIntoView();})()");
      await wait(1500);
      await shot('19-project-badges');

      await js("window.UI.go('skinEditor')");
      await wait(4500);
      await shot('20-skin-editor');

      // ---- sunucular: liste, oluşturma penceresi, gerçek bir test sunucusu
      await js("window.UI.go('servers')");
      await wait(900);
      await shot('23-servers');
      await js("window.Views.servers.openCreate()");
      await wait(3500);
      await shot('24-server-create');
      await js("(()=>{const b=document.querySelector('.overlay .modal-head button'); if(b)b.click();})()");
      await wait(400);
      const sid = await jsv(
        "(async()=>{const v=(await window.api.servers.gameVersions('vanilla'))[0];" +
          "const s=await window.api.servers.create({name:'Ekran Testi',type:'vanilla',mcVersion:v,ram:2048,port:25590,eula:true,onlineMode:false});" +
          "await window.api.servers.update(s.id,{props:{'server-ip':'127.0.0.1'}});return s.id;})()"
      );
      for (let i = 0; i < 120; i++) {
        const st = await jsv(`window.api.servers.get(${JSON.stringify(sid)}).then(s=>s.status)`);
        if (st !== 'installing') break;
        await wait(1000);
      }
      await js(`(async()=>{await window.api.servers.start(${JSON.stringify(sid)}); window.UI.go('server', ${JSON.stringify(sid)});})()`);
      for (let i = 0; i < 90; i++) {
        const st = await jsv(`window.api.servers.get(${JSON.stringify(sid)}).then(s=>s.status)`);
        if (st === 'running') break;
        await wait(1000);
      }
      await wait(1200);
      await shot('25-server-console');
      await js("(()=>{const t=[...document.querySelectorAll('.tabs .tab')][1]; if(t)t.click();})()");
      await wait(3500);
      await shot('26-server-access');
      await js("(()=>{const t=[...document.querySelectorAll('.tabs .tab')][2]; if(t)t.click();})()");
      await wait(1200);
      await shot('27-server-settings');
      await js(`(async()=>{await window.api.servers.stop(${JSON.stringify(sid)});})()`);
      for (let i = 0; i < 40; i++) {
        const st = await jsv(`window.api.servers.get(${JSON.stringify(sid)}).then(s=>s.status)`);
        if (st === 'stopped') break;
        await wait(800);
      }
      await js(`(async()=>{await window.api.servers.remove(${JSON.stringify(sid)}); window.UI.go('home');})()`);
      await wait(600);

      await js("window.UI.go('discover')");
      await wait(4500);
      await js("(()=>{const p=document.querySelector('.pager'); if(p) p.scrollIntoView();})()");
      await wait(500);
      await shot('21-discover-pager');

      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "await window.UI.go('home'); await w(800);" +
          "document.getElementById('home-select-btn').click(); await w(300);" +
          "const c=[...document.querySelectorAll('.inst-card')].slice(0,2); for(const x of c){x.click(); await w(150);}})()"
      );
      await wait(500);
      await shot('22-home-select');
      await js("(()=>{const b=document.getElementById('home-select-btn'); if(b)b.click();})()");
      await wait(300);

      await js(
        "(async()=>{for(const d of window.Views.skins.DEFAULT_SKINS.slice(0,3)){" +
          "const u=await window.api.skins.fetchImage('https://textures.minecraft.net/texture/'+d.hash);" +
          "await window.api.skins.add({name:d.name+' kopya',variant:d.variant,dataUrl:u});}})()"
      );
      await js("window.UI.go('skins')");
      await wait(2800);
      await shot('04-skins');

      // pelerin govdenin icine giriyor mu? yandan bak
      await js(
        "(async()=>{const V=window.Views.skins;const st=document.querySelector('.skin-stage');" +
          "const cc=document.createElement('canvas');cc.width=64;cc.height=32;const x=cc.getContext('2d');" +
          "x.fillStyle='#d22';x.fillRect(0,0,22,17);x.fillStyle='#ffd400';x.fillRect(1,1,10,16);" +
          "const cape=await V.loadImage(cc.toDataURL());" +
          "const img=await V.loadImage(document.querySelector('.skin-tile canvas')?await window.api.skins.fetchImage('https://textures.minecraft.net/texture/'+V.DEFAULT_SKINS[0].hash):'');" +
          "const pl=V.buildPlayer(img,{capeImg:cape});pl.style.transform='rotateX(4deg) rotateY(90deg)';" +
          "st.innerHTML='';const w=document.createElement('div');w.style.transformStyle='preserve-3d';w.appendChild(pl);st.appendChild(w);})()"
      );
      await wait(1200);
      await shot('04b-skin-cape-side');

      await js("window.UI.go('screenshots')");
      await wait(900);
      await shot('05-screenshots');

      await js("window.Views.settings.open('appearance')");
      await wait(900);
      await shot('06-settings-appearance');
      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "const b=[...document.querySelectorAll('.settings-nav button')].find(x=>x.dataset.s==='language');" +
          "if(b)b.click(); await w(400);})()"
      );
      await wait(700);
      await shot('07-settings-language');
      await js("document.querySelector('.settings-pane-head button').click()");
      await wait(300);

      await js(
        "(async()=>{const w=(m)=>new Promise(r=>setTimeout(r,m));" +
          "const id=window.State.profiles[0]&&window.State.profiles[0].id;" +
          "if(id) await window.UI.go('profile', id); await w(700);})()"
      );
      await wait(1100);
      await shot('08-profile');

      await js("[...document.querySelectorAll('.tabs .tab')][1].click()");
      await wait(900);
      await shot('09-profile-files');
      await js("[...document.querySelectorAll('.tabs .tab')][2].click()");
      await wait(900);
      await shot('10-profile-worlds');

      await js("window.Views.accounts.popover(document.getElementById('rail-account'))");
      await wait(700);
      await shot('11-account-popover');

      console.log('SHOTS_DONE');
    } catch (e) {
      console.log('SHOTS_ERROR ' + e.message);
    }
    setTimeout(() => app.exit(0), 300);
  });
}

/**
 * Arayuzu bastan sona gezip hata toplayan kendi kendine test.
 * Sadece PARROTMODL_SMOKE ortam degiskeni ile calisir.
 */
function runSmokeTest() {
  const errors = [];
  /**
   * Gercek fare olayi gonderir. Sentetik click/dispatchEvent ile olculen
   * koordinatlar kendi kendini dogruluyordu; sag tik menusunun olcekli
   * ekranda nereye cizildigini ancak gercek girdiyle gorebiliyoruz.
   */
  const sendRightClick = (x, y) => {
    win.webContents.sendInputEvent({ type: 'mouseDown', button: 'right', x, y, clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', button: 'right', x, y, clickCount: 1 });
  };
  // preload'un call() sarmalayicisi { ok, data } bekliyor
  ipcMain.handle('smoke:rightClick', (_e, { x, y }) => {
    sendRightClick(Math.round(x), Math.round(y));
    return { ok: true, data: true };
  });
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) errors.push('[console] ' + message + ' (' + source + ':' + line + ')');
  });
  win.webContents.on('render-process-gone', (_e, d) => errors.push('[renderer gone] ' + JSON.stringify(d)));

  win.webContents.once('did-finish-load', async () => {
    const script = SMOKE_SCRIPT;
    let result = null;
    try {
      result = await win.webContents.executeJavaScript(script, true);
    } catch (e) {
      errors.push('executeJavaScript: ' + e.message);
    }
    console.log('SMOKE_RESULT ' + JSON.stringify({ result, mainErrors: errors }));
    setTimeout(() => app.exit(0), 300);
  });
}

/** Duman testinin renderer tarafinda calisan betigi. */
const SMOKE_SCRIPT = [
  '(async () => {',
  '  const out = { steps: [], errors: [] };',
  '  const wait = (ms) => new Promise((r) => setTimeout(r, ms));',
  '  window.onerror = (m, s, l) => out.errors.push(m + " @" + s + ":" + l);',
  '  window.addEventListener("unhandledrejection", (e) => out.errors.push("promise: " + (e.reason && e.reason.message)));',
  '  try {',
  '    await wait(800);',
  '    out.steps.push("boot:" + (document.querySelector("#rail-nav .rail-btn") ? "ok" : "FAIL"));',
  '    out.steps.push("titlebar:" + (document.querySelector("#tb-running") ? "ok" : "FAIL"));',
  '    for (const r of ["home","discover","skins","screenshots"]) {',
  '      await window.UI.go(r); await wait(500);',
  '      const v = document.querySelector("#view");',
  '      out.steps.push(r + ":" + (v && v.children.length ? "ok(" + v.children.length + ")" : "EMPTY"));',
  '    }',
  '    window.Views.settings.open(); await wait(500);',
  '    out.steps.push("settingsModal:" + (document.querySelector(".settings-modal") ? "ok" : "FAIL"));',
  '    for (const id of ["game","java","content","account","storage","sync","appearance","language","discord","about"]) {',
  '      const b = [...document.querySelectorAll(".settings-nav button")].find((x) => x.dataset.s === id);',
  '      if (!b) { out.steps.push("settings/" + id + ":MISSING"); continue; }',
  '      b.click(); await wait(380);',
  '      const body = document.querySelector(".settings-body");',
  '      out.steps.push("settings/" + id + ":" + (body && body.children.length ? "ok" : "EMPTY"));',
  '      const box = document.querySelector(".settings-modal").getBoundingClientRect();',
  '      out.sizes = out.sizes || []; out.sizes.push(Math.round(box.width) + "x" + Math.round(box.height));',
  '    }',
  '    out.steps.push("settingsSizeStable:" + (new Set(out.sizes).size === 1 ? "ok" : "FAIL " + [...new Set(out.sizes)].join(",")));',
  '    const close = document.querySelector(".settings-pane-head button"); if (close) close.click();',
  '    await wait(200);',
  '    await window.UI.go("home"); await wait(300);',
  '    window.Views.home.pickInstanceType(); await wait(500);',
  '    out.steps.push("typePicker:" + (document.querySelectorAll(".overlay .option-card").length === 3 ? "ok" : "FAIL"));',
  '    document.querySelector(".overlay .modal-head button").click(); await wait(150);',
  '    window.Views.home.createProfileDialog(); await wait(600);',
  '    out.steps.push("createDialog:" + (document.querySelector(".modal") ? "ok" : "FAIL"));',
  '    document.querySelector(".overlay .modal-head button").click(); await wait(150);',
  '    window.Views.accounts.open(); await wait(350);',
  '    out.steps.push("accountsDialog:" + (document.querySelector(".modal") ? "ok" : "FAIL"));',
  '    document.querySelector(".overlay .modal-head button").click(); await wait(120);',
  '    window.Views.accounts.offlineFlow(); await wait(300);',
  '    const inp = document.querySelector(".overlay .modal input");',
  '    if (inp) { inp.value = "TestOyuncu"; [...document.querySelectorAll(".modal-foot .btn")].pop().click(); }',
  '    await wait(600);',
  '    out.steps.push("offlineAccount:" + (window.State.account ? window.State.account.name : "FAIL"));',
  '    const p = await window.api.profiles.create({ name: "Smoke", mcVersion: "1.20.1", loader: "fabric", loaderVersion: "0.15.11" });',
  '    await window.UI.loadProfiles();',
  '    await window.UI.go("profile", p.id); await wait(700);',
  '    out.steps.push("profilePage:" + (document.querySelector(".inst-header") ? "ok" : "FAIL"));',
  '    const tabs = [...document.querySelectorAll(".tabs .tab")];',
  '    out.steps.push("profileTabs:" + tabs.length);',
  '    for (let i = 1; i < tabs.length; i++) { tabs[i].click(); await wait(450); }',
  '    out.steps.push("profileTabsRan:ok");',
  '    await window.UI.back(); await wait(400);',
  '    out.steps.push("back:" + window.State.route);',
  '    await window.UI.forward(); await wait(400);',
  '    out.steps.push("forward:" + window.State.route);',
  // --- v1.4.2 kontrolleri ---
  '    const fileTab = [...document.querySelectorAll(".tabs .tab")].find(b => /Dosya|File/i.test(b.textContent));',
  '    if (fileTab) { fileTab.click(); await wait(600);',
  '      out.steps.push("fileChecks:" + (document.querySelector(".row-check") ? "ok" : "MISSING"));',
  '      const btns = [...document.querySelectorAll(".content-toolbar .btn")].map(b => b.textContent.trim()).join("|");',
  '      out.steps.push("fileButtons:" + (/oluştur|New /i.test(btns) ? "ok" : "MISSING:" + btns)); }',
  '    const logTab = [...document.querySelectorAll(".tabs .tab")].find(b => /Log/i.test(b.textContent));',
  '    if (logTab) { logTab.click(); await wait(600);',
  '      out.steps.push("logPicker:" + (document.querySelector(".content-toolbar select") ? "ok" : "MISSING")); }',
  '    await window.UI.go("instanceContent", { profileId: p.id }); await wait(900);',
  '    const typeTabs = [...document.querySelectorAll("#view .tabs .tab")].map(b => b.textContent.trim());',
  '    out.steps.push("instanceContentTabs:" + typeTabs.join(","));',
  '    out.steps.push("railDiscoverInactive:" + (document.querySelector("#rail-nav .rail-btn.active") ? "ACTIVE" : "ok"));',
  '    await window.UI.go("home"); await wait(500);',
  '    const sBox = document.querySelector(".search-box"); const sIcon = sBox && sBox.querySelector("svg");',
  '    if (sIcon) { const br = sBox.getBoundingClientRect(); const ir = sIcon.getBoundingClientRect();',
  '      const off = Math.abs((ir.top + ir.height / 2) - (br.top + br.height / 2));',
  '      out.steps.push("searchIconCentered:" + (off < 1.5 ? "ok" : "OFF(" + off.toFixed(1) + ")")); }',
  '    else out.steps.push("searchIconCentered:NOBOX");',
  '    for (const v of ["sm","md","lg","list"]) { window.Views.home.setViewMode(v); await wait(450);',
  '      const g = document.querySelector(".instance-grid");',
  '      const play = document.querySelector(".card-play");',
  '      out.steps.push("view/" + v + ":" + (g && g.dataset.view === v ? "ok" : "FAIL") + (play ? "/play" + Math.round(play.getBoundingClientRect().height) : "/noplay")); }',
  '    window.Views.home.setViewMode("md"); await wait(400);',
  '    const art = document.querySelector(".card-art");',
  '    if (art) { const cs = getComputedStyle(art); out.steps.push("artInset:" + cs.marginTop + "/" + cs.borderRadius); }',
  /* Olcek testi ISABET ile yapiliyor: getBoundingClientRect kayan katmanin
     gercek ciziminden farkli deger dondurebiliyor (v1.5.0'da menuler bu yuzden
     ekran disina kacmisti). elementFromPoint ciziimin kendisini olcer. */
  '    for (const pct of [100, 120, 90]) {',
  '      await window.api.settings.set({ uiScale: pct });',
  '      window.State.settings = await window.api.settings.get();',
  '      window.UI.applyTheme(window.State.settings);',
  '      await wait(450);',
  '      const vb = [...document.querySelectorAll(".library-bar .btn")][0];',
  '      if (vb) { const br = vb.getBoundingClientRect(); vb.click(); await wait(360);',
  '        const cx = document.querySelector(".ctx");',
  '        if (!cx) { out.steps.push("uiScale" + pct + ":NOMENU"); }',
  '        else {',
  '          let x0 = 1e9, y0 = 1e9, found = false;',
  '          for (let x = 0; x < window.innerWidth; x += 6) {',
  '            for (let y = 0; y < window.innerHeight; y += 6) {',
  '              const e = document.elementFromPoint(x, y);',
  '              if (e && cx.contains(e)) { found = true; if (x < x0) x0 = x; if (y < y0) y0 = y; }',
  '            }',
  '          }',
  '          if (!found) out.steps.push("uiScale" + pct + ":CIZILMEDI");',
  '          else {',
  '            const z = Number(document.documentElement.style.zoom) || 1;',
  '            const dx = Math.round(x0 - br.left * z), dy = Math.round(y0 - (br.bottom + 6) * z);',
  '            out.steps.push("uiScale" + pct + ":" + ((Math.abs(dx) <= 10 && Math.abs(dy) <= 10) ? "ok" : "KAYIK(" + dx + "," + dy + ")"));',
  '          }',
  '        }',
  '        document.body.click(); await wait(260); }',
  '    }',
  '    await window.api.settings.set({ uiScale: 100 });',
  '    window.State.settings = await window.api.settings.get();',
  '    window.UI.applyTheme(window.State.settings); await wait(300);',
  // hayalet kart ile gercek kart ayni anda gorunmemeli (aktarma yenilenirse)
  '    const real = window.State.profiles[0];',
  '    window.State.pending.set("t1", { kind: "importing", name: real.name, percent: 40, profileId: real.id });',
  '    window.Views.home.setViewMode("md"); await wait(400);',
  '    const dupReal = [...document.querySelectorAll(".inst-card[data-id]")].filter(n => n.dataset.id === real.id).length;',
  '    out.steps.push("ghostDedupe:" + (dupReal === 0 && document.querySelectorAll(".inst-card.ghost").length === 1 ? "ok" : "DUP"));',
  '    window.State.pending.clear(); window.Views.home.setViewMode("md"); await wait(350);',
  // oynat -> baslatiliyor gostergesi
  '    window.State.progress.set(real.id, { stage: "", percent: 1 });',
  '    window.Views.home.setViewMode("md"); await wait(400);',
  '    const sCard = document.querySelector(".inst-card.starting");',
  '    out.steps.push("startingCard:" + (sCard && sCard.querySelector(".card-play.starting") ? "ok" : "FAIL"));',
  '    window.State.progress.delete(real.id); window.State.running.add(real.id);',
  '    window.Views.home.setViewMode("md"); await wait(400);',
  '    const rBtn = document.querySelector(".inst-card.running .card-play");',
  '    out.steps.push("stopRed:" + (rBtn && rBtn.classList.contains("stop") ? getComputedStyle(rBtn).backgroundColor : "FAIL"));',
  '    window.State.running.delete(real.id); window.Views.home.setViewMode("md"); await wait(300);',
  // --- v1.5.0 kontrolleri ---
  '    await window.UI.go("profile", p.id); await wait(800);',
  '    const cTabs = [...document.querySelectorAll(".tabs .tab")];',
  '    cTabs[0].click(); await wait(700);',
  '    out.steps.push("contentSort:" + (document.querySelector(".content-filters .btn") ? "ok" : "MISSING"));',
  '    const chips = [...document.querySelectorAll(".fchip")].map(c => c.textContent.trim());',
  '    out.steps.push("contentChips:" + chips.join(","));',
  '    out.steps.push("chipAllOn:" + (document.querySelector(".fchip.on") && document.querySelector(".fchip.on").textContent.trim()));',
  '    const modChip = [...document.querySelectorAll(".fchip")][1];',
  '    if (modChip) { modChip.click(); await wait(300);',
  '      const on = [...document.querySelectorAll(".fchip.on")].map(c => c.textContent.trim());',
  '      out.steps.push("chipAfterMod:" + on.join(","));',
  '      modChip.click(); await wait(300);',
  '      out.steps.push("chipBackToAll:" + [...document.querySelectorAll(".fchip.on")].map(c => c.textContent.trim()).join(","));',
  '      out.steps.push("noGroupHeaders:" + (document.querySelector(".section-title") ? "STILL" : "ok")); }',
  '    const fTab = cTabs.find(b => /Dosya|File/i.test(b.textContent));',
  '    if (fTab) { fTab.click(); await wait(700);',
  '      const sb = document.querySelector(".sel-bar");',
  '      out.steps.push("selBarAlways:" + (sb && getComputedStyle(sb).display !== "none" ? "ok" : "HIDDEN")); }',
  '    window.Views.settings.open("sync"); await wait(700);',
  '    const syncRows = [...document.querySelectorAll(".settings-body .row-toggle")].length;',
  '    out.steps.push("syncToggles:" + syncRows);',
  '    const navOrder = [...document.querySelectorAll(".settings-nav button")].map(b => b.dataset.s);',
  '    out.steps.push("settingsOrder:" + navOrder.join(">"));',
  '    const closeBtn = document.querySelector(".settings-pane-head .btn"); if (closeBtn) closeBtn.click(); await wait(400);',
  '    await window.UI.go("home"); await wait(400);',
  '    out.steps.push("defaultTheme:" + (window.State.settings.theme || "?"));',
  '    out.steps.push("bgLayerOn:" + (document.querySelector("#bg-layer").classList.contains("on") ? "ok" : "OFF"));',
  '    const pal = window.UI.paletteFrom("#22c55e");',
  '    out.steps.push("palette:" + pal["--bg"] + "/" + pal["--surface"] + "/" + pal["--accent"]);',
  // --- v1.5.0 ikinci tur ---
  '    await window.UI.go("profile", p.id); await wait(700);',
  '    const ct = [...document.querySelectorAll(".tabs .tab")][0]; ct.click(); await wait(700);',
  '    const chipTexts = [...document.querySelectorAll(".fchip")].map(c => c.textContent.trim());',
  '    out.steps.push("chipsWithState:" + chipTexts.join(","));',
  '    out.steps.push("contentChecks:" + (document.querySelector(".content-row .row-check") || document.querySelector(".sel-bar") ? "ok" : "MISSING"));',
  '    const sortLabels = (() => { const b = document.querySelector(".content-filters .btn"); if (!b) return "NOBTN"; b.click(); return "opened"; })();',
  '    await wait(300);',
  '    const sortItems = [...document.querySelectorAll(".ctx button")].map(x => x.textContent.trim());',
  '    out.steps.push("sortOptions:" + sortItems.length);',
  '    document.body.click(); await wait(250);',
  // tema araclari: tum renkler geliyor mu, ayarlar ust uste acilmiyor mu
  // GERCEK sag tik: olcekliyken menu tiklanan noktada mi aciliyor?
  '    await window.UI.go("home"); await wait(600);',
  '    for (const pct of [100, 120, 90]) {',
  '      await window.api.settings.set({ uiScale: pct });',
  '      window.State.settings = await window.api.settings.get();',
  '      window.UI.applyTheme(window.State.settings); await wait(450);',
  '      const card = document.querySelector(".inst-card");',
  '      if (!card) { out.steps.push("rightClick" + pct + ":NOCARD"); continue; }',
  '      const z = Number(document.documentElement.style.zoom) || 1;',
  '      const cr = card.getBoundingClientRect();',
  '      const sx = Math.round((cr.left + cr.width / 2) * z), sy = Math.round((cr.top + cr.height / 2) * z);',
  '      const seen = [];',
  '      const onCtx = (ev) => seen.push(Math.round(ev.clientX) + "," + Math.round(ev.clientY) + "@" + (ev.target.className || ev.target.tagName));',
  '      document.addEventListener("contextmenu", onCtx, true);',
  '      const prevCtx = document.querySelector(".ctx"); if (prevCtx) prevCtx.remove();',
  '      await window.api.smokeRightClick(sx, sy); await wait(500);',
  '      document.removeEventListener("contextmenu", onCtx, true);',
  '      out.steps.push("ctxEvent" + pct + ":" + (seen.length ? seen.join(" | ") : "OLAY_YOK"));',
  '      const cx = document.querySelector(".ctx");',
  '      if (!cx) { out.steps.push("rightClick" + pct + ":NOMENU"); continue; }',
  '      let x0 = 1e9, y0 = 1e9, found = false;',
  '      for (let x = 0; x < window.innerWidth; x += 6) {',
  '        for (let y = 0; y < window.innerHeight; y += 6) {',
  '          const e2 = document.elementFromPoint(x, y);',
  '          if (e2 && cx.contains(e2)) { found = true; if (x < x0) x0 = x; if (y < y0) y0 = y; }',
  '        }',
  '      }',
  '      if (!found) { out.steps.push("rightClick" + pct + ":CIZILMEDI"); }',
  '      else {',
  '        const dx = Math.round(x0 - sx), dy = Math.round(y0 - sy);',
  '        out.steps.push("rightClick" + pct + ":" + ((Math.abs(dx) <= 12 && Math.abs(dy) <= 12) ? "ok" : "KAYIK(" + dx + "," + dy + ")") + " [tik=" + sx + "," + sy + " hit=" + x0 + "," + y0 + " styleL=" + cx.style.left + " styleT=" + cx.style.top + " rect=" + Math.round(cx.getBoundingClientRect().left) + "," + Math.round(cx.getBoundingClientRect().top) + "]");',
  '      }',
  '      document.body.click(); await wait(280);',
  '    }',
  '    await window.api.settings.set({ uiScale: 100 });',
  '    window.State.settings = await window.api.settings.get();',
  '    window.UI.applyTheme(window.State.settings); await wait(300);',
  // --- v1.5.0 ucuncu tur ---
  '    window.Views.settings.open("discord"); await wait(700);',
  '    out.steps.push("discordPane:" + ([...document.querySelectorAll(".settings-body .row-toggle")].length >= 2 ? "ok" : "MISSING"));',
  '    window.Views.settings.open && (window.Views.settings, 0);',
  '    const dBtn = [...document.querySelectorAll(".settings-body .btn")].find(b => /Sunucuya|Join/i.test(b.textContent));',
  '    out.steps.push("discordInvite:" + (dBtn ? "ok" : "MISSING"));',
  '    { const cbx = document.querySelector(".settings-pane-head .btn"); if (cbx) cbx.click(); } await wait(400);',
  '    window.Views.settings.open("about"); await wait(600);',
  '    const aBtn = [...document.querySelectorAll(".settings-body .btn")].find(b => /Sunucuya|Join/i.test(b.textContent));',
  '    out.steps.push("aboutInvite:" + (aBtn ? "ok" : "MISSING"));',
  '    const cb4 = document.querySelector(".settings-pane-head .btn"); if (cb4) cb4.click(); await wait(400);',
  // disa aktarma penceresi: dosya listesi ve varsayilan secimler
  '    await window.UI.go("home"); await wait(500);',
  '    out.steps.push("homeTitle:" + (document.querySelector("#view .page-head h1") || {}).textContent);',
  '    window.Views.home.exportPackDialog(window.State.profiles[0]); await wait(900);',
  '    out.steps.push("exportNoFormat:" + (document.querySelector(".overlay .seg") ? "VAR" : "ok"));',
  '    const rows = [...document.querySelectorAll(".export-row")];',
  '    const checked = rows.filter(r => r.querySelector("input").checked).map(r => r.querySelector(".nm").textContent.trim());',
  '    out.steps.push("exportRows:" + rows.length + " secili:" + (checked.join(",") || "-"));',
  '    const ov = document.querySelector(".overlay .modal-head button"); if (ov) ov.click(); await wait(300);',
  // --- v1.6.0: ana sayfa secim modu ---
  '    await window.UI.go("home"); await wait(900);',
  '    const selBtn = document.getElementById("home-select-btn");',
  '    if (selBtn) selBtn.click(); await wait(400);',
  '    const marks = document.querySelectorAll(".inst-card .pick-mark").length;',
  '    const firstCard = document.querySelector(".inst-card"); if (firstCard) firstCard.click(); await wait(300);',
  '    const pickedN = document.querySelectorAll(".inst-card.picked").length;',
  '    const bar = document.querySelector(".home-sel");',
  '    out.steps.push("homeSelect:" + (selBtn && marks > 0 && pickedN === 1 && bar && window.State.route === "home" ? "ok(" + marks + ")" : "FAIL btn=" + !!selBtn + " marks=" + marks + " picked=" + pickedN + " bar=" + !!bar + " route=" + window.State.route));',
  '    const selBtn2 = document.getElementById("home-select-btn"); if (selBtn2) selBtn2.click(); await wait(300);',
  '    out.steps.push("homeSelectExit:" + (document.querySelectorAll(".pick-mark").length === 0 && !document.querySelector(".home-sel") ? "ok" : "FAIL"));',
  // --- v1.6.0: kesfet sayfalama ---
  '    await window.UI.go("discover"); await wait(5000);',
  '    const pgs = [...document.querySelectorAll(".pager .pg")];',
  '    const nextPg = pgs.find(b => b.textContent.trim() === "2");',
  '    const firstTitle = (document.querySelector(".result-card .result-head .t") || {}).textContent || "";',
  '    if (nextPg) nextPg.click(); await wait(4000);',
  '    const secondTitle = (document.querySelector(".result-card .result-head .t") || {}).textContent || "";',
  '    out.steps.push("pager:" + (pgs.length && nextPg ? "ok(" + pgs.length + ") degisti=" + (firstTitle !== secondTitle) : "FAIL " + pgs.length));',
  // --- v1.6.0: kayitli ozel temalar ---
  '    const savedBefore = window.State.settings.savedThemes || [];',
  '    await window.api.settings.set({ theme: "custom", savedThemes: savedBefore.concat([{ id: "tsmoke", name: "Smoke", colors: { "--accent": "#ff00aa" }, bgImage: "", bgOpacity: 20 }]) });',
  '    window.State.settings = await window.api.settings.get(); window.UI.applyTheme(window.State.settings);',
  '    window.Views.settings.open("appearance"); await wait(800);',
  '    const stCard = [...document.querySelectorAll(".saved-theme")].find(c => c.textContent.includes("Smoke"));',
  '    if (stCard) stCard.click(); await wait(700);',
  '    window.State.settings = await window.api.settings.get();',
  '    const accentNow = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().toLowerCase();',
  '    out.steps.push("savedTheme:" + (stCard && window.State.settings.activeSavedTheme === "tsmoke" && accentNow === "#ff00aa" ? "ok" : "FAIL card=" + !!stCard + " active=" + window.State.settings.activeSavedTheme + " accent=" + accentNow));',
  '    await window.api.settings.set({ savedThemes: savedBefore, activeSavedTheme: "", customColors: {}, theme: "original" });',
  '    window.State.settings = await window.api.settings.get(); window.UI.applyTheme(window.State.settings);',
  '    { const cbx = document.querySelector(".settings-pane-head .btn"); if (cbx) cbx.click(); } await wait(400);',
  // --- v1.6.0: skin editoru gercek uygulamada ---
  '    await window.UI.go("skinEditor"); await wait(4500);',
  '    const seFrame = document.querySelector(".se-frame");',
  '    out.steps.push("skinEditorFrame:" + (seFrame ? "ok" : "MISSING"));',
  '    const seRes = await new Promise((resolve) => {',
  '      const c = document.createElement("canvas"); c.width = 64; c.height = 64;',
  '      const x = c.getContext("2d"); x.fillStyle = "#00ff00"; x.fillRect(8, 8, 8, 8);',
  '      window.Views.skinEditor.loadIntoEditor(c.toDataURL("image/png"), "slim");',
  '      setTimeout(() => {',
  '        const id = "smoke1";',
  '        const on = (ev) => { if (ev.source !== seFrame.contentWindow) return; const m = ev.data || {};',
  '          if (m.type === "pml:exported" && m.id === id) { window.removeEventListener("message", on);',
  '            const img = new Image(); img.onload = () => { const cc = document.createElement("canvas"); cc.width = 64; cc.height = 64;',
  '              const cx = cc.getContext("2d"); cx.drawImage(img, 0, 0); resolve({ variant: m.variant, px: Array.from(cx.getImageData(10, 10, 1, 1).data) }); };',
  '            img.src = m.dataUrl; } };',
  '        window.addEventListener("message", on);',
  '        seFrame.contentWindow.postMessage({ type: "pml:export", id }, "*");',
  '        setTimeout(() => resolve({ timeout: true }), 6000);',
  '      }, 1500);',
  '    });',
  '    out.steps.push("skinEditorBridge:" + (seRes.px && seRes.px[1] === 255 && seRes.variant === "slim" ? "ok" : "FAIL " + JSON.stringify(seRes)));',
  '    out.steps.push("skinEditorNav:" + ([...document.querySelectorAll("#rail-nav .rail-btn")].some(b => b.classList.contains("active")) ? "ok" : "MISSING"));',
  '    window.Views.settings.open("appearance"); await wait(700);',
  '    const before = document.querySelectorAll(".overlay").length;',
  // Ozel temayi gercek yoldan sec: kart tiklanir, bolme yerinde tazelenir.
  '    const customCardBtn = [...document.querySelectorAll(".theme-card")].pop();',
  '    if (customCardBtn) customCardBtn.click(); await wait(600);',
  '    const pulled = window.UI.readThemeVars("nord");',
  '    const missing = window.UI.COLOR_VARS.map(v => v[0]).filter(n => !pulled[n]);',
  '    out.steps.push("pullAllVars:" + (missing.length ? "EKSIK:" + missing.join("|") : "ok(" + Object.keys(pulled).length + ")"));',
  '    await window.api.settings.set({ customColors: pulled }); window.State.settings = await window.api.settings.get();',
  '    window.UI.applyTheme(window.State.settings); await wait(300);',
  '    out.steps.push("overlayCount:" + (document.querySelectorAll(".overlay").length === before ? "ok" : "ARTTI"));',
  '    const bgCard = (document.querySelector(".settings-body .bg-preview") || {}).closest ? document.querySelector(".settings-body .bg-preview").closest(".card") : null;',
  '    out.steps.push("bgUnlockedOnCustom:" + (bgCard && !bgCard.classList.contains("locked") ? "ok" : "KILITLI"));',
  '    const origCardBtn = [...document.querySelectorAll(".theme-card")][0];',
  '    if (origCardBtn) origCardBtn.click(); await wait(600);',
  '    const bgp = document.querySelector(".settings-body .bg-preview");',
  '    const bgCard2 = bgp ? bgp.closest(".card") : null;',
  '    out.steps.push("bgLockedOnOriginal:" + (bgCard2 && bgCard2.classList.contains("locked") ? "ok" : "ACIK[tema=" + window.State.settings.theme + ",kart=" + (bgCard2 ? bgCard2.className + "|" + bgCard2.textContent.trim().slice(0, 40) : "yok") + "]"));',
  '    out.steps.push("bgPreview:" + (document.querySelector(".bg-preview") ? "ok" : "MISSING"));',
  '    out.steps.push("firstTheme:" + window.UI.THEMES[0].id);',
  '    const cb2 = document.querySelector(".settings-pane-head .btn"); if (cb2) cb2.click(); await wait(400);',
  '    window.Views.settings.open("appearance"); await wait(600);',
  '    const cards = [...document.querySelectorAll(".settings-pane .card h3")].map(h => h.textContent.trim());',
  '    out.steps.push("appearanceOrder:" + cards.join(">"));',
  '    document.querySelector(".overlay") && document.querySelector(".overlay").remove();',
  '  } catch (e) {',
  '    out.errors.push("fatal: " + e.message + " | " + e.stack);',
  '  }',
  '  return out;',
  '})()',
].join('\n');

app.whenReady().then(() => {
  const firstRun = !fs.existsSync(path.join(app.getPath('userData'), 'settings.json'));
  store = new Store().load();
  if (firstRun) {
    // Varsayılan İngilizce; Windows dili Türkçeyse Türkçe başlat.
    store.settings.language = /^tr/i.test(app.getLocale() || '') ? 'tr' : 'en';
    store.saveSettings();
  }
  registerFileProtocol();
  curseforge.setApiKey(store.settings.curseforgeKey);
  accounts = new Accounts(store);
  profiles = new Profiles(store);
  skins = new Skins(store);
  servers = new Servers({ send });
  registerIpc();
  // Discord durum paylaşımı (ayardan kapatılabilir)
  discord.setEnabled(store.settings.discordRpc !== false);
  refreshDiscord();
  createWindow();
  // GitHub'daki yeni sürümleri denetle: açılışta ve yarım saatte bir
  if (!process.env.PARROTMODL_SMOKE && !process.env.PARROTMODL_SHOT && !process.env.PARROTMODL_PROBE) {
    // açılır açılmaz denetle; sonuç arayüz hazır olunca başlık çubuğunda görünür
    updater.check();
    setInterval(() => updater.check(), 30 * 60 * 1000);
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/**
 * Launcher kapanırken açık sunucular "stop" ile düzgünce kapatılsın; yoksa
 * dünya kaydedilmeden süreç ölüyordu. Açılan UPnP portları da geri kapanır.
 */
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !servers || (!servers.procs.size && !servers.mapped.size)) return;
  e.preventDefault();
  quitting = true;
  servers.stopAll().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// --------------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (evt, payload) => {
    try {
      const data = await fn(payload || {}, evt);
      return { ok: true, data };
    } catch (e) {
      console.error('[' + channel + ']', e);
      return { ok: false, error: e.message || String(e) };
    }
  });
}

function registerIpc() {
  // ---- window controls
  handle('window:minimize', () => win && win.minimize());
  handle('window:maximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  handle('window:close', () => win && win.close());
  handle('window:isMaximized', () => !!(win && win.isMaximized()));

  // yalnız probe koşularında: arayüzün o anki görüntüsünü kaydet
  handle('probe:shot', async ({ name }) => {
    const dir = process.env.PARROTMODL_PROBE_SHOTS;
    if (!dir || !process.env.PARROTMODL_PROBE) return false;
    fs.mkdirSync(dir, { recursive: true });
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 250));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, String(name).replace(/[^\w.-]/g, '_') + '.png'), img.toPNG());
    return true;
  });

  // ---- Horizon (Rust ile yazılmış Minecraft 26.3)
  handle('horizon:builds', () => horizon.listBuilds());
  handle('horizon:create', async ({ name, tag }) => {
    const acc = accounts.active();
    if (!acc || acc.type !== 'microsoft') {
      throw new Error("Horizon yalnız Minecraft: Java Edition'a sahip bir Microsoft hesabıyla kurulabilir. Hesaplar'dan Microsoft hesabıyla giriş yap.");
    }
    const p = profiles.create({ name: name || 'Horizon', mcVersion: horizon.MC_VERSION, loader: 'horizon', loaderVersion: tag || 'nightly' });
    // arka planda indir; kart ilerlemeyi gösterir
    (async () => {
      try {
        const b = await horizon.installBuild(tag || 'nightly', (x) => send('task:progress', { profileId: p.id, ...x }));
        const rec = profiles.require(p.id);
        rec.horizonBuild = b.key;
        store.saveProfiles();
      } catch (e) {
        send('task:progress', { profileId: p.id, stage: e.message, percent: 0, error: true });
      } finally {
        send('task:done', { profileId: p.id });
      }
    })();
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('horizon:search', ({ query, kind }) => horizon.searchStore({ query, kind }));
  handle('horizon:install', async ({ id, projectId }) => {
    const p = profiles.require(id);
    if (p.loader !== 'horizon') throw new Error('Bu profil bir Horizon profili değil.');
    const entry = await horizon.installFromStore(id, projectId);
    p.content = (p.content || []).filter((c) => !(c.source === 'horizon' && c.projectId === entry.projectId) && c.file !== entry.file);
    p.content.push(entry);
    store.saveProfiles();
    return entry;
  });

  // ---- yerel sunucular
  handle('servers:list', () => servers.all());
  handle('servers:get', ({ id }) => servers.get(id));
  handle('servers:gameVersions', ({ type }) => servers.gameVersions(type));
  handle('servers:create', (opts) => servers.create(opts || {}));
  handle('servers:reinstall', ({ id }) => {
    servers.install(id).catch(() => {});
    return true;
  });
  handle('servers:start', ({ id }) => servers.start(id));
  handle('servers:stop', ({ id, force }) => servers.stop(id, { force: !!force }));
  handle('servers:command', ({ id, cmd }) => servers.command(id, cmd));
  handle('servers:log', ({ id }) => servers.getLog(id));
  handle('servers:settings', ({ id }) => servers.getSettings(id));
  handle('servers:update', ({ id, patch }) => servers.updateSettings(id, patch || {}));
  handle('servers:remove', ({ id }) => servers.remove(id));
  handle('servers:openFolder', ({ id }) => shell.openPath(servers.folder(id)));
  handle('servers:access', ({ id }) => servers.access(id));
  handle('servers:content', ({ id }) => servers.listContent(id));
  handle('servers:toggleContent', ({ id, file }) => servers.toggleContent(id, file));
  handle('servers:removeContent', ({ id, file }) => servers.removeContent(id, file));
  handle('servers:searchContent', ({ id, query, offset }) => servers.searchContent(id, { query, offset }));
  handle('servers:installContent', ({ id, projectId }) => servers.installContent(id, projectId));
  handle('servers:contentFolder', ({ id }) => shell.openPath(servers.contentFolder(id)));
  handle('servers:addContentFiles', async ({ id }) => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Mod / plugin seç',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Java (.jar)', extensions: ['jar'] }],
    });
    if (r.canceled || !r.filePaths.length) return 0;
    return servers.addContentFiles(id, r.filePaths);
  });
  handle('servers:openPublic', ({ id }) => servers.openPublic(id));
  handle('servers:closePublic', async ({ id }) => {
    await servers.unmap(id);
    return servers.get(id);
  });
  handle('servers:checkPublic', ({ id }) => servers.checkPublic(id));
  handle('servers:totalMemory', () => javaMgr.totalMemoryMb());

  // ---- launcher güncellemesi
  handle('update:state', () => updater.state);
  handle('update:check', () => updater.check());
  handle('update:notes', ({ version }) => releaseNotes(version || app.getVersion()));
  handle('update:install', async () => {
    if (launcher.listRunning().length > 0) {
      throw new Error('Güncellemeden önce açık oyunu kapat.');
    }
    // yeni sürüm ilk açıldığında "güncelleme tamamlandı" penceresi için
    store.settings.updatedFrom = app.getVersion();
    store.saveSettings();
    const quit = await updater.install();
    if (quit) setTimeout(() => app.quit(), 600);
    return true;
  });

  // ---- app info
  handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    node: process.versions.node,
    dataDir: P.root(),
    logsDir: P.logs(),
    totalMemoryMb: javaMgr.totalMemoryMb(),
  }));

  /** Veri klasöründeki başlıca alt klasörlerin boyutu. */
  handle('app:diskUsage', () => {
    const size = (dir, depth = 0) => {
      if (depth > 5) return 0;
      let total = 0;
      let list = [];
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return 0;
      }
      for (const d of list) {
        const abs = path.join(dir, d.name);
        try {
          if (d.isDirectory()) total += size(abs, depth + 1);
          else total += fs.statSync(abs).size;
        } catch {}
      }
      return total;
    };
    const out = {};
    for (const [label, dir] of [
      ['instances', P.instances()],
      ['versions', P.versions()],
      ['libraries', P.libraries()],
      ['assets', P.assets()],
      ['java', P.java()],
      ['cache', P.cache()],
    ]) {
      out[label] = size(dir);
    }
    return out;
  });

  handle('app:openExternal', ({ url }) => shell.openExternal(url));
  handle('app:openPath', ({ target }) => shell.openPath(target));
  handle('app:showItem', ({ target }) => shell.showItemInFolder(target));
  handle('app:copy', ({ text }) => clipboard.writeText(String(text || '')));

  // ---- settings
  handle('settings:get', () => store.settings);
  handle('settings:set', ({ patch }) => {
    const needsRestart = patch.dataDir !== undefined && patch.dataDir !== store.settings.dataDir;
    Object.assign(store.settings, patch);
    store.saveSettings();
    if (patch.curseforgeKey !== undefined) curseforge.setApiKey(patch.curseforgeKey);
    if (patch.discordRpc !== undefined) {
      discord.setEnabled(patch.discordRpc !== false);
      if (patch.discordRpc !== false) refreshDiscord();
    }
    if (patch.discordShowProfile !== undefined) refreshDiscord();
    return { settings: store.settings, needsRestart };
  });
  handle('discord:status', () => ({ connected: discord.isConnected(), enabled: store.settings.discordRpc !== false }));
  handle('discord:route', ({ route }) => {
    lastRoute = String(route || 'home');
    refreshDiscord();
    return true;
  });
  handle('settings:reset', () => {
    const { DEFAULT_SETTINGS } = require('./store');
    store.settings = Object.assign({}, DEFAULT_SETTINGS);
    store.saveSettings();
    return store.settings;
  });
  /**
   * Temayı .pmltheme dosyasına yazar. Arka plan görseli pml:// adresi olsa bile
   * dosyanın kendisi içine gömülür; böylece tema başka bir bilgisayarda da
   * eksiksiz açılır.
   */
  handle('settings:exportTheme', async () => {
    const s = store.settings;
    const r = await dialog.showSaveDialog(win, {
      title: 'Temayı dışa aktar',
      defaultPath: 'parrotmodl-tema.pmltheme',
      filters: [{ name: 'ParrotModL teması', extensions: ['pmltheme'] }],
    });
    if (r.canceled) return null;

    let bgData = '';
    let bgExt = '';
    const bg = String(s.bgImage || '');
    if (bg.startsWith('pml://')) {
      try {
        const rel = decodeURIComponent(new URL(bg).pathname.replace(/^\//, ''));
        const abs = path.resolve(P.root(), rel);
        if (abs.startsWith(path.resolve(P.root())) && fs.existsSync(abs)) {
          bgData = fs.readFileSync(abs).toString('base64');
          bgExt = path.extname(abs).slice(1).toLowerCase();
        }
      } catch {}
    }

    const theme = {
      format: 'pmltheme',
      formatVersion: 1,
      generator: 'ParrotModL ' + app.getVersion(),
      created: Date.now(),
      theme: s.theme,
      customColors: s.customColors || {},
      bgOpacity: s.bgOpacity,
      // uzaktaki bir adres ise olduğu gibi, yerel dosya ise gömülü
      bgImage: bgData ? '' : bg,
      bgData,
      bgExt,
    };
    fs.writeFileSync(r.filePath, JSON.stringify(theme, null, 2), 'utf8');
    return { path: r.filePath };
  });

  handle('settings:importTheme', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Tema seç',
      properties: ['openFile'],
      filters: [{ name: 'ParrotModL teması', extensions: ['pmltheme', 'json'] }],
    });
    if (r.canceled) return null;
    let t;
    try {
      t = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    } catch {
      throw new Error('BAD_THEME');
    }
    if (!t || t.format !== 'pmltheme') throw new Error('BAD_THEME');

    const patch = {
      theme: t.theme || 'custom',
      customColors: t.customColors || {},
      bgOpacity: Number(t.bgOpacity) || 20,
      bgImage: t.bgImage || '',
    };
    // gömülü görseli veri klasörüne aç
    if (t.bgData) {
      try {
        const ext = /^(png|jpg|jpeg|webp|gif)$/i.test(String(t.bgExt || '')) ? t.bgExt.toLowerCase() : 'png';
        const dest = path.join(P.ensure(path.join(P.root(), 'backgrounds')), 'imported-bg.' + ext);
        fs.writeFileSync(dest, Buffer.from(t.bgData, 'base64'));
        patch.bgImage = toPmlUrl(dest) + '?v=' + Date.now();
      } catch {}
    }
    Object.assign(store.settings, patch);
    store.saveSettings();
    return store.settings;
  });

  handle('settings:pickFolder', async ({ title }) => {
    const r = await dialog.showOpenDialog(win, { title: title || 'Klasör seç', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('settings:pickFile', async ({ title, filters }) => {
    const r = await dialog.showOpenDialog(win, { title: title || 'Dosya seç', properties: ['openFile'], filters });
    return r.canceled ? null : r.filePaths[0];
  });
  /** Arka plan görseli: dosyayı veri klasörüne kopyalayıp pml:// adresi döner. */
  handle('settings:pickImage', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Görsel seç',
      properties: ['openFile'],
      filters: [{ name: 'Görsel', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    const dest = path.join(P.ensure(path.join(P.root(), 'backgrounds')), 'bg' + path.extname(src).toLowerCase());
    try {
      fs.copyFileSync(src, dest);
    } catch (e) {
      throw new Error('Görsel kopyalanamadı: ' + e.message);
    }
    // aynı ada yazdığımız için önbelleği kırmak adına sürüm parametresi ekliyoruz
    return toPmlUrl(dest) + '?v=' + Date.now();
  });

  // ---- accounts
  handle('accounts:list', () => accounts.list());
  handle('accounts:addOffline', ({ name }) => accounts.addOffline(name));
  handle('accounts:setActive', ({ id }) => accounts.setActive(id));
  handle('accounts:remove', ({ id }) => accounts.remove(id));
  handle('accounts:active', () => {
    const a = accounts.active();
    return a ? accounts.publicView(a) : null;
  });

  handle('accounts:msStart', async () => {
    const clientId = store.settings.msClientId;
    const dc = await ms.startDeviceCode(clientId);
    const sessionId = Math.random().toString(36).slice(2);
    const signal = { cancelled: false };
    loginSessions.set(sessionId, signal);
    // poll in the background and report through events
    (async () => {
      try {
        const token = await ms.pollDeviceCode(clientId, dc.deviceCode, {
          interval: dc.interval,
          expiresIn: dc.expiresIn,
          signal,
        });
        send('accounts:msProgress', { sessionId, stage: 'Xbox Live doğrulanıyor' });
        const mcSession = await ms.toMinecraft(token.access_token);
        const acc = accounts.upsertMicrosoft({ msToken: token, mcSession });
        send('accounts:msDone', { sessionId, account: accounts.publicView(acc), accounts: accounts.list() });
      } catch (e) {
        send('accounts:msError', { sessionId, error: e.message, code: e.code || null });
      } finally {
        loginSessions.delete(sessionId);
      }
    })();
    return {
      sessionId,
      userCode: dc.userCode,
      verificationUri: dc.verificationUri,
      verificationUriComplete: dc.verificationUriComplete,
      expiresIn: dc.expiresIn,
    };
  });

  handle('accounts:msCancel', ({ sessionId }) => {
    const s = loginSessions.get(sessionId);
    if (s) s.cancelled = true;
    return true;
  });

  handle('accounts:refresh', async ({ id }) => {
    const raw = accounts.raw(id) || accounts.active();
    if (!raw) throw new Error('Hesap yok.');
    const valid = await accounts.ensureValid(raw, store.settings.msClientId);
    await accounts.refreshProfile(valid);
    return accounts.publicView(valid);
  });

  // ---- minecraft metadata
  handle('mc:versions', async ({ snapshots }) =>
    mojang.listVersions({ snapshots: snapshots ?? store.settings.showSnapshots })
  );
  handle('mc:loaderVersions', ({ loader, mcVersion }) => loaders.listLoaderVersions(loader, mcVersion));
  handle('mc:loaderGameVersions', ({ loader }) => loaders.supportedGameVersions(loader));

  // ---- java
  handle('java:scan', () => javaMgr.scan(true));
  handle('java:install', async ({ major }) => javaMgr.install(major, (p) => send('java:progress', p)));

  // ---- content search
  handle('content:search', ({ opts }) => {
    const o = Object.assign({}, opts);
    if (!o.provider || o.provider === 'default') o.provider = store.settings.defaultProvider;
    return contentApi.search(o);
  });
  handle('content:categories', ({ type }) => contentApi.categories(type || 'mod'));
  handle('content:project', ({ source, id }) => contentApi.getProject(source, id));
  handle('content:versions', ({ source, id, loader, gameVersion }) =>
    contentApi.getVersions(source, id, { loader, gameVersion })
  );

  // ---- profiles
  handle('profiles:list', () =>
    profiles.list().map((p) => ({ ...p, iconUrl: profiles.iconDataUrl(p.icon) }))
  );
  handle('profiles:get', ({ id }) => {
    const p = profiles.view(profiles.require(id));
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('profiles:create', ({ data }) => {
    const p = profiles.create(data);
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('profiles:update', ({ id, patch }) => {
    const p = profiles.update(id, patch);
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('profiles:delete', ({ id, deleteFiles }) => profiles.remove(id, deleteFiles !== false));
  handle('profiles:duplicate', ({ id, name }) => profiles.duplicate(id, name));
  handle('profiles:openFolder', ({ id }) => shell.openPath(P.instance(id)));

  // ---- dosya gezgini
  handle('profiles:listFiles', ({ id, rel }) => profiles.listFiles(id, rel || ''));
  handle('profiles:addFiles', async ({ id, rel }) => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Dosya seç',
      properties: ['openFile', 'multiSelections'],
    });
    if (r.canceled || !r.filePaths.length) return 0;
    return profiles.addFiles(id, rel || '', r.filePaths);
  });
  handle('profiles:deleteFile', ({ id, rel }) => profiles.deleteFile(id, rel));
  handle('profiles:dropFiles', ({ id, mode, rel, prefer, paths }) =>
    profiles.dropFiles(id, { mode, rel, prefer }, Array.isArray(paths) ? paths.filter((x) => typeof x === 'string') : [])
  );
  handle('profiles:revealFile', ({ id, rel }) => {
    const target = profiles.filePath(id, rel);
    return fs.existsSync(target) ? shell.showItemInFolder(target) : shell.openPath(path.dirname(target));
  });
  handle('profiles:openProfileFile', ({ id }) => {
    // profiles.json içindeki kayıt; kullanıcı elle düzenlemek isterse
    const p = profiles.require(id);
    return shell.showItemInFolder(path.join(P.root(), 'profiles.json')) || p.id;
  });

  // ---- dünyalar
  handle('profiles:listWorlds', ({ id }) =>
    profiles.listWorlds(id).map((w) => ({ ...w }))
  );
  handle('profiles:deleteWorld', ({ id, folder }) => profiles.deleteWorld(id, folder));

  handle('profiles:deleteFiles', ({ id, rels }) => profiles.deleteFiles(id, rels));
  handle('profiles:createEntry', ({ id, rel, name, kind }) => profiles.createEntry(id, rel, name, kind));

  handle('profiles:syncFrom', ({ sourceId, targetId, keys }) => profiles.syncFrom(sourceId, targetId, keys));

  // ---- günlükler
  handle('profiles:listLogs', ({ id }) => profiles.listLogs(id));
  handle('profiles:readLog', ({ id, file }) => profiles.readLog(id, file));

  // ---- harici launcher'lardan paket çekme
  handle('profiles:scanExternalPacks', ({ source, dir }) => profiles.scanExternalPacks(source, dir));
  handle('profiles:importExternalPack', async ({ dir, taskKey }) => {
    const p = await profiles.importExternalPack(dir, {}, (x) =>
      send('task:progress', { pendingKey: taskKey, ...x })
    );
    send('task:done', { pendingKey: taskKey });
    return p;
  });

  /** Açılışta çift tıklanan paket dosyası varsa renderer bunu sorar. */
  handle('app:pendingPack', () => {
    const f = pendingPackFile;
    pendingPackFile = null;
    return f;
  });

  handle('profiles:pickPackFile', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Paket seç',
      properties: ['openFile'],
      filters: [
        { name: 'Mod paketi', extensions: ['pmlpack', 'mrpack', 'zip'] },
        { name: 'ParrotModL paketi', extensions: ['pmlpack'] },
        { name: 'Modrinth paketi', extensions: ['mrpack'] },
        { name: 'CurseForge paketi', extensions: ['zip'] },
      ],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  handle('profiles:content', ({ id }) => profiles.listContent(id));
  handle('profiles:identifyContent', ({ id }) => profiles.identifyContent(id));
  handle('profiles:toggleContent', ({ id, uid }) => profiles.toggleContent(id, uid));
  handle('profiles:removeContent', ({ id, uid }) => profiles.removeContent(id, uid));
  handle('profiles:checkUpdates', ({ id }) => profiles.checkUpdates(id));
  handle('profiles:updateContent', ({ id, uid, versionId }) => profiles.updateContent(id, uid, versionId));

  handle('profiles:install', async ({ id, spec }) => {
    const taskId = spec.taskId || Math.random().toString(36).slice(2);
    const res = await profiles.installContent(id, spec, (p) =>
      send('task:progress', { taskId, profileId: id, ...p })
    );
    send('task:done', { taskId, profileId: id });
    return res;
  });

  handle('profiles:compatibility', async ({ id, source, projectId, type }) => {
    const p = profiles.require(id);
    const api = contentApi.provider(source);
    const version = await api.bestVersion(projectId, {
      loader: type === 'mod' && p.loader !== 'vanilla' ? p.loader : null,
      gameVersion: p.mcVersion,
    });
    if (!version) return { ok: false, reason: `Bu profile uygun sürüm yok (${p.mcVersion} / ${p.loader}).` };
    const c = profiles.compatibility(p, version, type || 'mod');
    return { ...c, version };
  });

  handle('content:downloadToFolder', async ({ spec }) => {
    const r = await dialog.showOpenDialog(win, {
      title: 'İndirme klasörünü seç',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled) return null;
    const taskId = Math.random().toString(36).slice(2);
    const out = await profiles.downloadToFolder({ ...spec, targetDir: r.filePaths[0] }, (p) =>
      send('task:progress', { taskId, ...p })
    );
    send('task:done', { taskId });
    return out;
  });

  // ---- modpacks & import/export
  handle('profiles:modpackVersions', ({ id }) => profiles.modpackVersions(id));
  handle('profiles:changeVersion', async ({ id, mcVersion, loaderVersion, name, taskId }) => {
    // ayrı kanal: yeni profilin kartı "başlatılıyor" gibi görünmesin
    const r = await profiles.changeVersion(id, { mcVersion, loaderVersion, name }, (x) => {
      if (x.stage || x.percent != null) send('version:progress', { taskId, stage: x.stage, percent: x.percent });
    });
    return { ...r, profile: { ...r.profile, iconUrl: profiles.iconDataUrl(r.profile.icon) } };
  });
  handle('profiles:setModpackLock', ({ id, locked }) => {
    const p = profiles.setModpackLock(id, locked);
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('profiles:changeModpackVersion', async ({ id, versionId }) => {
    if (launcher.isRunning(id)) throw new Error('Önce oyunu kapat.');
    const p = await profiles.changeModpackVersion(id, versionId, (x) => send('task:progress', { profileId: id, ...x }));
    send('task:done', { profileId: id });
    return { ...p, iconUrl: profiles.iconDataUrl(p.icon) };
  });
  handle('profiles:installModpack', async ({ spec }) => {
    const taskId = Math.random().toString(36).slice(2);
    const p = await profiles.installModpack(spec, (x) => send('task:progress', { taskId, ...x }));
    send('task:done', { taskId });
    return p;
  });

  handle('profiles:export', async ({ id, options }) => {
    const p = profiles.require(id);
    const opts = options || {};
    const format = opts.format === 'mrpack' ? 'mrpack' : 'pmlpack';
    const ext = format === 'mrpack' ? 'mrpack' : 'pmlpack';
    const base = p.name.replace(/[^\w\-. ]/g, '_');
    const r = await dialog.showSaveDialog(win, {
      title: 'Profili dışa aktar',
      defaultPath: `${base}.${ext}`,
      // Seçilen biçim ilk sırada olmalı; kaydetme penceresi ilk filtreyi kullanıyor.
      filters:
        format === 'mrpack'
          ? [
              { name: 'Modrinth paketi', extensions: ['mrpack'] },
              { name: 'ParrotModL paketi', extensions: ['pmlpack'] },
            ]
          : [
              { name: 'ParrotModL paketi', extensions: ['pmlpack'] },
              { name: 'Modrinth paketi', extensions: ['mrpack'] },
            ],
    });
    if (r.canceled) return null;
    /**
     * Kullanıcı kaydetme penceresinde uzantıyı elle değiştirebiliyor; biçimi
     * seçilen uzantıya göre düzeltiyoruz, yoksa .mrpack adlı bir pmlpack oluşur.
     */
    const chosen = path.extname(r.filePath).slice(1).toLowerCase();
    const finalFormat = chosen === 'mrpack' ? 'mrpack' : chosen === 'pmlpack' ? 'pmlpack' : format;
    return profiles.exportPack(id, { ...opts, destFile: r.filePath, format: finalFormat });
  });

  handle('profiles:import', async ({ filePath, taskKey }) => {
    let file = filePath;
    if (!file) {
      const r = await dialog.showOpenDialog(win, {
        title: 'Paket seç',
        properties: ['openFile'],
        filters: [
          { name: 'Mod paketi', extensions: ['pmlpack', 'mrpack', 'zip'] },
          { name: 'ParrotModL paketi', extensions: ['pmlpack'] },
          { name: 'Modrinth paketi', extensions: ['mrpack'] },
          { name: 'CurseForge paketi', extensions: ['zip'] },
        ],
      });
      if (r.canceled) return null;
      file = r.filePaths[0];
    }
    const taskId = Math.random().toString(36).slice(2);
    const p = await profiles.importPack(file, {}, (x) =>
      send('task:progress', { taskId, pendingKey: taskKey, ...x })
    );
    send('task:done', { taskId, pendingKey: taskKey });
    return p;
  });

  // ---- launching
  handle('game:launch', async ({ id, opts }) => {
    const profile = profiles.require(id);
    let account = accounts.active();
    if (!account) throw new Error('Önce bir hesap ekleyin (Microsoft veya çevrimdışı).');
    account = await accounts.ensureValid(account, store.settings.msClientId);
    profiles.markPlayed(id);
    const startedAt = Date.now();
    const res = await launcher.launch(
      { profile, account, settings: store.settings, world: (opts && opts.world) || null },
      (evt) => {
        if (evt.type === 'exit') {
          profiles.addPlayTime(id, (Date.now() - startedAt) / 1000);
          /**
           * Oyun kapanınca pencereyi geri getir. "Gizle" seçeneğinde eskiden
           * sadece minimize geri alınıyordu; gizlenen pencere bir daha
           * görünmüyordu ve kullanıcı Görev Yöneticisi'ne muhtaç kalıyordu.
           * Başka bir oyun hâlâ açıksa pencereyi öne fırlatmıyoruz.
           */
          if (launcher.listRunning().length === 0 && win && !win.isDestroyed()) {
            if (store.settings.afterLaunch === 'minimize') win.restore();
            else if (store.settings.afterLaunch === 'close') {
              win.show();
              win.focus();
            }
          }
        }
        if (evt.type === 'status' || evt.type === 'exit') refreshDiscord();
        send('game:event', evt);
      }
    );
    store.saveProfiles(); // Horizon kurduğu yapıyı profile yazar
    if (store.settings.afterLaunch === 'minimize' && win) win.minimize();
    if (store.settings.afterLaunch === 'close' && win) win.hide();
    return res;
  });

  handle('game:stop', ({ id }) => launcher.stop(id));
  handle('game:running', () => launcher.listRunning());

  // ---- skins
  handle('skins:list', () => skins.list());
  handle('skins:add', async ({ name, variant, dataUrl }) => {
    if (!dataUrl) {
      const r = await dialog.showOpenDialog(win, {
        title: 'Skin PNG seç',
        properties: ['openFile'],
        filters: [{ name: 'PNG', extensions: ['png'] }],
      });
      if (r.canceled) return null;
      return skins.add({ name, variant, filePath: r.filePaths[0] });
    }
    return skins.add({ name, variant, dataUrl });
  });
  handle('skins:addFromUsername', ({ username }) => skins.addFromUsername(username));
  handle('skins:rename', ({ id, name }) => skins.rename(id, name));
  handle('skins:variant', ({ id, variant }) => skins.setVariant(id, variant));
  handle('skins:remove', ({ id }) => skins.remove(id));
  handle('skins:apply', async ({ id }) => {
    let acc = accounts.active();
    if (!acc) throw new Error('Hesap yok.');
    if (acc.type !== 'microsoft') throw new Error('Skin değiştirmek için Microsoft hesabı gerekli.');
    acc = await accounts.ensureValid(acc, store.settings.msClientId);
    await skins.apply(acc.accessToken, id);
    await accounts.refreshProfile(acc);
    return accounts.publicView(acc);
  });
  handle('skins:reset', async () => {
    let acc = accounts.active();
    if (!acc || acc.type !== 'microsoft') throw new Error('Microsoft hesabı gerekli.');
    acc = await accounts.ensureValid(acc, store.settings.msClientId);
    await skins.resetSkin(acc.accessToken);
    await accounts.refreshProfile(acc);
    return accounts.publicView(acc);
  });
  handle('skins:setCape', async ({ capeId }) => {
    let acc = accounts.active();
    if (!acc || acc.type !== 'microsoft') throw new Error('Pelerin seçmek için Microsoft hesabı gerekli.');
    acc = await accounts.ensureValid(acc, store.settings.msClientId);
    await skins.setCape(acc.accessToken, capeId);
    await accounts.refreshProfile(acc);
    return accounts.publicView(acc);
  });
  handle('skins:fetchImage', async ({ url }) => {
    const buf = await net.getBuffer(url);
    return 'data:image/png;base64,' + buf.toString('base64');
  });

  // ---- screenshots
  // Görseller base64 yerine pml:// protokolüyle geliyor — yüzlerce görüntüde
  // arayüzü kilitleyen IPC yükünü ortadan kaldırır.
  handle('shots:list', () => profiles.screenshots().map((s) => ({ ...s, url: toPmlUrl(s.path) })));
  handle('shots:delete', ({ id }) => profiles.deleteScreenshot(id));
  handle('shots:copy', ({ target }) => {
    const img = nativeImage.createFromPath(target);
    clipboard.writeImage(img);
    return true;
  });
  handle('shots:saveAs', async ({ target }) => {
    const r = await dialog.showSaveDialog(win, {
      title: 'Ekran görüntüsünü kaydet',
      defaultPath: path.basename(target),
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (r.canceled) return null;
    fs.copyFileSync(target, r.filePath);
    return r.filePath;
  });
}
