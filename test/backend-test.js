'use strict';
/**
 * Ağ gerektirmeyen arka uç testleri.
 * Çalıştırma:  xvfb-run -a ./node_modules/.bin/electron test/backend-test.js --no-sandbox
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

const results = [];
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => results.push({ name, ok: true }))
    .catch((e) => results.push({ name, ok: false, error: e.message + '\n' + (e.stack || '').split('\n')[1] }));
}

app.whenReady().then(async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'parrot-test-'));
  const src = path.join(__dirname, '..', 'src', 'main');

  const P = require(path.join(src, 'paths'));
  const { Store } = require(path.join(src, 'store'));
  const { Accounts, offlineUuid } = require(path.join(src, 'auth', 'accounts'));
  const { Profiles } = require(path.join(src, 'profiles'));
  const { Skins, validatePng } = require(path.join(src, 'skins'));
  const mojang = require(path.join(src, 'game', 'mojang'));
  const installer = require(path.join(src, 'game', 'installer'));

  const store = new Store();
  store.settings.dataDir = tmpRoot;
  P.setRoot(tmpRoot);
  store.load = null; // yükleme yerine doğrudan ayarla
  store.accounts = { active: null, list: [] };
  store.profiles = [];
  store.skins = [];
  store.saveSettings = () => {};
  store.saveAccounts = () => {};
  store.saveProfiles = () => {};
  store.saveSkins = () => {};

  const accounts = new Accounts(store);
  const profiles = new Profiles(store);
  const skins = new Skins(store);

  // ---------------------------------------------------------- offline uuid
  await test('Çevrimdışı UUID Mojang algoritmasıyla uyumlu', () => {
    // bilinen değer: "Notch" -> b50ad385-829d-3141-a216-7e7d7539ba7f
    assert.strictEqual(offlineUuid('Notch'), 'b50ad385-829d-3141-a216-7e7d7539ba7f');
    assert.strictEqual(offlineUuid('jeb_'), 'a762f560-4fce-3236-812a-b80efff0b62b');
    // sürüm 3 / varyant 2 bitleri doğru yerleşmeli
    assert.strictEqual(offlineUuid('Herhangi')[14], '3');
    assert.ok(['8', '9', 'a', 'b'].includes(offlineUuid('Herhangi')[19]));
  });

  await test('Çevrimdışı hesap eklenir ve aktif olur', () => {
    accounts.addOffline('TestOyuncu');
    const a = accounts.active();
    assert.strictEqual(a.name, 'TestOyuncu');
    assert.strictEqual(a.type, 'offline');
    assert.match(a.uuid, /^[0-9a-f-]{36}$/);
  });

  await test('Geçersiz isim reddedilir', () => {
    assert.throws(() => accounts.addOffline('ab'), /Geçersiz isim/);
    assert.throws(() => accounts.addOffline('çok uzun bir isim var burada'), /Geçersiz isim/);
  });

  // ---------------------------------------------------------- profil
  let profile;
  await test('Profil oluşturulur ve klasörleri açılır', () => {
    profile = profiles.create({ name: 'Test Profili', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.15.11' });
    assert.strictEqual(profile.id, 'test-profili');
    for (const d of ['mods', 'config', 'screenshots', 'resourcepacks', 'shaderpacks']) {
      assert.ok(fs.existsSync(path.join(tmpRoot, 'instances', profile.id, d)), d + ' yok');
    }
  });

  await test('Aynı isimde ikinci profil çakışmaz', () => {
    const p2 = profiles.create({ name: 'Test Profili', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.15.11' });
    assert.strictEqual(p2.id, 'test-profili-2');
    profiles.remove(p2.id, true);
  });

  await test('Uyumluluk kontrolü sürüm ve loader’a bakar', () => {
    const p = profiles.require(profile.id);
    assert.strictEqual(profiles.compatibility(p, { gameVersions: ['1.20.1'], loaders: ['fabric'] }, 'mod').ok, true);
    const bad1 = profiles.compatibility(p, { gameVersions: ['1.19.2'], loaders: ['fabric'] }, 'mod');
    assert.strictEqual(bad1.ok, false);
    assert.match(bad1.reason, /1\.20\.1/);
    const bad2 = profiles.compatibility(p, { gameVersions: ['1.20.1'], loaders: ['forge'] }, 'mod');
    assert.strictEqual(bad2.ok, false);
    // quilt fabric modlarını kabul eder
    const q = { ...p, loader: 'quilt' };
    assert.strictEqual(profiles.compatibility(q, { gameVersions: ['1.20.1'], loaders: ['fabric'] }, 'mod').ok, true);
    // vanilla profile mod kurulamaz
    const v = { ...p, loader: 'vanilla' };
    assert.strictEqual(profiles.compatibility(v, { gameVersions: ['1.20.1'], loaders: [] }, 'mod').ok, false);
    // kaynak paketi loader’a bakmaz
    assert.strictEqual(profiles.compatibility(v, { gameVersions: ['1.20.1'], loaders: [] }, 'resourcepack').ok, true);
  });

  // ---------------------------------------------------------- içerik ve export/import
  await test('İçerik aç/kapa dosyayı .disabled yapar', () => {
    const p = profiles.require(profile.id);
    const modFile = path.join(tmpRoot, 'instances', p.id, 'mods', 'ornek-mod.jar');
    fs.writeFileSync(modFile, 'JAR');
    p.content.push({
      uid: 'abc123',
      source: 'modrinth',
      type: 'mod',
      projectId: 'AANobbMI',
      versionId: 'v1',
      name: 'Sodium',
      fileName: 'ornek-mod.jar',
      file: 'mods/ornek-mod.jar',
      versionNumber: '0.5.3',
      size: 3,
      sha1: '0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a',
      url: 'https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar',
      disabled: false,
    });
    profiles.toggleContent(p.id, 'abc123');
    assert.ok(fs.existsSync(modFile + '.disabled'), 'devre dışı dosya yok');
    profiles.toggleContent(p.id, 'abc123');
    assert.ok(fs.existsSync(modFile), 'geri açılmadı');
  });

  await test('Profil .mrpack olarak dışa aktarılır', async () => {
    const p = profiles.require(profile.id);
    fs.mkdirSync(path.join(tmpRoot, 'instances', p.id, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'instances', p.id, 'config', 'sodium.json'), '{"fps":true}');
    const dest = path.join(tmpRoot, 'disa.mrpack');
    // varsayılan biçim artık .pmlpack; Modrinth biçimi açıkça istenmeli
    await profiles.exportPack(p.id, { destFile: dest, format: 'mrpack', includeConfigs: true });
    assert.ok(fs.existsSync(dest), 'mrpack yazılmadı');
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(dest);
    const index = JSON.parse(zip.getEntry('modrinth.index.json').getData().toString());
    assert.strictEqual(index.formatVersion, 1);
    assert.strictEqual(index.name, 'Test Profili');
    assert.strictEqual(index.dependencies.minecraft, '1.20.1');
    assert.strictEqual(index.dependencies['fabric-loader'], '0.15.11');
    assert.strictEqual(index.files.length, 1);
    assert.strictEqual(index.files[0].path, 'mods/ornek-mod.jar');
    assert.ok(zip.getEntry('parrotmodl.json'), 'parrotmodl.json yok');
    assert.ok(
      zip.getEntries().some((e) => e.entryName.includes('overrides/config/sodium.json')),
      'config override yok: ' + zip.getEntries().map((e) => e.entryName).join(',')
    );
  });

  await test('.mrpack içe aktarılır (indirilemeyen dosya testi atlar)', async () => {
    const dest = path.join(tmpRoot, 'import-test.mrpack');
    const AdmZip = require('adm-zip');
    const zip = new AdmZip();
    zip.addFile(
      'modrinth.index.json',
      Buffer.from(
        JSON.stringify({
          formatVersion: 1,
          game: 'minecraft',
          versionId: '2.0.0',
          name: 'Aktarılan Paket',
          files: [],
          dependencies: { minecraft: '1.20.1', 'forge': '47.2.20' },
        })
      )
    );
    zip.addFile('overrides/config/ayar.txt', Buffer.from('merhaba'));
    zip.addFile('overrides/options.txt', Buffer.from('fov:80'));
    zip.writeZip(dest);

    const imported = await profiles.importPack(dest, {});
    assert.strictEqual(imported.name, 'Aktarılan Paket');
    assert.strictEqual(imported.mcVersion, '1.20.1');
    assert.strictEqual(imported.loader, 'forge');
    assert.strictEqual(imported.loaderVersion, '1.20.1-47.2.20');
    const cfg = path.join(tmpRoot, 'instances', imported.id, 'config', 'ayar.txt');
    assert.ok(fs.existsSync(cfg), 'override kopyalanmadı');
    assert.strictEqual(fs.readFileSync(cfg, 'utf8'), 'merhaba');
    assert.ok(fs.existsSync(path.join(tmpRoot, 'instances', imported.id, 'options.txt')));
  });

  await test('CurseForge paketi manifest’ten okunur', async () => {
    const AdmZip = require('adm-zip');
    const dest = path.join(tmpRoot, 'cf-test.zip');
    const zip = new AdmZip();
    zip.addFile(
      'manifest.json',
      Buffer.from(
        JSON.stringify({
          minecraft: { version: '1.19.2', modLoaders: [{ id: 'fabric-0.14.21', primary: true }] },
          name: 'CF Paketi',
          version: '1.2',
          author: 'birisi',
          files: [],
          overrides: 'overrides',
        })
      )
    );
    zip.addFile('overrides/config/x.cfg', Buffer.from('a=1'));
    zip.writeZip(dest);
    const p = await profiles.importPack(dest, {});
    assert.strictEqual(p.mcVersion, '1.19.2');
    assert.strictEqual(p.loader, 'fabric');
    assert.strictEqual(p.loaderVersion, '0.14.21');
    assert.ok(fs.existsSync(path.join(tmpRoot, 'instances', p.id, 'config', 'x.cfg')));
  });

  await test('Zip-slip saldırısı engellenir', async () => {
    const AdmZip = require('adm-zip');
    const dest = path.join(tmpRoot, 'evil.mrpack');
    const zip = new AdmZip();
    zip.addFile(
      'modrinth.index.json',
      Buffer.from(JSON.stringify({ formatVersion: 1, name: 'Kotu', files: [], dependencies: { minecraft: '1.20.1' } }))
    );
    zip.addFile('overrides/../../../kotu.txt', Buffer.from('hack'));
    zip.writeZip(dest);
    await profiles.importPack(dest, {});
    assert.ok(!fs.existsSync(path.join(tmpRoot, '..', '..', '..', 'kotu.txt')), 'zip-slip korumasız!');
  });

  // ---------------------------------------------------------- ekran görüntüleri
  await test('Ekran görüntüleri tüm profillerden toplanır', () => {
    const p = profiles.require(profile.id);
    const dir = path.join(tmpRoot, 'instances', p.id, 'screenshots');
    fs.writeFileSync(path.join(dir, '2026-01-01_12.00.00.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(dir, 'not-an-image.txt'), 'x');
    const shots = profiles.screenshots();
    assert.ok(shots.length >= 1);
    assert.ok(shots.every((s) => /\.(png|jpe?g)$/i.test(s.file)));
    assert.strictEqual(shots[0].profileName, 'Test Profili');
  });

  // ---------------------------------------------------------- skin
  await test('Skin PNG doğrulaması boyutları kontrol eder', () => {
    const mk = (w, h) => {
      const b = Buffer.alloc(24);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(h, 20);
      return b;
    };
    assert.deepStrictEqual(validatePng(mk(64, 64)), { width: 64, height: 64 });
    assert.deepStrictEqual(validatePng(mk(64, 32)), { width: 64, height: 32 });
    assert.throws(() => validatePng(mk(32, 32)), /64x64/);
    assert.throws(() => validatePng(Buffer.from('not a png')), /PNG değil/);
  });

  await test('Skin kütüphaneye eklenir ve silinir', async () => {
    const png = fs.readFileSync(path.join(__dirname, 'fixtures', 'skin.png'));
    const added = await skins.add({ name: 'Deneme', variant: 'slim', dataUrl: 'data:image/png;base64,' + png.toString('base64') });
    assert.strictEqual(added.variant, 'slim');
    assert.ok(added.dataUrl.startsWith('data:image/png;base64,'));
    assert.ok(fs.existsSync(path.join(tmpRoot, 'skins', added.file)));
    skins.remove(added.id);
    assert.strictEqual(skins.list().length, 0);
  });

  // ---------------------------------------------------------- sürüm/başlatma
  await test('Maven koordinatı dosya yoluna çevrilir', () => {
    assert.strictEqual(
      mojang.mavenToPath('net.fabricmc:fabric-loader:0.15.11'),
      path.join('net', 'fabricmc', 'fabric-loader', '0.15.11', 'fabric-loader-0.15.11.jar')
    );
    assert.strictEqual(
      mojang.mavenToPath('org.lwjgl:lwjgl:3.3.3:natives-windows'),
      path.join('org', 'lwjgl', 'lwjgl', '3.3.3', 'lwjgl-3.3.3-natives-windows.jar')
    );
    assert.strictEqual(
      mojang.mavenToPath('net.minecraftforge:forge:1.20.1-47.2.20:universal@zip'),
      path.join('net', 'minecraftforge', 'forge', '1.20.1-47.2.20', 'forge-1.20.1-47.2.20-universal.zip')
    );
  });

  await test('Kural değerlendirme işletim sistemine göre çalışır', () => {
    assert.strictEqual(mojang.matchRules([{ action: 'allow' }]), true);
    assert.strictEqual(mojang.matchRules([{ action: 'allow', os: { name: 'nosuchos' } }]), false);
    assert.strictEqual(mojang.matchRules([{ action: 'allow', os: { name: mojang.OS_NAME } }]), true);
    assert.strictEqual(
      mojang.matchRules([{ action: 'allow' }, { action: 'disallow', os: { name: mojang.OS_NAME } }]),
      false
    );
    assert.strictEqual(
      mojang.matchRules([{ action: 'allow', features: { has_custom_resolution: true } }], { has_custom_resolution: true }),
      true
    );
    assert.strictEqual(
      mojang.matchRules([{ action: 'allow', features: { is_demo_user: true } }], { is_demo_user: false }),
      false
    );
  });

  await test('Sürüm JSON birleştirme (inheritsFrom) doğru çalışır', async () => {
    // sahte vanilla + fabric sürümleri diske yaz
    const vdir = path.join(tmpRoot, 'versions', 'fake-1.20.1');
    fs.mkdirSync(vdir, { recursive: true });
    fs.writeFileSync(
      path.join(vdir, 'fake-1.20.1.json'),
      JSON.stringify({
        id: 'fake-1.20.1',
        mainClass: 'net.minecraft.client.main.Main',
        assets: '5',
        type: 'release',
        libraries: [{ name: 'com.mojang:logging:1.0' }, { name: 'org.lwjgl:lwjgl:3.3.1' }],
        arguments: { game: ['--username', '${auth_player_name}'], jvm: ['-Dfoo=bar', '-cp', '${classpath}'] },
      })
    );
    const fdir = path.join(tmpRoot, 'versions', 'fake-fabric');
    fs.mkdirSync(fdir, { recursive: true });
    fs.writeFileSync(
      path.join(fdir, 'fake-fabric.json'),
      JSON.stringify({
        id: 'fake-fabric',
        inheritsFrom: 'fake-1.20.1',
        mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
        libraries: [{ name: 'net.fabricmc:fabric-loader:0.15.11', url: 'https://maven.fabricmc.net/' }, { name: 'org.lwjgl:lwjgl:3.3.1' }],
        arguments: { jvm: ['-DfabricLoader=true'] },
      })
    );

    const loaders = require(path.join(src, 'game', 'loaders'));
    const merged = await mojang.resolveVersionJson('fake-fabric', (id) => loaders.readLocalVersion(id));
    assert.strictEqual(merged.mainClass, 'net.fabricmc.loader.impl.launch.knot.KnotClient', 'child mainClass kazanmalı');
    assert.strictEqual(merged.assets, '5', 'parent alanı miras alınmalı');
    // lwjgl iki kez geçiyor -> tek kalmalı, fabric-loader eklenmiş olmalı
    const names = merged.libraries.map((l) => l.name);
    assert.strictEqual(names.filter((n) => n.startsWith('org.lwjgl:lwjgl')).length, 1, 'kütüphane tekrarı silinmedi');
    assert.ok(names.includes('net.fabricmc:fabric-loader:0.15.11'));
    assert.ok(merged.arguments.jvm.includes('-DfabricLoader=true'));
    assert.ok(merged.arguments.jvm.includes('-cp'));
    return merged;
  });

  await test('Başlatma komutu doğru üretilir', async () => {
    const loaders = require(path.join(src, 'game', 'loaders'));
    const version = await mojang.resolveVersionJson('fake-fabric', (id) => loaders.readLocalVersion(id));
    const p = profiles.require(profile.id);
    const clientJar = path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar');
    fs.mkdirSync(path.dirname(clientJar), { recursive: true });
    fs.writeFileSync(clientJar, 'JAR');
    const libFile = path.join(tmpRoot, 'libraries', 'fake.jar');
    fs.mkdirSync(path.dirname(libFile), { recursive: true });
    fs.writeFileSync(libFile, 'LIB');

    const prepared = {
      java: { path: '/usr/bin/java', major: 17 },
      version,
      versionId: 'fake-fabric',
      clientJar,
      classpath: [libFile],
      nativesDir: path.join(tmpRoot, 'natives'),
      assetIndexId: '5',
      legacyAssets: false,
    };
    const account = { name: 'TestOyuncu', uuid: '11111111-2222-3333-4444-555555555555', accessToken: 'TOKEN', type: 'offline' };
    const settings = { memoryMb: 4096, jvmArgs: '-XX:+UseG1GC', width: 1280, height: 720, showConsole: true };
    const cmd = installer.buildCommand(prepared, p, account, settings);

    const s = cmd.args.join(' ');
    assert.ok(cmd.args.includes('net.fabricmc.loader.impl.launch.knot.KnotClient'), 'mainClass yok');
    assert.ok(s.includes('--username TestOyuncu'), 'oyuncu adı yerleştirilmedi: ' + s);
    assert.ok(s.includes('-Xmx4096M'), 'bellek ayarı yok');
    assert.ok(s.includes('-XX:+UseG1GC'), 'kullanıcı JVM argümanı yok');
    assert.ok(s.includes('-DfabricLoader=true'), 'loader JVM argümanı yok');
    /* Windows'ta classpath komut satırında değil CLASSPATH ortam değişkeninde
     * olur (Java'nın argfile kodlama tuzağı). İkisinden hangisiyse onu okuruz. */
    const cp = (cmd.env && cmd.env.CLASSPATH) || cmd.args[cmd.args.indexOf('-cp') + 1];
    assert.ok(cp, 'classpath hiçbir yerde verilmemiş');
    if (process.platform === 'win32') {
      assert.ok(!cmd.args.includes('-cp'), 'Windows’ta -cp komut satırında kalmış (bozuk kodlama riski)');
      assert.strictEqual(cmd.env.CLASSPATH, cp, 'CLASSPATH ortam değişkeni ayarlanmamış');
    }
    assert.ok(cp.includes(clientJar), 'client jar classpath’te yok');
    assert.ok(cp.includes(libFile), 'kütüphane classpath’te yok');
    assert.ok(s.includes('--width 1280'), 'çözünürlük yok');
    assert.strictEqual(cmd.cwd, path.join(tmpRoot, 'instances', p.id));
    // ${...} yer tutucusu kalmamalı
    assert.ok(!/\$\{(auth_player_name|classpath|natives_directory|version_name)\}/.test(s), 'yer tutucu kalmış: ' + s);
  });

  await test('Eski (legacy) minecraftArguments biçimi desteklenir', () => {
    const version = {
      id: 'legacy',
      mainClass: 'net.minecraft.client.Minecraft',
      minecraftArguments: '--username ${auth_player_name} --session ${auth_session} --gameDir ${game_directory}',
      libraries: [],
      type: 'release',
    };
    const p = profiles.require(profile.id);
    const prepared = {
      java: { path: '/usr/bin/java', major: 8 },
      version,
      versionId: 'legacy',
      clientJar: path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar'),
      classpath: [],
      nativesDir: path.join(tmpRoot, 'natives'),
      assetIndexId: 'legacy',
      legacyAssets: true,
    };
    const cmd = installer.buildCommand(
      prepared,
      p,
      { name: 'Eski', uuid: 'abcd', accessToken: '0', type: 'offline' },
      { memoryMb: 2048, jvmArgs: '' }
    );
    const s = cmd.args.join(' ');
    assert.ok(s.includes('--username Eski'));
    assert.ok(s.includes('token:0:abcd'));
    assert.ok(!s.includes('${'), 'yer tutucu kalmış: ' + s);
  });

  await test('Kütüphane planlama indirme listesi ve classpath üretir', () => {
    const version = {
      libraries: [
        {
          name: 'com.example:lib:1.0',
          downloads: { artifact: { path: 'com/example/lib/1.0/lib-1.0.jar', url: 'https://example/lib.jar', sha1: 'abc', size: 10 } },
        },
        { name: 'only.name:dep:2.0', url: 'https://maven.example/' },
        {
          name: 'disallowed:lib:1.0',
          rules: [{ action: 'disallow', os: { name: mojang.OS_NAME } }],
          downloads: { artifact: { path: 'x/y.jar', url: 'https://example/x.jar' } },
        },
      ],
    };
    const plan = mojang.planLibraries(version);
    const urls = plan.downloads.map((d) => d.url);
    assert.ok(urls.includes('https://example/lib.jar'));
    assert.ok(urls.some((u) => u === 'https://maven.example/only/name/dep/2.0/dep-2.0.jar'), urls.join(','));
    assert.ok(!urls.includes('https://example/x.jar'), 'engellenen kütüphane eklendi');
    assert.strictEqual(plan.classpath.length, 2);
  });

  await test('Java sürüm gereksinimi sürüm JSON’undan okunur', () => {
    const javaMgr = require(path.join(src, 'game', 'java'));
    assert.strictEqual(javaMgr.requiredMajor({ javaVersion: { majorVersion: 21 } }), 21);
    assert.strictEqual(javaMgr.requiredMajor({}), 8);
  });

  await test('Modrinth arama sorgusu doğru kurulur', () => {
    // sorgu kurucuyu ağ olmadan doğrulamak için getJson’u geçici olarak değiştiriyoruz
    const net = require(path.join(src, 'net'));
    const modrinth = require(path.join(src, 'api', 'modrinth'));
    const orig = net.getJson;
    let captured = null;
    net.getJson = async (url) => {
      captured = url;
      return { total_hits: 0, offset: 0, hits: [] };
    };
    return modrinth
      .search({ query: 'sodium', type: 'mod', loader: 'fabric', gameVersion: '1.20.1', limit: 20 })
      .then(() => {
        net.getJson = orig;
        const decoded = decodeURIComponent(captured);
        assert.ok(decoded.includes('query=sodium'), captured);
        assert.ok(decoded.includes('"project_type:mod"'), decoded);
        assert.ok(decoded.includes('"categories:fabric"'), decoded);
        assert.ok(decoded.includes('"versions:1.20.1"'), decoded);
      })
      .catch((e) => {
        net.getJson = orig;
        throw e;
      });
  });

  await test('CurseForge sorgusu classId ve loader tipini gönderir', () => {
    const net = require(path.join(src, 'net'));
    const cf = require(path.join(src, 'api', 'curseforge'));
    const orig = net.getJson;
    let captured = null;
    net.getJson = async (url) => {
      captured = url;
      return { pagination: { totalCount: 0 }, data: [] };
    };
    return cf
      .search({ query: 'jei', type: 'mod', loader: 'forge', gameVersion: '1.20.1' })
      .then(() => {
        net.getJson = orig;
        assert.ok(captured.includes('gameId=432'), captured);
        assert.ok(captured.includes('classId=6'), captured);
        assert.ok(captured.includes('modLoaderType=1'), captured);
        assert.ok(captured.includes('gameVersion=1.20.1'), captured);
      })
      .catch((e) => {
        net.getJson = orig;
        throw e;
      });
  });

  await test('Bağımlılık çözümleyici zincirleme çalışır ve döngüye girmez', async () => {
    const content = require(path.join(src, 'api', 'content'));
    const modrinth = require(path.join(src, 'api', 'modrinth'));
    const origBest = modrinth.bestVersion;
    const origProj = modrinth.getProject;
    const graph = {
      A: { id: 'vA', projectId: 'A', file: { url: 'u/a', name: 'a.jar' }, dependencies: [{ projectId: 'B', type: 'required' }] },
      B: { id: 'vB', projectId: 'B', file: { url: 'u/b', name: 'b.jar' }, dependencies: [{ projectId: 'C', type: 'required' }, { projectId: 'D', type: 'optional' }] },
      C: { id: 'vC', projectId: 'C', file: { url: 'u/c', name: 'c.jar' }, dependencies: [{ projectId: 'A', type: 'required' }] },
      D: { id: 'vD', projectId: 'D', file: { url: 'u/d', name: 'd.jar' }, dependencies: [] },
    };
    modrinth.bestVersion = async (id) => graph[id] || null;
    modrinth.getProject = async (id) => ({ id, title: 'Proje ' + id });
    try {
      const res = await content.resolveWithDependencies('modrinth', graph.A, { loader: 'fabric', gameVersion: '1.20.1' });
      const ids = res.deps.map((d) => d.version.projectId).sort();
      assert.deepStrictEqual(ids, ['B', 'C'], 'zorunlu bağımlılıklar yanlış: ' + ids.join(','));
      assert.strictEqual(res.missing.length, 0);
    } finally {
      modrinth.bestVersion = origBest;
      modrinth.getProject = origProj;
    }
  });

  await test('Bulunamayan bağımlılık raporlanır', async () => {
    const content = require(path.join(src, 'api', 'content'));
    const modrinth = require(path.join(src, 'api', 'modrinth'));
    const origBest = modrinth.bestVersion;
    modrinth.bestVersion = async () => null;
    try {
      const root = { id: 'v1', projectId: 'X', file: { url: 'u', name: 'x.jar' }, dependencies: [{ projectId: 'Y', type: 'required' }] };
      const res = await content.resolveWithDependencies('modrinth', root, {});
      assert.strictEqual(res.deps.length, 0);
      assert.strictEqual(res.missing.length, 1);
      assert.strictEqual(res.missing[0].projectId, 'Y');
    } finally {
      modrinth.bestVersion = origBest;
    }
  });

  await test('Profil silinince klasörü de gider', async () => {
    const p = profiles.create({ name: 'Silinecek', mcVersion: '1.20.1', loader: 'vanilla' });
    const dir = path.join(tmpRoot, 'instances', p.id);
    assert.ok(fs.existsSync(dir));
    await profiles.remove(p.id, true);
    assert.ok(!fs.existsSync(dir), 'klasör silinmedi');
    assert.ok(!profiles.get(p.id), 'profil listede kaldı');
  });


  // ------------------------------------------- yeni: uzun komut / bootstrap / klasörleme
  await test('Uzun komut satırı @argfile ile dosyaya yazılır (8191 limiti)', async () => {
    const loaders = require(path.join(src, 'game', 'loaders'));
    const version = await mojang.resolveVersionJson('fake-fabric', (id) => loaders.readLocalVersion(id));
    const p = profiles.require(profile.id);
    // gerçek bir modlu profildeki gibi devasa bir classpath üret
    const many = [];
    const libDir = path.join(tmpRoot, 'libraries', 'big');
    fs.mkdirSync(libDir, { recursive: true });
    for (let i = 0; i < 260; i++) {
      const f = path.join(libDir, `kutuphane-numara-${i}-cok-uzun-dosya-adi-olsun-diye.jar`);
      fs.writeFileSync(f, 'x');
      many.push(f);
    }
    const prepared = {
      java: { path: '/usr/bin/java', major: 21 },
      version,
      versionId: 'fake-fabric',
      clientJar: path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar'),
      classpath: many,
      nativesDir: path.join(tmpRoot, 'natives'),
      assetIndexId: '5',
      legacyAssets: false,
    };
    const account = { name: 'Uzun', uuid: 'abcd', accessToken: '0', type: 'offline' };
    const cmd = installer.buildCommand(prepared, p, account, { memoryMb: 4096, jvmArgs: '' });

    const plain = cmd.rawArgs.join(' ');
    assert.ok(plain.length > 8191, 'test kurgusu yetersiz: komut zaten kısa (' + plain.length + ')');
    assert.strictEqual(cmd.args.length, 1, 'argfile kullanılmadı');
    assert.ok(cmd.args[0].startsWith('@'), 'argüman @dosya biçiminde değil');
    assert.ok(fs.existsSync(cmd.argFile), 'argüman dosyası yazılmadı');
    const written = fs.readFileSync(cmd.argFile, 'utf8');
    assert.ok(written.includes('Uzun'), 'oyuncu adı argüman dosyasında yok');
    assert.ok(written.split('\n').length > 10, 'argüman dosyası satır satır değil');
    // Windows yolları kaçışlı olmalı
    const q = installer.quoteArgFile('C:\\Users\\Test\\bir klasör\\a.jar');
    assert.ok(q.startsWith('"') && q.endsWith('"'), 'boşluklu yol tırnaklanmadı: ' + q);
    assert.ok(q.includes('\\\\'), 'ters eğik çizgi ikilenmedi: ' + q);
  });

  await test('Java 8 profilinde @argfile kullanılmaz', async () => {
    const loaders = require(path.join(src, 'game', 'loaders'));
    const version = await mojang.resolveVersionJson('fake-fabric', (id) => loaders.readLocalVersion(id));
    const p = profiles.require(profile.id);
    const many = [];
    for (let i = 0; i < 260; i++) many.push(path.join(tmpRoot, 'libraries', 'big', `kutuphane-numara-${i}-cok-uzun-dosya-adi-olsun-diye.jar`));
    const prepared = {
      java: { path: '/usr/bin/java', major: 8 },
      version, versionId: 'fake-fabric',
      clientJar: path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar'),
      classpath: many, nativesDir: path.join(tmpRoot, 'natives'),
      assetIndexId: '5', legacyAssets: false,
    };
    const cmd = installer.buildCommand(prepared, p, { name: 'X', uuid: 'a', accessToken: '0', type: 'offline' }, { memoryMb: 2048, jvmArgs: '' });
    assert.ok(!cmd.argFile, 'Java 8 için argfile üretilmemeli');
    assert.ok(cmd.args.length > 5);
  });

  await test('NeoForge/Forge 1.17+ client jar classpath’e eklenmez', () => {
    const p = profiles.require(profile.id);
    const clientJar = path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar');
    const libFile = path.join(tmpRoot, 'libraries', 'fake.jar');
    fs.mkdirSync(path.dirname(libFile), { recursive: true });
    fs.writeFileSync(libFile, 'LIB');

    const mk = (mainClass) =>
      installer.buildCommand(
        {
          java: { path: '/usr/bin/java', major: 21 },
          version: { id: 'v', mainClass, libraries: [], arguments: { game: [], jvm: ['-cp', '${classpath}'] } },
          versionId: 'v',
          clientJar,
          classpath: [libFile],
          nativesDir: path.join(tmpRoot, 'natives'),
          assetIndexId: '5',
          legacyAssets: false,
        },
        p,
        { name: 'X', uuid: 'a', accessToken: '0', type: 'offline' },
        { memoryMb: 2048, jvmArgs: '' }
      );

    const boot = mk('cpw.mods.bootstraplauncher.BootstrapLauncher');
    const cpBoot = boot.rawArgs[boot.rawArgs.indexOf('-cp') + 1];
    assert.ok(!cpBoot.includes(clientJar), 'bootstrap sürümünde client jar classpath’te kalmış (çift modül hatası)');
    assert.ok(cpBoot.includes(libFile), 'kütüphane classpath’ten düşmüş');

    const vanilla = mk('net.minecraft.client.main.Main');
    const cpVanilla = vanilla.rawArgs[vanilla.rawArgs.indexOf('-cp') + 1];
    assert.ok(cpVanilla.includes(clientJar), 'vanilla sürümde client jar classpath’te olmalı');
  });

  await test('CurseForge içeriği doğru klasöre yönlendirilir', () => {
    const { resolveContentKind } = require(path.join(src, 'profiles'));
    assert.strictEqual(resolveContentKind('shader', 'BSL_v8.zip'), 'shader');
    assert.strictEqual(resolveContentKind('resourcepack', 'Faithful.zip'), 'resourcepack');
    assert.strictEqual(resolveContentKind('mod', 'jei-1.20.1.jar'), 'mod');
    // proje türü bilinmiyorsa uzantı ve isimden çıkar
    assert.strictEqual(resolveContentKind(null, 'jei-1.20.1.jar'), 'mod');
    assert.strictEqual(resolveContentKind(null, 'ComplementaryShaders_r5.zip'), 'shader');
    assert.strictEqual(resolveContentKind(null, 'Faithful32x.zip'), 'resourcepack');
  });

  // ------------------------------------------------- paket yolu güvenliği
  await test('Paket dosya yolu profil klasörünün dışına çıkamaz', () => {
    const { safeJoin } = require(path.join(src, 'profiles'));
    const base = path.join(tmpRoot, 'instances', 'deneme');
    // normal yollar çalışmalı
    assert.strictEqual(safeJoin(base, 'mods/jei.jar'), path.join(base, 'mods', 'jei.jar'));
    assert.strictEqual(safeJoin(base, 'config\\alt\\x.cfg'), path.join(base, 'config', 'alt', 'x.cfg'));
    // saldırı biçimleri reddedilmeli
    for (const kotu of [
      '../../../ELE-GECIRILDI.txt',
      '..\\..\\..\\kotu.exe',
      '/mutlak/yol.txt',
      'C:\\Windows\\System32\\kotu.dll',
      'mods/../../../disari.jar',
      '',
      null,
    ]) {
      assert.throws(() => safeJoin(base, kotu), /güvenli olmayan/i, 'kabul edildi: ' + kotu);
    }
    // komşu klasör ön ek olarak kabul edilmemeli
    assert.throws(() => safeJoin(base, '../deneme-kotu/x.jar'), /güvenli olmayan/i);
  });

  await test('.mrpack yol kaçışı içeren dosyayı kurmaz', async () => {
    const AdmZip = require('adm-zip');
    const net = require(path.join(src, 'net'));
    const dest = path.join(tmpRoot, 'yol-kacisi.mrpack');
    const zip = new AdmZip();
    zip.addFile(
      'modrinth.index.json',
      Buffer.from(
        JSON.stringify({
          formatVersion: 1,
          name: 'Kotu Paket',
          dependencies: { minecraft: '1.20.1' },
          files: [
            {
              path: '../../../../ELE-GECIRILDI.txt',
              downloads: ['https://cdn.modrinth.com/data/x/versions/y/z.jar'],
              fileSize: 7,
            },
          ],
        })
      )
    );
    zip.writeZip(dest);

    // indirme gerçekleşirse nereye yazıldığını yakala
    const orig = net.download;
    let yazilan = null;
    net.download = async (spec) => {
      yazilan = spec.dest;
      fs.mkdirSync(path.dirname(spec.dest), { recursive: true });
      fs.writeFileSync(spec.dest, 'x');
      return { dest: spec.dest, skipped: false };
    };
    try {
      const p = await profiles.importPack(dest, {});
      assert.strictEqual(yazilan, null, 'profil dışına yazıldı: ' + yazilan);
      const kayit = (p.content || [])[0];
      assert.ok(kayit && kayit.failed, 'zararlı dosya hata olarak işaretlenmedi');
      assert.ok(!kayit.file.includes('..'), 'kayıtta hâlâ kaçış yolu var: ' + kayit.file);
    } finally {
      net.download = orig;
    }
  });

  await test('Paket yalnızca bilinen adreslerden indirir', () => {
    const { checkDownloadUrl } = require(path.join(src, 'profiles'));
    assert.ok(checkDownloadUrl('https://cdn.modrinth.com/data/a/b.jar'));
    assert.ok(checkDownloadUrl('https://mediafilez.forgecdn.net/files/1/2/x.jar'));
    assert.throws(() => checkDownloadUrl('https://kotu-site.example/x.jar'), /İzin verilmeyen/);
    assert.throws(() => checkDownloadUrl('http://cdn.modrinth.com/x.jar'), /https/);
    assert.throws(() => checkDownloadUrl('file:///C:/Windows/x.dll'), /https/);
    // alan adı sonu benzeri kandırmaca
    assert.throws(() => checkDownloadUrl('https://cdn.modrinth.com.kotu.example/x.jar'), /İzin verilmeyen/);
  });

  // ------------------------------------------------- oturum anahtarı gizleme
  await test('Oturum anahtarı günlüğe düz metin yazılmaz', () => {
    const launcher = require(path.join(src, 'game', 'launcher'));
    const JETON = 'eyJhbGciOiJSUzI1NiJ9.GIZLI_OTURUM_ANAHTARI.imza';
    const args = [
      '-Xmx4096M',
      'net.minecraft.client.main.Main',
      '--username',
      'Oyuncu',
      '--accessToken',
      JETON,
      '--uuid',
      '1111',
      '--xuid',
      '2222222222',
    ];
    const gizli = launcher.redactArgs(args).join(' ');
    assert.ok(!gizli.includes(JETON), 'anahtar komut satırında kaldı');
    assert.ok(!gizli.includes('2222222222'), 'xuid komut satırında kaldı');
    assert.ok(gizli.includes('--username Oyuncu'), 'oyuncu adı da gizlenmiş (gerekmiyor)');
    assert.ok(gizli.includes('--uuid 1111'), 'uuid gizlenmemeli');

    // eski biçim: --session token:<anahtar>:<uuid>
    const eski = launcher.redactArgs(['--session', 'token:' + JETON + ':1111']).join(' ');
    assert.ok(!eski.includes(JETON), 'eski biçimde anahtar kaldı');

    // modun bastığı satırda geçse bile maskelenmeli
    const redact = launcher.makeRedactor({ accessToken: JETON, xuid: '2222222222' });
    const satir = redact('[Mod] baslatiliyor accessToken=' + JETON + ' tamam');
    assert.ok(!satir.includes(JETON), 'günlük satırında anahtar kaldı');
    assert.ok(satir.includes('[Mod] baslatiliyor'), 'satırın geri kalanı bozuldu');
  });

  // ------------------------------------------------- java sürüm seçimi
  await test('Minecraft 1.17 (Java 16) sistemdeki daha yeni Java ile açılır', () => {
    const javaMgr = require(path.join(src, 'game', 'java'));
    const j8 = { path: '/java8', major: 8 };
    const j17 = { path: '/java17', major: 17 };
    const j21 = { path: '/java21', major: 21 };
    const kurulu = [j21, j17, j8];

    // tam eşleşme varsa o seçilir
    assert.strictEqual(javaMgr.chooseJava(kurulu, 17), j17);
    assert.strictEqual(javaMgr.chooseJava(kurulu, 21), j21);
    assert.strictEqual(javaMgr.chooseJava(kurulu, 8), j8);

    // 1.17 Java 16 ister; sistemde 16 yok ama 17 var -> 17 kullanılmalı
    const bulunan = javaMgr.chooseJava(kurulu, 16);
    assert.ok(bulunan, 'Java 16 için yedek bulunamadı (1.17 profilleri hiç açılmaz)');
    assert.strictEqual(bulunan, j17, 'en yakın büyük sürüm yerine başkası seçildi');
    // sadece 21 varsa yine açılmalı
    assert.strictEqual(javaMgr.chooseJava([j21], 16), j21);

    // 1.16 ve öncesi LWJGL2 kullanır; Java 8 yoksa yenisi zorlanmamalı
    assert.strictEqual(javaMgr.chooseJava([j17, j21], 8), null, 'eski sürüme yeni Java verilmemeli');
    assert.strictEqual(javaMgr.chooseJava([], 17), null);

    // Adoptium'da JRE 16 yok; indirilecek sürüm 17'ye yuvarlanmalı
    assert.strictEqual(javaMgr.installableMajor(16), 17, 'Java 16 indirilmeye çalışılıyor (Adoptium’da yok)');
    assert.strictEqual(javaMgr.installableMajor(8), 8);
    assert.strictEqual(javaMgr.installableMajor(17), 17);
    assert.strictEqual(javaMgr.installableMajor(21), 21);
  });

  // ------------------------------------------------- .pmlpack biçimi
  await test('.pmlpack dışa aktarılır ve manifesti eksiksizdir', async () => {
    const AdmZip = require('adm-zip');
    const p = profiles.create({
      name: 'Pml Deneme',
      mcVersion: '1.20.1',
      loader: 'fabric',
      loaderVersion: '0.15.11',
      memoryMb: 6144,
      jvmArgs: '-XX:+UseZGC',
    });
    const dir = path.join(tmpRoot, 'instances', p.id);
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'ayar.txt'), 'deger=1');
    fs.writeFileSync(path.join(dir, 'options.txt'), 'fov:90');
    fs.writeFileSync(path.join(dir, 'mods', 'elle-eklenen.jar'), 'YEREL');
    fs.writeFileSync(path.join(dir, 'mods', 'uzak.jar'), 'UZAK');

    const gercek = profiles.require(p.id);
    gercek.content = [
      {
        uid: 'a1',
        source: 'modrinth',
        type: 'mod',
        projectId: 'AANobbMI',
        versionId: 'v1',
        name: 'Sodium',
        fileName: 'uzak.jar',
        file: 'mods/uzak.jar',
        versionNumber: '0.5.8',
        size: 4,
        sha1: 'abc',
        url: 'https://cdn.modrinth.com/data/AANobbMI/versions/v1/uzak.jar',
        disabled: false,
      },
      {
        uid: 'b2',
        source: 'unknown',
        type: 'mod',
        name: 'Elle eklenen',
        fileName: 'elle-eklenen.jar',
        file: 'mods/elle-eklenen.jar',
        url: '',
        disabled: true,
      },
    ];

    const out = path.join(tmpRoot, 'deneme.pmlpack');
    const res = await profiles.exportPack(p.id, { destFile: out, format: 'pmlpack', version: '2.5.0', author: 'Yukasu' });
    assert.strictEqual(res.format, 'pmlpack');
    assert.ok(fs.existsSync(out), 'paket yazılmadı');

    const zip = new AdmZip(out);
    const man = JSON.parse(zip.getEntry('parrotmodl.pack.json').getData().toString('utf8'));
    assert.strictEqual(man.format, 'pmlpack');
    assert.strictEqual(man.name, 'Pml Deneme');
    assert.strictEqual(man.version, '2.5.0');
    assert.strictEqual(man.author, 'Yukasu');
    assert.strictEqual(man.minecraft.version, '1.20.1');
    assert.strictEqual(man.minecraft.loader, 'fabric');
    assert.strictEqual(man.minecraft.loaderVersion, '0.15.11');
    assert.strictEqual(man.settings.memoryMb, 6144);
    assert.strictEqual(man.settings.jvmArgs, '-XX:+UseZGC');
    assert.strictEqual(man.content.length, 2);

    const uzak = man.content.find((c) => c.file === 'mods/uzak.jar');
    const yerel = man.content.find((c) => c.file === 'mods/elle-eklenen.jar');
    assert.ok(!uzak.embedded, 'indirilebilir mod gereksiz yere gömülmüş');
    assert.strictEqual(uzak.projectId, 'AANobbMI', 'mod kimliği kayboldu');
    assert.ok(yerel.embedded, 'elle eklenen mod gömülmedi');
    assert.strictEqual(yerel.disabled, true, 'devre dışı durumu kayboldu');
    // gömülü dosya ve override'lar pakette olmalı
    assert.ok(zip.getEntry('overrides/mods/elle-eklenen.jar'), 'gömülü mod pakete konmadı');
    assert.ok(zip.getEntry('overrides/config/ayar.txt'), 'config eklenmedi');
    assert.ok(zip.getEntry('overrides/options.txt'), 'options.txt eklenmedi');
    // options.txt bir kez eklenmeli
    const optSayisi = zip.getEntries().filter((e) => e.entryName.replace(/\\/g, '/') === 'overrides/options.txt').length;
    assert.strictEqual(optSayisi, 1, 'options.txt pakete iki kez konmuş');
  });

  await test('.pmlpack içe aktarılınca profil birebir geri gelir', async () => {
    const net = require(path.join(src, 'net'));
    const out = path.join(tmpRoot, 'deneme.pmlpack');
    const orig = net.download;
    net.download = async (spec) => {
      fs.mkdirSync(path.dirname(spec.dest), { recursive: true });
      fs.writeFileSync(spec.dest, 'UZAK');
      return { dest: spec.dest, skipped: false };
    };
    try {
      const p = await profiles.importPack(out, { name: 'Geri Gelen' });
      assert.strictEqual(p.name, 'Geri Gelen');
      assert.strictEqual(p.mcVersion, '1.20.1');
      assert.strictEqual(p.loader, 'fabric');
      assert.strictEqual(p.loaderVersion, '0.15.11');
      assert.strictEqual(p.memoryMb, 6144, 'bellek ayarı taşınmadı');
      assert.strictEqual(p.jvmArgs, '-XX:+UseZGC', 'JVM argümanları taşınmadı');
      assert.strictEqual(p.packInfo.format, 'pmlpack');

      const dir = path.join(tmpRoot, 'instances', p.id);
      assert.ok(fs.existsSync(path.join(dir, 'config', 'ayar.txt')), 'config gelmedi');
      assert.ok(fs.existsSync(path.join(dir, 'options.txt')), 'options.txt gelmedi');

      const icerik = profiles.listContent(p.id);
      assert.strictEqual(icerik.length, 2, 'içerik sayısı tutmuyor');
      const uzak = icerik.find((c) => c.file === 'mods/uzak.jar');
      const yerel = icerik.find((c) => c.file === 'mods/elle-eklenen.jar');
      assert.strictEqual(uzak.projectId, 'AANobbMI', 'mod kimliği geri gelmedi');
      assert.strictEqual(uzak.name, 'Sodium', 'mod adı geri gelmedi');
      assert.ok(uzak.exists, 'indirilen mod diskte yok');
      assert.strictEqual(yerel.disabled, true, 'devre dışı durumu geri gelmedi');
      assert.ok(
        fs.existsSync(path.join(dir, 'mods', 'elle-eklenen.jar.disabled')),
        'devre dışı mod diskte .disabled olarak durmalı'
      );
    } finally {
      net.download = orig;
    }
  });

  await test('.mrpack dışa aktarma hâlâ çalışıyor', async () => {
    const AdmZip = require('adm-zip');
    const p = profiles.list().find((x) => x.name === 'Pml Deneme');
    const out = path.join(tmpRoot, 'uyumluluk.mrpack');
    const res = await profiles.exportPack(p.id, { destFile: out, format: 'mrpack' });
    assert.strictEqual(res.format, 'mrpack');
    const zip = new AdmZip(out);
    assert.ok(zip.getEntry('modrinth.index.json'), 'Modrinth index yok');
    const idx = JSON.parse(zip.getEntry('modrinth.index.json').getData().toString('utf8'));
    assert.strictEqual(idx.dependencies.minecraft, '1.20.1');
    assert.strictEqual(idx.dependencies['fabric-loader'], '0.15.11');
  });

  await test('Gelecekteki .pmlpack biçimi açıkça reddedilir', async () => {
    const AdmZip = require('adm-zip');
    const dest = path.join(tmpRoot, 'gelecek.pmlpack');
    const zip = new AdmZip();
    zip.addFile(
      'parrotmodl.pack.json',
      Buffer.from(JSON.stringify({ format: 'pmlpack', formatVersion: 99, name: 'Yeni', minecraft: { version: '1.20.1' } }))
    );
    zip.writeZip(dest);
    await assert.rejects(() => profiles.importPack(dest, {}), /güncelleyin/i);
  });

  // ------------------------------------------------- dosya gezgini / dünyalar
  await test('Profil dosyaları listelenir ve klasörde gezilir', () => {
    const p = profiles.require(profile.id);
    const dir = path.join(tmpRoot, 'instances', p.id);
    fs.mkdirSync(path.join(dir, 'config', 'alt'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'a.cfg'), 'x=1');
    fs.writeFileSync(path.join(dir, 'config', 'alt', 'b.cfg'), 'y=2');

    const kok = profiles.listFiles(p.id, '');
    assert.ok(kok.some((e) => e.name === 'config' && e.dir), 'config klasörü görünmüyor');
    assert.ok(kok.some((e) => e.name === 'mods' && e.dir), 'mods klasörü görünmüyor');

    const cfg = profiles.listFiles(p.id, 'config');
    assert.ok(cfg.some((e) => e.name === 'a.cfg' && !e.dir), 'dosya görünmüyor');
    assert.ok(cfg.some((e) => e.name === 'alt' && e.dir), 'alt klasör görünmüyor');
    assert.strictEqual(cfg.find((e) => e.name === 'a.cfg').rel, 'config/a.cfg');

    // profil dışına çıkma denemesi
    assert.throws(() => profiles.listFiles(p.id, '../..'), /güvenli olmayan/i);
    assert.throws(() => profiles.deleteFile(p.id, '../../kotu.txt'), /güvenli olmayan/i);

    profiles.deleteFile(p.id, 'config/a.cfg');
    assert.ok(!fs.existsSync(path.join(dir, 'config', 'a.cfg')), 'dosya silinmedi');
  });

  await test('Dünyalar level.dat’tan okunur', () => {
    const zlib = require('zlib');
    const p = profiles.require(profile.id);
    const dir = path.join(tmpRoot, 'instances', p.id, 'saves', 'Test Dunyasi');
    fs.mkdirSync(dir, { recursive: true });

    // küçük bir NBT parçası: LevelName (string), GameType (int), hardcore (byte)
    const tag = (type, name, value) => {
      const n = Buffer.from(name, 'utf8');
      const head = Buffer.alloc(3);
      head.writeUInt8(type, 0);
      head.writeUInt16BE(n.length, 1);
      return Buffer.concat([head, n, value]);
    };
    const str = (s) => {
      const b = Buffer.from(s, 'utf8');
      const len = Buffer.alloc(2);
      len.writeUInt16BE(b.length, 0);
      return Buffer.concat([len, b]);
    };
    const i32 = (v) => {
      const b = Buffer.alloc(4);
      b.writeInt32BE(v, 0);
      return b;
    };
    const nbt = Buffer.concat([
      tag(8, 'LevelName', str('Benim Dünyam')),
      tag(3, 'GameType', i32(1)),
      tag(1, 'hardcore', Buffer.from([1])),
    ]);
    fs.writeFileSync(path.join(dir, 'level.dat'), zlib.gzipSync(nbt));

    const worlds = profiles.listWorlds(p.id);
    assert.strictEqual(worlds.length, 1, 'dünya bulunamadı');
    assert.strictEqual(worlds[0].name, 'Benim Dünyam', 'dünya adı okunamadı');
    assert.strictEqual(worlds[0].gameMode, 'creative', 'oyun kipi okunamadı');
    assert.strictEqual(worlds[0].hardcore, true, 'hardcore okunamadı');
    assert.strictEqual(worlds[0].folder, 'Test Dunyasi');

    // bozuk level.dat çökertmemeli
    const dir2 = path.join(tmpRoot, 'instances', p.id, 'saves', 'Bozuk');
    fs.mkdirSync(dir2, { recursive: true });
    fs.writeFileSync(path.join(dir2, 'level.dat'), Buffer.from([1, 2, 3]));
    const worlds2 = profiles.listWorlds(p.id);
    assert.strictEqual(worlds2.length, 2);
    assert.ok(worlds2.some((w) => w.name === 'Bozuk'), 'bozuk dünya klasör adıyla listelenmeli');

    profiles.deleteWorld(p.id, 'Bozuk');
    assert.ok(!fs.existsSync(dir2), 'dünya silinmedi');

    /**
     * Yol kaçışı denemesi: deleteWorld adı basename'e indirdiği için
     * "../../../disarida" yalnızca "disarida" olur ve saves/ dışına çıkamaz.
     * Hata fırlatması gerekmiyor; önemli olan dışarıdaki dosyaya dokunmaması.
     */
    const disarida = path.join(tmpRoot, 'disarida.txt');
    fs.writeFileSync(disarida, 'dokunma');
    profiles.deleteWorld(p.id, '../../../disarida.txt');
    assert.ok(fs.existsSync(disarida), 'profil dışındaki dosya silindi!');
    assert.strictEqual(profiles.listWorlds(p.id).length, 1, 'gerçek dünya etkilenmemeli');
  });

  await test('Dünyaya doğrudan girme argümanı üretilir', async () => {
    const loaders = require(path.join(src, 'game', 'loaders'));
    const version = await mojang.resolveVersionJson('fake-fabric', (id) => loaders.readLocalVersion(id));
    const p = profiles.require(profile.id);
    const prepared = {
      java: { path: '/usr/bin/java', major: 17 },
      version,
      versionId: 'fake-fabric',
      clientJar: path.join(tmpRoot, 'versions', '1.20.1', '1.20.1.jar'),
      classpath: [],
      nativesDir: path.join(tmpRoot, 'natives'),
      assetIndexId: '5',
      legacyAssets: false,
    };
    const account = { name: 'T', uuid: '1111', accessToken: 'X', type: 'offline' };
    const settings = { memoryMb: 2048, jvmArgs: '' };

    const withWorld = installer.buildCommand(prepared, p, account, settings, { world: 'Benim Dünyam' });
    const s = (withWorld.rawArgs || withWorld.args).join(' ');
    assert.ok(s.includes('--quickPlaySingleplayer Benim Dünyam'), 'dünya argümanı yok: ' + s);

    // dünya seçiliyken sunucu argümanı gönderilmemeli
    const p2 = { ...p, quickPlayServer: 'mc.ornek.net' };
    const both = installer.buildCommand(prepared, p2, account, settings, { world: 'A' });
    const s2 = (both.rawArgs || both.args).join(' ');
    assert.ok(s2.includes('--quickPlaySingleplayer A'));
    assert.ok(!s2.includes('--quickPlayMultiplayer'), 'iki quickPlay argümanı birden verilmiş');

    // dünya yoksa sunucu argümanı yerinde kalmalı
    const onlyServer = installer.buildCommand(prepared, p2, account, settings, {});
    assert.ok((onlyServer.rawArgs || onlyServer.args).join(' ').includes('--quickPlayMultiplayer mc.ornek.net'));
  });

  // ------------------------------------------------- Java sürüm yuvarlama
  await test('Yeni Minecraft sürümlerinin Java gereksinimi karşılanır', () => {
    const javaMgr = require(path.join(src, 'game', 'java'));
    // Minecraft 26.3 Java 25 istiyor; daha düşüğü indirilirse oyun açılmaz
    assert.strictEqual(javaMgr.installableMajor(25), 25, 'Java 25 yerine daha düşüğü seçildi');
    assert.strictEqual(javaMgr.installableMajor(16), 17, '1.17 için 17 seçilmeli');
    assert.strictEqual(javaMgr.installableMajor(8), 8);
    assert.strictEqual(javaMgr.installableMajor(21), 21);
    // listede olmayan gelecekteki sürüm: gerekenin altına DÜŞMEMELİ
    assert.strictEqual(javaMgr.installableMajor(30), 30, 'bilinmeyen sürümde daha düşüğe düşüldü');
    assert.strictEqual(javaMgr.installableMajor(26, [8, 11, 17, 21]), 26);
    // listede varsa aynen kullan
    assert.strictEqual(javaMgr.installableMajor(11, [8, 11, 17, 21, 25]), 11);
  });

  // ------------------------------------------------- NeoForge sürüm eşlemesi
  await test('NeoForge sürüm öneki her iki isimlendirmeyi de tanır', () => {
    const loaders = require(path.join(src, 'game', 'loaders'));
    // klasik 1.x şeması
    assert.strictEqual(loaders.neoPrefix('1.20.4'), '20.4.');
    assert.strictEqual(loaders.neoPrefix('1.21'), '21.0.');
    assert.strictEqual(loaders.neoPrefix('1.21.1'), '21.1.');
    // yeni yıl tabanlı şema (Minecraft 26.x)
    assert.strictEqual(loaders.neoPrefix('26.1'), '26.1.', 'yeni şema tanınmıyor');
    assert.strictEqual(loaders.neoPrefix('26.3'), '26.3.');
    // tanınmayan biçimde null dönmeli ki liste boş kalsın (hepsi gösterilmesin)
    assert.strictEqual(loaders.neoPrefix('abc'), null);
    assert.strictEqual(loaders.neoPrefix(''), null);

    // ters çevirme
    assert.strictEqual(loaders.neoToMcVersion('20.4.190'), '1.20.4');
    assert.strictEqual(loaders.neoToMcVersion('21.0.5'), '1.21');
    assert.strictEqual(loaders.neoToMcVersion('21.1.251'), '1.21.1');
    assert.strictEqual(loaders.neoToMcVersion('26.3.12'), '26.3');
  });

  // ------------------------------------------------- CurseForge parmak izi
  await test('CurseForge parmak izi bilinen değeri üretir', () => {
    const cf = require(path.join(src, 'api', 'curseforge'));
    // Boşluk baytları (9,10,13,32) hash'ten önce atılmalı: aynı içerik,
    // farklı boşluklar => aynı parmak izi.
    const a = cf.murmurFingerprint(Buffer.from('hello world mod file'));
    const b = cf.murmurFingerprint(Buffer.from('hello\tworld\r\nmod   file'));
    assert.strictEqual(a, b, 'boşluklar atılmıyor');
    assert.ok(Number.isInteger(a) && a >= 0 && a <= 0xffffffff, '32-bit işaretsiz değil: ' + a);
    // farklı içerik farklı parmak izi
    assert.notStrictEqual(a, cf.murmurFingerprint(Buffer.from('baska icerik')));
    // boş girdi çökmemeli
    assert.ok(Number.isInteger(cf.murmurFingerprint(Buffer.alloc(0))));
  });

  // ------------------------------------------------- oyun launcher'dan bağımsız
  await test('Oyun ayrı süreç grubunda başlatılır (launcher kapanınca kapanmasın)', () => {
    const file = fs.readFileSync(path.join(src, 'game', 'launcher.js'), 'utf8');
    assert.ok(/detached:\s*true/.test(file), 'spawn detached:true değil — launcher kapanınca oyun da kapanır');
    assert.ok(/child\.unref\(\)/.test(file), 'child.unref() yok — Electron çıkışı oyunu bekler');
  });

  // ------------------------------------------- Türkçe karakterli yol / classpath
  await test('stripClasspath -cp ve değerini çıkarır, başka argümana dokunmaz', () => {
    const inst = require(path.join(src, 'game', 'installer'));
    const out = inst.stripClasspath(['-Xmx4G', '-cp', 'a;b;c', '-Dfoo=bar', '-classpath', 'x', '-Dson=1']);
    assert.deepStrictEqual(out, ['-Xmx4G', '-Dfoo=bar', '-Dson=1']);
    // -cp yoksa liste aynen kalmalı
    const same = ['-Xmx2G', '-Dx=1'];
    assert.deepStrictEqual(inst.stripClasspath(same), same);
  });

  await test('Classpath CLASSPATH ortam değişkeniyle veriliyor (argfile kodlama tuzağı)', () => {
    const file = fs.readFileSync(path.join(src, 'game', 'installer.js'), 'utf8');
    assert.ok(/env\.CLASSPATH = vars\.classpath/.test(file), 'classpath ortam değişkenine konmuyor');
    assert.ok(/cmdJvm = stripClasspath\(finalJvm\)/.test(file), '-cp komut satırından çıkarılmıyor');
    const lau = fs.readFileSync(path.join(src, 'game', 'launcher.js'), 'utf8');
    assert.ok(/process\.env,\s*cmd\.env/.test(lau), 'spawn cmd.env ile birleştirmiyor');
  });

  /**
   * Gerçek kanıt: Java'nın @argfile okuyucusu dosyayı sistemin ANSI kod
   * sayfasıyla çözer, UTF-8 ile değil. Kullanıcı adında Türkçe karakter olan
   * bir bilgisayarda UTF-8 argfile classpath'i tamamen bozuyordu. Bu test
   * gerçekten java çalıştırıp CLASSPATH yolunun çalıştığını doğrular.
   */
  await test('Türkçe karakterli klasörden CLASSPATH ile sınıf yüklenir (gerçek java)', function () {
    const { execFileSync, spawnSync } = require('child_process');
    const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
    if (javac.error) return; // JDK yoksa testi atla
    const dir = path.join(tmpRoot, 'Ömer Çınar');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'Hello.java'),
      'public class Hello { public static void main(String[] a){ System.out.println("OK"); } }'
    );
    execFileSync('javac', ['Hello.java'], { cwd: dir });

    // 1) Eski yöntem: UTF-8 argfile => bozulmalı (hatanın kendisi)
    const argFile = path.join(tmpRoot, 'args.txt');
    fs.writeFileSync(argFile, '-cp "' + dir.replace(/\\/g, '\\\\') + '"\nHello\n', 'utf8');
    const bad = spawnSync('java', ['@' + argFile], { encoding: 'utf8' });
    if (process.platform === 'win32') {
      assert.ok(
        /Could not find or load main class/.test(bad.stderr || ''),
        'UTF-8 argfile beklenmedik şekilde çalıştı — test artık hatayı yakalamıyor'
      );
    }

    // 2) Yeni yöntem: CLASSPATH ortam değişkeni => çalışmalı
    const good = spawnSync('java', ['Hello'], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { CLASSPATH: dir }),
    });
    assert.strictEqual((good.stdout || '').trim(), 'OK', 'CLASSPATH ile de yüklenemedi: ' + good.stderr);
  });

  // ------------------------------------------------- dosya işlemleri / günlükler
  await test('Dosya ve klasör oluşturulur, çoklu silme çalışır', () => {
    const p = profiles.create({ name: 'DosyaTest', mcVersion: '1.20.1', loader: 'vanilla' });
    const dir = P.instance(p.id);
    profiles.createEntry(p.id, '', 'notlar.txt', 'file');
    profiles.createEntry(p.id, '', 'altklasor', 'folder');
    assert.ok(fs.existsSync(path.join(dir, 'notlar.txt')), 'dosya oluşmadı');
    assert.ok(fs.statSync(path.join(dir, 'altklasor')).isDirectory(), 'klasör oluşmadı');

    // aynı ad ikinci kez reddedilmeli
    assert.throws(() => profiles.createEntry(p.id, '', 'notlar.txt', 'file'), /EXISTS/);
    // alt yol / kaçış denemesi reddedilmeli
    assert.throws(() => profiles.createEntry(p.id, '', '../disari.txt', 'file'));
    assert.throws(() => profiles.createEntry(p.id, '', 'a/b.txt', 'file'));

    const n = profiles.deleteFiles(p.id, ['notlar.txt', 'altklasor']);
    assert.strictEqual(n, 2, 'silinen sayısı yanlış');
    assert.ok(!fs.existsSync(path.join(dir, 'notlar.txt')));
    assert.ok(!fs.existsSync(path.join(dir, 'altklasor')));
  });

  await test('Çoklu silme profil klasörünün dışına çıkamaz', () => {
    const p = profiles.create({ name: 'SilmeTest', mcVersion: '1.20.1', loader: 'vanilla' });
    const outside = path.join(tmpRoot, 'dokunulmaz.txt');
    fs.writeFileSync(outside, 'kalmali');
    profiles.deleteFiles(p.id, ['../../dokunulmaz.txt', '../dokunulmaz.txt']);
    assert.ok(fs.existsSync(outside), 'profil dışındaki dosya silindi!');
  });

  await test('Günlük dosyaları listelenir ve yalnız kendi profilininki okunur', () => {
    const a = profiles.create({ name: 'LogA', mcVersion: '1.20.1', loader: 'vanilla' });
    const b = profiles.create({ name: 'LogB', mcVersion: '1.20.1', loader: 'vanilla' });
    const logs = P.logs();
    fs.writeFileSync(path.join(logs, `${a.id}-1000.log`), 'eski satir\n');
    fs.writeFileSync(path.join(logs, `${a.id}-2000.log`), 'yeni satir\nikinci\n');
    fs.writeFileSync(path.join(logs, `${b.id}-1500.log`), 'baska profil\n');

    const list = profiles.listLogs(a.id);
    assert.strictEqual(list.length, 2, 'başka profilin günlüğü karışmış: ' + JSON.stringify(list));
    assert.ok(list[0].file.endsWith('-2000.log'), 'en yeni başta değil');

    const read = profiles.readLog(a.id, list[0].file);
    assert.deepStrictEqual(read.lines, ['yeni satir', 'ikinci']);
    // başka profilin dosyası okunamamalı
    assert.throws(() => profiles.readLog(a.id, `${b.id}-1500.log`));
    assert.throws(() => profiles.readLog(a.id, '../../gizli.txt'));
  });

  // ------------------------------------------------- aynı anda birden fazla oyun
  await test('Aynı profilden ikinci bir kopya açılabilir', () => {
    const file = fs.readFileSync(path.join(src, 'game', 'launcher.js'), 'utf8');
    assert.ok(
      !/if \(running\.has\(profile\.id\)\) throw/.test(file),
      'profil başına tek oyun kısıtı hâlâ duruyor'
    );
    assert.ok(/instancesOf\(profile\.id\)\.length/.test(file), 'kopya sayımı yok');
    const lau = require(path.join(src, 'game', 'launcher'));
    assert.strictEqual(typeof lau.instancesOf, 'function');
    assert.strictEqual(lau.isRunning('yok-boyle-bir-profil'), false);
    assert.deepStrictEqual(lau.listRunning(), []);
    // çalışmayan bir profili durdurmak çökmemeli
    assert.strictEqual(lau.stop('yok-boyle-bir-profil'), false);
  });

  await test('Günlük satırları toplu gönderilir (açılışta donma)', () => {
    const file = fs.readFileSync(path.join(src, 'game', 'launcher.js'), 'utf8');
    assert.ok(/queueLine\(/.test(file), 'satırlar kuyruğa alınmıyor');
    assert.ok(/lines,/.test(file), 'toplu gönderimde lines alanı yok');
    assert.ok(/flush\(\); \/\/ biriken son satırlar/.test(file), 'çıkışta kalan satırlar boşaltılmıyor');
  });

  // ------------------------------------------------------------- senkronize
  await test('Ayarlar bir profilden diğerine kopyalanır', () => {
    const a = profiles.create({ name: 'Kaynak', mcVersion: '1.20.1', loader: 'vanilla' });
    const b = profiles.create({ name: 'Hedef', mcVersion: '1.20.1', loader: 'vanilla' });
    const da = P.instance(a.id);
    const db = P.instance(b.id);
    fs.mkdirSync(path.join(da, 'resourcepacks'), { recursive: true });
    fs.mkdirSync(db, { recursive: true });

    fs.writeFileSync(path.join(da, 'options.txt'), 'fov:90\nresourcePacks:["paket_a"]\nrenderDistance:16\n');
    fs.writeFileSync(path.join(db, 'options.txt'), 'fov:70\nresourcePacks:["paket_b"]\nrenderDistance:8\n');
    fs.writeFileSync(path.join(da, 'servers.dat'), 'SUNUCULAR');
    fs.writeFileSync(path.join(da, 'resourcepacks', 'paket_a.zip'), 'PK');

    // 1) yalnız oyun ayarları: kaynak paketi satırı hedefinki kalmalı
    let done = profiles.syncFrom(a.id, b.id, { gameOptions: true });
    assert.deepStrictEqual(done, ['gameOptions']);
    let txt = fs.readFileSync(path.join(db, 'options.txt'), 'utf8');
    assert.ok(txt.includes('fov:90'), 'oyun ayarı taşınmadı');
    assert.ok(txt.includes('paket_b'), 'kaynak paketi satırı korunmadı: ' + txt);
    assert.ok(!fs.existsSync(path.join(db, 'servers.dat')), 'seçilmeyen dosya kopyalanmış');

    // 2) kaynak paketleri de seçilince hem dosya hem satır gelmeli
    done = profiles.syncFrom(a.id, b.id, { gameOptions: true, resourcePacks: true, servers: true });
    assert.ok(done.includes('resourcePacks') && done.includes('servers'), 'eksik: ' + done.join(','));
    txt = fs.readFileSync(path.join(db, 'options.txt'), 'utf8');
    assert.ok(txt.includes('paket_a'), 'kaynak paketi satırı taşınmadı: ' + txt);
    assert.ok(fs.existsSync(path.join(db, 'resourcepacks', 'paket_a.zip')), 'paket dosyası kopyalanmadı');
    assert.strictEqual(fs.readFileSync(path.join(db, 'servers.dat'), 'utf8'), 'SUNUCULAR');

    // aynı profile senkronize edilemez
    assert.throws(() => profiles.syncFrom(a.id, a.id, { gameOptions: true }));
  });

  // -------------------------------------------------------- başlatma iptali
  await test('Hazırlık iptal edilebiliyor (durdur oyunu açmasın)', () => {
    const inst = fs.readFileSync(path.join(src, 'game', 'installer.js'), 'utf8');
    assert.ok(/opts\.isCancelled/.test(inst), 'prepare iptal bayrağını almıyor');
    assert.ok(/ck\(\); \/\/ iptal/.test(inst), 'indirme döngüsünde iptal kontrolü yok');
    const lo = fs.readFileSync(path.join(src, 'game', 'loaders.js'), 'utf8');
    assert.ok(/isCancelled/.test(lo) && /child\.kill\(\)/.test(lo), 'loader kurulumu iptal edilemiyor');
    const lau = fs.readFileSync(path.join(src, 'game', 'launcher.js'), 'utf8');
    assert.ok(/isCancelled: \(\) => ctl\.cancelled/.test(lau), 'launcher iptali prepare’e geçirmiyor');
  });

  // ------------------------------------------- kaynaklar arası tekrar indirme
  await test('Aynı mod ikinci kaynaktan tekrar indirilmez', () => {
    const { skipIfInstalled, modKeyFromFile } = require(path.join(src, 'profiles'));

    // Modrinth'ten kurulmuş bir kütüphane
    const profile = {
      content: [
        {
          type: 'mod',
          source: 'modrinth',
          projectId: 'lhGA9TYQ',
          name: 'Architectury API',
          fileName: 'architectury-13.0.11-neoforge.jar',
          sha1: 'aaaa',
        },
      ],
    };

    // aynı mod, bu kez CurseForge bağımlılığı olarak geliyor
    const cfDep = {
      type: 'mod',
      version: { projectId: '419699', file: { name: 'architectury-13.0.11-neoforge.jar', sha1: 'bbbb' } },
      project: { id: '419699', title: 'Architectury API' },
    };
    assert.ok(skipIfInstalled(profile, cfDep), 'dosya adı aynıyken tekrar indiriliyor');

    // dosya adı farklı ama proje adı aynı
    const byName = {
      type: 'mod',
      version: { projectId: '419699', file: { name: 'architectury-fabric-13.0.11.jar', sha1: 'cccc' } },
      project: { id: '419699', title: 'Architectury API' },
    };
    assert.ok(skipIfInstalled(profile, byName), 'proje adı aynıyken tekrar indiriliyor');

    // hash aynı
    const bySha = {
      type: 'mod',
      version: { projectId: 'zzz', file: { name: 'bambaska.jar', sha1: 'aaaa' } },
      project: { id: 'zzz', title: 'Bambaska' },
    };
    assert.ok(skipIfInstalled(profile, bySha), 'sha1 aynıyken tekrar indiriliyor');

    // gerçekten farklı bir mod atlanmamalı
    const other = {
      type: 'mod',
      version: { projectId: '999', file: { name: 'sodium-0.5.8.jar', sha1: 'dddd' } },
      project: { id: '999', title: 'Sodium' },
    };
    assert.strictEqual(skipIfInstalled(profile, other), null, 'farklı mod yanlışlıkla atlandı');

    // tür farklıysa karışmasın
    const rp = { type: 'resourcepack', version: { projectId: 'x', file: { name: 'architectury.zip' } }, project: { title: 'Architectury API' } };
    assert.strictEqual(skipIfInstalled(profile, rp), null, 'farklı tür yanlışlıkla atlandı');

    assert.strictEqual(modKeyFromFile('architectury-13.0.11-neoforge.jar'), 'architectury');
    assert.strictEqual(modKeyFromFile('sodium-fabric-0.5.8.jar'), 'sodium');
  });

  // ---------------------------------------------------------- Forge sürümü
  await test('Kısa Forge sürümü tam sürüme çevrilir', async () => {
    const lo = require(path.join(src, 'game', 'loaders'));
    // CurseForge paketleri "43.5.0" saklıyor; maven "1.19.2-43.5.0" istiyor.
    assert.strictEqual(await lo.resolveForgeVersion('1.19.2', '43.5.0'), '1.19.2-43.5.0');
    // zaten tamsa dokunma
    assert.strictEqual(await lo.resolveForgeVersion('1.19.2', '1.19.2-43.5.0'), '1.19.2-43.5.0');
    // boş sürüm de kırık sayılır: o Minecraft sürümünün geçerli bir yapısına çekilir
    const empty = await lo.resolveForgeVersion('1.19.2', '');
    assert.ok(/^1\.19\.2-/.test(empty), 'boş sürüm onarılmadı: ' + empty);
  });

  await test('CurseForge profili Forge sürümünü tam saklar', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'cfinst-'));
    fs.writeFileSync(
      path.join(dir, 'minecraftinstance.json'),
      JSON.stringify({
        name: 'Test Paketi',
        gameVersion: '1.19.2',
        baseModLoader: { name: 'forge-43.5.0', forgeVersion: '43.5.0', minecraftVersion: '1.19.2' },
        installedAddons: [],
      })
    );
    const { readCursePack } = require(path.join(src, 'profiles'));
    const info = readCursePack(dir);
    assert.ok(info, 'profil okunamadı');
    assert.strictEqual(info.loader, 'forge');
    assert.strictEqual(info.loaderVersion, '1.19.2-43.5.0', 'kısa sürüm saklanmış: ' + info.loaderVersion);
  });

  // ------------------------------------------------------- Discord durumu
  await test('Discord kapalıyken hiçbir şey göndermez', () => {
    const d = require(path.join(src, 'discord'));
    // kapalıyken bağlanmayı denememeli ve çökmemeli
    d.setEnabled(false);
    d.setActivity({ playing: true, profileName: 'X', mcVersion: '1.21.1', loader: 'fabric' });
    assert.strictEqual(d.isConnected(), false);
    assert.ok(typeof d.DEFAULT_CLIENT_ID === 'string' && d.DEFAULT_CLIENT_ID.length > 10);
  });

  await test('Forge kurulumu iptal bayrağını alır (kapsam hatası regresyonu)', () => {
    /* installForgeLike içinde isCancelled tanımsızdı; ilk runJava çağrısı
     * argüman değerlendirilirken patlıyor, Forge hiç kurulamıyordu. */
    const file = fs.readFileSync(path.join(src, 'game', 'loaders.js'), 'utf8');
    const m = /async function installForgeLike\(\{([^}]*)\}/.exec(file);
    assert.ok(m, 'installForgeLike bulunamadı');
    assert.ok(/isCancelled/.test(m[1]), 'installForgeLike isCancelled almıyor: ' + m[1]);
    assert.ok(
      /installForgeLike\(\{[^}]*isCancelled[^}]*\}/.test(file),
      'installLoader isCancelled’ı iletmiyor'
    );
  });

  // ------------------------------------------------------------ discord metni
  await test('Discord durumu sayfaya ve loader adına göre yazılır', () => {
    const d = require(path.join(src, 'discord'));
    assert.strictEqual(d.activityFor({ playing: false, route: 'discover' }).details, 'Discovering');
    assert.strictEqual(d.activityFor({ playing: false, route: 'skins' }).details, 'Selecting Skin');
    assert.strictEqual(d.activityFor({ playing: false, route: 'screenshots' }).details, 'Looking To Screenshots');
    // boştayken "ParrotModL kullanıyor" yazmamalı
    assert.ok(!/kullan/i.test(JSON.stringify(d.activityFor({ playing: false }))));
    // loader adı büyük harfle
    const a = d.activityFor({ playing: true, profileName: 'P', mcVersion: '1.21.11', loader: 'fabric' });
    assert.strictEqual(a.state, 'Fabric 1.21.11');
    assert.strictEqual(
      d.activityFor({ playing: true, profileName: 'P', mcVersion: '1.21.1', loader: 'neoforge' }).state,
      'NeoForge 1.21.1'
    );
    assert.strictEqual(a.details, 'P');
  });

  // ------------------------------------------------------------- skin modeli
  await test('İnce model yalnız kolları daraltır', () => {
    const file = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'views', 'skins.js'), 'utf8');
    assert.ok(/const w = slim && spec\.slimmable \? 3 : spec\.w;/.test(file), 'bacaklar hâlâ inceliyor olabilir');
    // yalnız dört kol kutusu işaretli olmalı
    const marks = (file.match(/slimmable: true/g) || []).length;
    assert.strictEqual(marks, 4, 'slimmable işaretli kutu sayısı: ' + marks);
    // ölçümle belirlenen ince varsayılanlar
    for (const id of ['alex', 'efe', 'makena', 'noor', 'zuri']) {
      const re = new RegExp("id: '" + id + "'[^}]*variant: 'slim'");
      assert.ok(re.test(file), id + ' ince işaretli değil');
    }
    for (const id of ['steve', 'ari', 'kai']) {
      const re = new RegExp("id: '" + id + "'[^}]*variant: 'classic'");
      assert.ok(re.test(file), id + ' klasik olmalı');
    }
  });

  await test('Yeni Forge ana sınıfı da bootstrap sayılır', () => {
    const installer = require(path.join(src, 'game', 'installer'));
    const clientJar = path.join(tmpRoot, 'mc.jar');
    const libFile = path.join(tmpRoot, 'lib.jar');
    fs.writeFileSync(clientJar, 'x');
    fs.writeFileSync(libFile, 'y');
    const p = profiles.create({ name: 'BootTest', mcVersion: '26.3', loader: 'forge' });

    const build = (mainClass) =>
      installer.buildCommand(
        {
          java: { path: 'java', major: 21 },
          version: { mainClass, arguments: { jvm: [], game: [] } },
          versionId: 'v',
          clientJar,
          classpath: [libFile],
          nativesDir: path.join(tmpRoot, 'natives'),
          assetIndexId: '5',
          legacyAssets: false,
        },
        p,
        { name: 'X', uuid: 'a', accessToken: '0', type: 'offline' },
        { memoryMb: 2048, jvmArgs: '' }
      );

    const cpOf = (cmd) => (cmd.env && cmd.env.CLASSPATH) || cmd.rawArgs[cmd.rawArgs.indexOf('-cp') + 1];

    // Forge 1.20.2+ : net.minecraftforge.bootstrap.ForgeBootstrap
    const neu = cpOf(build('net.minecraftforge.bootstrap.ForgeBootstrap'));
    assert.ok(!neu.includes(clientJar), 'yeni Forge ana sınıfında client jar classpath’te kalmış');
    // Forge 1.17–1.20.1 / NeoForge
    const eski = cpOf(build('cpw.mods.bootstraplauncher.BootstrapLauncher'));
    assert.ok(!eski.includes(clientJar), 'eski bootstrap ana sınıfında client jar classpath’te kalmış');
    // vanilla: client jar classpath'te OLMALI
    const vanilla = cpOf(build('net.minecraft.client.main.Main'));
    assert.ok(vanilla.includes(clientJar), 'vanilla sürümde client jar eksik');
  });

  await test('Yanlış loader’a ait sürüm o Minecraft sürümüne çekilir', async () => {
    const lo = require(path.join(src, 'game', 'loaders'));
    /* Profil oluştururken loader değiştirilince Fabric'in sürümü (0.19.5)
     * Forge profiline yazılabiliyordu; 404 yerine geçerli sürüme çekiyoruz. */
    const fixed = await lo.resolveForgeVersion('1.20.1', '0.19.5');
    assert.ok(/^1\.20\.1-/.test(fixed), 'düzeltilmedi: ' + fixed);
    assert.notStrictEqual(fixed, '1.20.1-0.19.5');
  });

  await test('İçerik listesi klasörün aynası (silinen düşer, elle atılan görünür)', () => {
    const p = profiles.create({ name: 'Ayna', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.15.0' });
    const dir = P.instance(p.id);
    const raw = store.profiles.find((x) => x.id === p.id);
    fs.mkdirSync(path.join(dir, 'mods'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'resourcepacks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'mods', 'kayitli.jar'), 'x');
    raw.content = [
      { uid: 'a1', type: 'mod', name: 'Kayitli', file: 'mods/kayitli.jar', disabled: false },
      { uid: 'a2', type: 'mod', name: 'Silinmis', file: 'mods/silinmis.jar', disabled: false },
      { uid: 'a3', type: 'mod', name: 'Hatali', file: 'mods/hatali.jar', failed: true, disabled: true },
    ];
    fs.writeFileSync(path.join(dir, 'resourcepacks', 'Elle Atilan.zip'), 'x');
    fs.writeFileSync(path.join(dir, 'mods', 'kapali.jar.disabled'), 'x');
    fs.writeFileSync(path.join(dir, 'mods', 'notlar.txt'), 'x');
    let list = profiles.listContent(p.id);
    const names = list.map((c) => c.name).sort();
    assert.deepStrictEqual(names, ['Elle Atilan', 'Hatali', 'Kayitli', 'kapali']);
    const rp = list.find((c) => c.name === 'Elle Atilan');
    assert.strictEqual(rp.type, 'resourcepack');
    assert.strictEqual(rp.file, 'resourcepacks/Elle Atilan.zip');
    assert.strictEqual(list.find((c) => c.name === 'kapali').disabled, true);
    // elle .disabled eklenince durum değişir; ikinci tarama kopya üretmez
    fs.renameSync(path.join(dir, 'mods', 'kayitli.jar'), path.join(dir, 'mods', 'kayitli.jar.disabled'));
    list = profiles.listContent(p.id);
    assert.strictEqual(list.find((c) => c.uid === 'a1').disabled, true);
    assert.strictEqual(list.length, 4);
  });

  await test('Güncelleyici sürümleri doğru karşılaştırır ve Setup dosyasını seçer', () => {
    const up = require(path.join(src, 'updater'));
    assert.strictEqual(up.compareVersions('v1.6.1', '1.6.0'), 1);
    assert.strictEqual(up.compareVersions('1.10.0', '1.9.9'), 1);
    assert.strictEqual(up.compareVersions('v1.6.0', '1.6.0'), 0);
    assert.strictEqual(up.compareVersions('1.5.2', '1.6.0'), -1);
    const a = up.pickInstaller([
      { name: 'ParrotModL-v1.6.1-kaynak.zip' },
      { name: 'ParrotModL-Setup-1.6.1.exe.blockmap' },
      { name: 'ParrotModL-Setup-1.6.1.exe' },
    ]);
    assert.strictEqual(a.name, 'ParrotModL-Setup-1.6.1.exe');
    assert.strictEqual(up.pickInstaller([{ name: 'kaynak.zip' }]), null);
  });

  await test('Elle seçilen Java yalnız tam uyan sürümde kullanılır', () => {
    const javaMgr = require(path.join(src, 'game', 'java'));
    assert.strictEqual(javaMgr.manualFits(21, 21), true);
    assert.strictEqual(javaMgr.manualFits(25, 17), false, '1.20.1 Forge’a Java 25 verilmemeli');
    assert.strictEqual(javaMgr.manualFits(21, 8), false);
    assert.strictEqual(javaMgr.manualFits(8, 21), false);
    assert.strictEqual(javaMgr.manualFits(17, 16), true, '1.17 için Java 17');
    assert.strictEqual(javaMgr.chooseJava([{ major: 21, path: 'x' }], 17, { allowHigher: false }), null);
  });

  await test('Profil sayfasına bırakılan dosyalar doğru klasöre gider', () => {
    const AdmZip = require('adm-zip');
    const p = profiles.create({ name: 'Birak', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.15.0' });
    const dir = P.instance(p.id);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pml-drop-'));
    const mk = (name, entries) => {
      const z = new AdmZip();
      for (const [n, c] of entries) z.addFile(n, Buffer.from(c));
      z.writeZip(path.join(tmp, name));
      return path.join(tmp, name);
    };
    fs.writeFileSync(path.join(tmp, 'mcmod.jar'), 'jar');
    const rp = mk('doku.zip', [['pack.mcmeta', '{}'], ['assets/minecraft/x.png', 'x']]);
    const sh = mk('isik.zip', [['shaders/final.fsh', 'x']]);
    const dp = mk('veri.zip', [['pack.mcmeta', '{}'], ['data/ns/x.json', '{}']]);
    const world = mk('dunya.zip', [['Benim Dunyam/level.dat', 'x'], ['Benim Dunyam/region/r.0.0.mca', 'y']]);
    // adm-zip eklerken "../" temizliyor; gerçek bir kaçış denemesi için adı baytlarda değiştir
    const evil = mk('kotu.zip', [['level.dat', 'x'], ['zz/zz/kacak.txt', 'z']]);
    {
      const buf = fs.readFileSync(evil);
      const from = Buffer.from('zz/zz/kacak.txt');
      const to = Buffer.from('../../kacak.txt');
      for (let i = buf.indexOf(from); i >= 0; i = buf.indexOf(from, i + 1)) to.copy(buf, i);
      fs.writeFileSync(evil, buf);
    }
    const txt = path.join(tmp, 'not.txt');
    fs.writeFileSync(txt, 'x');

    let r = profiles.dropFiles(p.id, { mode: 'content' }, [path.join(tmp, 'mcmod.jar'), rp, sh, dp, txt]);
    assert.strictEqual(r.added, 4);
    assert.deepStrictEqual(r.skipped, ['not.txt']);
    assert.ok(fs.existsSync(path.join(dir, 'mods', 'mcmod.jar')));
    assert.ok(fs.existsSync(path.join(dir, 'resourcepacks', 'doku.zip')));
    assert.ok(fs.existsSync(path.join(dir, 'shaderpacks', 'isik.zip')));
    assert.ok(fs.existsSync(path.join(dir, 'datapacks', 'veri.zip')));
    // süzgeç "shader" seçiliyken zip oraya gider
    r = profiles.dropFiles(p.id, { mode: 'content', prefer: 'shader' }, [rp]);
    assert.ok(fs.existsSync(path.join(dir, 'shaderpacks', 'doku.zip')));
    // dünya zip'i saves altına açılır, kaçış denemesi engellenir
    r = profiles.dropFiles(p.id, { mode: 'worlds' }, [world]);
    assert.ok(fs.existsSync(path.join(dir, 'saves', 'Benim Dunyam', 'region', 'r.0.0.mca')));
    r = profiles.dropFiles(p.id, { mode: 'worlds' }, [evil]);
    assert.strictEqual(r.added, 0);
    assert.ok(!fs.existsSync(path.join(dir, '..', 'kacak.txt')) && !fs.existsSync(path.join(dir, 'kacak.txt')));
    // dosya sekmesi: açık klasöre aynen
    r = profiles.dropFiles(p.id, { mode: 'files', rel: 'config' }, [txt]);
    assert.ok(fs.existsSync(path.join(dir, 'config', 'not.txt')));
    // listeye de yansır
    const names = profiles.listContent(p.id).map((c) => c.file).sort();
    assert.ok(names.includes('mods/mcmod.jar') && names.includes('shaderpacks/isik.zip'));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await test('Sunucu ayar dosyası yorumlar ve sıra korunarak güncellenir', () => {
    const { parseProps, writeProps, detectForgeLaunch } = require(path.join(src, 'servers'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pml-srv-'));
    const f = path.join(tmp, 'server.properties');
    fs.writeFileSync(f, '#yorum\nmotd=Eski\nserver-port=25565\nlevel-seed=\n');
    writeProps(f, { motd: 'Yeni\nsatır', 'max-players': 5 });
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(text.startsWith('#yorum\nmotd=Yeni satır\nserver-port=25565\nlevel-seed=\n'));
    const pr = parseProps(text);
    assert.strictEqual(pr['max-players'], '5');
    assert.strictEqual(pr['level-seed'], '');
    // Forge başlatma dosyası bulunur
    const ad = path.join(tmp, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.4.10');
    fs.mkdirSync(ad, { recursive: true });
    fs.writeFileSync(path.join(ad, process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt'), '-x');
    assert.ok(/forge\/1\.20\.1-47\.4\.10\/(win|unix)_args\.txt$/.test(detectForgeLaunch(tmp).argsFile));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await test('Sunucu mod/plugin listesi klasörü yansıtır, aç/kapat ve sil çalışır', () => {
    const { Servers } = require(path.join(src, 'servers'));
    const S = new Servers({ send: () => {} });
    S.list = [
      { id: 'pp', name: 'P', type: 'paper', mcVersion: '1.21.4', installed: true, content: { 'LuckPerms.jar': { projectId: 'x', title: 'LuckPerms', version: '5.5' } } },
      { id: 'vv', name: 'V', type: 'vanilla', mcVersion: '1.21.4', installed: true },
    ];
    S.save = () => {};
    const dir = path.join(S.dir('pp'), 'plugins');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'LuckPerms.jar'), 'x');
    fs.writeFileSync(path.join(dir, 'Elle.jar.disabled'), 'x');
    fs.writeFileSync(path.join(dir, 'config.yml'), 'x');
    let r = S.listContent('pp');
    assert.strictEqual(r.kind, 'plugin');
    assert.deepStrictEqual(r.items.map((i) => [i.name, i.disabled]), [['Elle', true], ['LuckPerms', false]]);
    r = S.toggleContent('pp', 'Elle.jar');
    assert.strictEqual(r.items.find((i) => i.file === 'Elle.jar').disabled, false);
    r = S.removeContent('pp', 'LuckPerms.jar');
    assert.deepStrictEqual(r.items.map((i) => i.file), ['Elle.jar']);
    assert.strictEqual(S.listContent('vv').supported, false);
    // yol kaçışı: yalnız dosya adı kullanılır
    S.removeContent('pp', '../../servers.json');
  });

  await test('Özel ve operatör NAT adresleri internete açık sayılmaz', () => {
    const upnp = require(path.join(src, 'upnp'));
    for (const ip of ['10.1.2.3', '192.168.1.5', '172.20.0.1', '100.72.10.4', '127.0.0.1']) assert.strictEqual(upnp.isPrivateIp(ip), true, ip);
    for (const ip of ['85.105.1.1', '100.128.0.1', '172.32.0.1']) assert.strictEqual(upnp.isPrivateIp(ip), false, ip);
  });

  await test('Linux ve Windows güncelleyicileri birbirinin sürümünü almaz', async () => {
    const win = require(path.join(src, 'updater'));
    const lin = require(path.join(src, 'updater-linux'));
    const netMod = require(path.join(src, 'net'));
    const W = { tag_name: 'v9.9.9', assets: [{ name: 'ParrotModL-Setup-9.9.9.exe', size: 1, browser_download_url: 'https://github.com/x.exe' }] };
    const L = (v, extra = {}) => ({ tag_name: 'linux-v' + v, body: 'not', assets: [{ name: `ParrotModL-Linux-${v}-x86_64.AppImage`, size: 1, browser_download_url: 'u' }], ...extra });
    // Linux: yalnız linux-v etiketi, taslak/ön sürüm değil, en büyük sürüm
    const got = lin.pickLinuxRelease([W, L('1.7.9'), L('1.10.0'), L('3.0.0', { draft: true }), L('4.0.0', { prerelease: true })], 'x64');
    assert.strictEqual(got.version, '1.10.0');
    assert.strictEqual(lin.pickLinuxRelease([W], 'x64'), null);
    assert.strictEqual(lin.pickLinuxRelease([{ tag_name: 'linux-v2.0.0', assets: W.assets }], 'x64'), null);
    // Linux sürümünde Windows'un kurabileceği bir dosya yok
    assert.strictEqual(win.pickInstaller(L('2.0.0').assets), null);
    const orig = netMod.getJson;
    try {
      const urls = [];
      netMod.getJson = async (u) => (urls.push(u), /latest$/.test(u) ? W : [W, L('1.7.9')]);
      const a = await new win.Updater({ currentVersion: '1.7.2' }).check();
      const b = await new lin.Updater({ currentVersion: '1.7.2' }).check();
      const c = await new lin.Updater({ currentVersion: '1.7.9' }).check();
      assert.deepStrictEqual([a.latest, b.latest, c.status], ['9.9.9', '1.7.9', 'latest']);
      assert.ok(/releases\/latest$/.test(urls[0]) && !/latest/.test(urls[1]));
      // "Latest" yanlışlıkla Linux olursa Windows ona geçmeye çalışmaz
      netMod.getJson = async () => L('9.0.0');
      assert.strictEqual((await new win.Updater({ currentVersion: '1.7.2' }).check()).status, 'latest');
    } finally {
      netMod.getJson = orig;
    }
  });

  await test('AppImage yolları oyuna miras kalmaz', () => {
    const { cleanAppImageEnv } = require(path.join(src, 'linux-env'));
    const D = '/tmp/.mount_Parrot';
    const e = cleanAppImageEnv({ APPDIR: D, APPIMAGE: '/home/a/P.AppImage', PATH: `${D}:${D}/usr/sbin:/usr/bin`, LD_LIBRARY_PATH: `${D}/usr/lib:`, XDG_DATA_DIRS: `${D}/usr/share:/usr/share` });
    assert.deepStrictEqual(e, { APPIMAGE: '/home/a/P.AppImage', PATH: '/usr/bin', XDG_DATA_DIRS: '/usr/share' });
    const w = { PATH: 'C:\\Windows' };
    assert.deepStrictEqual(cleanAppImageEnv({ ...w }), w);
  });

  // ---------------------------------------------------------- rapor
  const failed = results.filter((r) => !r.ok);
  console.log('\n===== ARKA UÇ TESTLERİ =====');
  for (const r of results) {
    console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.ok ? '' : '\n         ' + r.error));
  }
  console.log(`\n${results.length - failed.length}/${results.length} test geçti\n`);
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {}
  app.exit(failed.length ? 1 : 0);
});
