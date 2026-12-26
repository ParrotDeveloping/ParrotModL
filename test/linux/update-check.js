'use strict';
// AppImage'ın kendini değiştirmesi: ağ yerine yerel dosya kullanılır.
const { app } = require('electron');
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), assert = require('assert');
app.whenReady().then(async () => {
  let code = 0;
  try {
    const net = require('../../src/main/net');
    const { Updater, REPO } = require('../../src/main/updater-linux');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pml upd-'));
    const target = path.join(dir, 'ParrotModL.AppImage');
    fs.writeFileSync(target, 'ESKI', { mode: 0o755 });
    process.env.APPIMAGE = target;
    let relaunch = null;
    app.relaunch = (o) => (relaunch = o);
    const body = Buffer.from('YENI SURUM');
    net.streamTo = async (_u, dest, cb) => { fs.writeFileSync(dest, body); cb(body.length); };
    const asset = (digest) => ({ name: 'x', size: body.length, digest, url: `https://github.com/${REPO}/releases/download/linux-v9.0.0/x.AppImage` });
    const u = new Updater({ currentVersion: '1.0.0', isPackaged: true });
    // bozuk dosya: eskisi yerinde kalmalı
    u.set({ status: 'available', asset: asset('sha256:' + '0'.repeat(64)) });
    await assert.rejects(u.install());
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'ESKI');
    assert.strictEqual(relaunch, null);
    // doğru dosya
    u.set({ status: 'available', asset: asset('sha256:' + crypto.createHash('sha256').update(body).digest('hex')) });
    assert.strictEqual(await u.install(), true);
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'YENI SURUM');
    assert.ok(fs.statSync(target).mode & 0o100);
    assert.strictEqual(relaunch.execPath, target);
    assert.deepStrictEqual(fs.readdirSync(dir), ['ParrotModL.AppImage']);
    // Windows adresinden asla kurmaz
    u.set({ status: 'available', asset: { ...asset(''), url: `https://github.com/${REPO}/releases/download/v9.0.0/ParrotModL-Setup-9.0.0.exe` } });
    await assert.rejects(u.install());
    console.log('GUNCELLEME_TESTI ok');
  } catch (e) { code = 1; console.log('GUNCELLEME_TESTI HATA', e.stack); }
  app.exit(code);
});
