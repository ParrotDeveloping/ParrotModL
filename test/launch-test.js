'use strict';
/**
 * GERÇEK oyun başlatma testi. backend-test.js'in aksine bu ağ kullanır ve
 * Minecraft'ı gerçekten açar; her senaryo için oyun penceresi açılıp kapanır.
 *
 * Çalıştırma:
 *   npx electron test/launch-test.js
 *   npx electron test/launch-test.js fabric          # tek senaryo
 *   PARROTMODL_TEST_ROOT=D:/mc-test npx electron test/launch-test.js
 *
 * İlk çalıştırmada sürüm başına ~700 MB indirir; kendi geçici klasörünü kullanır,
 * senin asıl ParrotModL verilerine dokunmaz.
 */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'main');
const ROOT = process.env.PARROTMODL_TEST_ROOT || path.join(os.tmpdir(), 'parrotmodl-launch-test');
const SURE_SINIRI = Number(process.env.PARROTMODL_TEST_TIMEOUT || 15) * 60 * 1000;
/** Oyun açıldıktan sonra "ayakta kaldı" saymak için beklenen süre (sn). */
const IZLEME = Number(process.env.PARROTMODL_TEST_WATCH || 25) * 1000;

const SENARYOLAR = [
  { ad: 'vanilla 1.20.1', mcVersion: '1.20.1', loader: 'vanilla', loaderVersion: '' },
  { ad: 'fabric 1.20.1', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.16.14' },
  { ad: 'forge 1.20.1', mcVersion: '1.20.1', loader: 'forge', loaderVersion: '1.20.1-47.4.0' },
  { ad: 'neoforge 1.21.1', mcVersion: '1.21.1', loader: 'neoforge', loaderVersion: '21.1.209' },
];

app.on('ready', async () => {
  const P = require(path.join(SRC, 'paths'));
  P.setRoot(ROOT);
  const { Store } = require(path.join(SRC, 'store'));
  const { Accounts } = require(path.join(SRC, 'auth', 'accounts'));
  const { Profiles } = require(path.join(SRC, 'profiles'));
  const launcher = require(path.join(SRC, 'game', 'launcher'));

  const store = new Store();
  store.settings.dataDir = ROOT;
  store.accounts = { active: null, list: [] };
  store.profiles = [];
  store.skins = [];
  store.saveSettings = () => {};
  store.saveAccounts = () => {};
  store.saveProfiles = () => {};
  store.saveSkins = () => {};

  const accounts = new Accounts(store);
  accounts.addOffline('TestOyuncu');
  const account = accounts.active();
  const profiles = new Profiles(store);
  const settings = Object.assign({}, store.settings, {
    memoryMb: 2048,
    downloadConcurrency: 16,
    autoJava: true,
  });

  const istenen = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const calisacak = istenen.length
    ? SENARYOLAR.filter((s) => istenen.some((a) => s.ad.includes(a) || s.loader === a))
    : SENARYOLAR;

  const rapor = [];
  for (const s of calisacak) {
    console.log('\n########## ' + s.ad + ' ##########');
    rapor.push(await calistir(s));
  }

  console.log('\n===== BAŞLATMA TESTİ SONUCU =====');
  let basarisiz = 0;
  for (const r of rapor) {
    if (r.durum !== 'BAŞARILI') basarisiz++;
    console.log(r.ad.padEnd(18) + r.durum.padEnd(22) + r.sure + ' sn  ' + r.detay);
    for (const l of r.sonSatirlar || []) console.log('      | ' + l.slice(0, 160));
  }
  console.log(`\n${rapor.length - basarisiz}/${rapor.length} senaryo açıldı`);
  console.log('Veri klasörü: ' + ROOT + '  (silmek istersen elle sil)\n');
  app.exit(basarisiz ? 1 : 0);

  function calistir(s) {
    const basladi = Date.now();
    const sonuc = { ad: s.ad, durum: 'bilinmiyor', detay: '', sure: 0, sonSatirlar: [] };
    const p = profiles.create({
      name: 'T-' + s.loader,
      mcVersion: s.mcVersion,
      loader: s.loader,
      loaderVersion: s.loaderVersion,
    });
    const satirlar = [];
    let bitti = false;
    let sonAsama = '';

    return new Promise((resolve) => {
      const kapat = (durum, detay, kuyruk) => {
        if (bitti) return;
        bitti = true;
        clearTimeout(zamanAsimi);
        sonuc.durum = durum;
        sonuc.detay = detay || '';
        sonuc.sonSatirlar = kuyruk ? satirlar.slice(-kuyruk) : [];
        sonuc.sure = Math.round((Date.now() - basladi) / 1000);
        console.log('  => ' + durum + ' (' + sonuc.sure + ' sn) ' + sonuc.detay);
        resolve(sonuc);
      };
      const zamanAsimi = setTimeout(() => {
        try {
          launcher.stop(p.id);
        } catch {}
        kapat('ZAMAN AŞIMI', 'son aşama: ' + sonAsama, 8);
      }, SURE_SINIRI);

      launcher
        .launch({ profile: profiles.require(p.id), account, settings }, (evt) => {
          if (evt.type === 'log') {
            satirlar.push(evt.line);
            if (satirlar.length > 400) satirlar.splice(0, 200);
          } else if (evt.type === 'status') {
            if (evt.stage && evt.stage !== sonAsama) {
              sonAsama = evt.stage;
              console.log('  [' + (evt.percent | 0) + '%] ' + evt.stage + (evt.detail ? ' - ' + evt.detail : ''));
            }
            if (evt.state === 'running' && !bitti) {
              // Açıldı; bir süre ayakta kalıyor mu diye izle, sonra kapat.
              setTimeout(() => {
                if (bitti) return;
                try {
                  launcher.stop(p.id);
                } catch {}
                setTimeout(() => kapat('BAŞARILI', 'oyun açıldı ve ayakta kaldı', 4), 2500);
              }, IZLEME);
            }
            if (evt.state === 'error') kapat('HATA', evt.stage, 8);
          } else if (evt.type === 'exit') {
            kapat(
              evt.code === 0 ? 'ERKEN KAPANDI (kod 0)' : 'ÇÖKTÜ (kod ' + evt.code + ')',
              'günlük: ' + evt.logFile,
              14
            );
          }
        })
        .catch((e) => kapat('HAZIRLIK HATASI', e.message));
    });
  }
});
