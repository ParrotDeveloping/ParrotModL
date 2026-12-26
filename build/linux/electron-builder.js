'use strict';
/**
 * Linux uygulamasının derleme ayarı. Windows'unki package.json'daki "build".
 *   npm run dist:linux        (Linux üzerinde çalıştırılmalı)
 *
 * Linux sürümü ayrı ilerleyebilir: sürüm numarası aşağıdaki VERSION.
 * Yayın etiketi "linux-v<VERSION>" ve "Latest" YAPILMADAN olmalı;
 * nedeni src/main/updater-linux.js'in başında yazıyor.
 */
const fs = require('fs');
const path = require('path');
const VERSION = '1.7.2';

module.exports = {
  appId: 'app.parrotmodl.launcher.linux',
  productName: 'ParrotModL',
  copyright: 'Copyright © 2026 ParrotModL',
  directories: { output: 'dist-linux', buildResources: 'build' },
  files: ['src/**/*', 'package.json', '!**/*.map'],
  asar: true,
  publish: null,
  // Statik AppImage çalıştırıcısı: eskisi libfuse2 istiyor, Arch ve yeni
  // Ubuntu'da o kurulu gelmediği için uygulama hiç açılmıyordu
  toolsets: { appimage: '1.0.3' },
  npmRebuild: false,
  extraMetadata: { version: VERSION, desktopName: 'parrotmodl.desktop' },
  linux: {
    target: [
      { target: 'AppImage', arch: ['x64'] },
      { target: 'tar.gz', arch: ['x64'] },
    ],
    executableName: 'parrotmodl',
    syncDesktopName: true,
    artifactName: 'ParrotModL-Linux-${version}-x86_64.${ext}',
    icon: 'build/icon.png',
    category: 'Game',
    synopsis: 'Minecraft launcher',
    description: 'ParrotModL Minecraft launcher',
    mimeTypes: ['application/x-modrinth-modpack+zip'],
  },
  /**
   * Bazı dağıtımlar (Ubuntu 23.10+) Electron'un korumalı alanının dayandığı
   * özelliği kısıtlıyor ve uygulama hiç açılmıyor. Açılışta küçük bir betik
   * bunu yokluyor; korumalı alan yalnız çalışamayacağı sistemde kapanıyor.
   */
  afterPack(ctx) {
    if (ctx.electronPlatformName !== 'linux') return;
    const exe = path.join(ctx.appOutDir, 'parrotmodl');
    fs.renameSync(exe, exe + '-bin');
    fs.copyFileSync(path.join(__dirname, 'parrotmodl.sh'), exe);
    fs.chmodSync(exe, 0o755);
  },
};
