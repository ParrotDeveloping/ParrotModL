'use strict';
/** Tiny JSON store with atomic writes. */
const fs = require('fs');
const path = require('path');
const P = require('./paths');

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

const DEFAULT_SETTINGS = {
  // görünüm
  theme: 'original', // black | oled | white | original | hacker | dracula | nord | custom
  // senkronize: hangi profilden hangi ayarlar çekilsin (elle tetiklenir)
  sync: { source: '', gameOptions: false, servers: false, resourcePacks: false, commandHistory: false, hotbars: false },
  bgImage: '',
  bgOpacity: 20,
  compactCards: false,
  animations: true,
  blurEffects: true,
  shadows: true,
  gradients: true,
  lowSpec: false,
  /** Arayüz ölçeği (%). Yazı boyutu yerine her şeyi birlikte ölçekler. */
  uiScale: 100,
  /** İlk kurulumda İngilizce; main.js Windows dili Türkçeyse tr'ye çeviriyor. */
  language: 'en',
  // Özel temada tek tek değiştirilen renkler ({ '--bg': '#101014', ... })
  customColors: {},
  // oyun
  dataDir: '',
  javaPath: '',
  memoryMb: 4096,
  jvmArgs: '-XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 -XX:MaxGCPauseMillis=50',
  width: 1280,
  height: 720,
  fullscreen: false,
  afterLaunch: 'minimize', // minimize | close | keep
  showConsole: false,
  autoJava: true,
  /** Oyun çalışırken pencere kapatılırsa uygulamadan çıkma, gizle. */
  closeToTray: false,
  // içerik
  downloadConcurrency: 8,
  curseforgeKey: '',
  defaultProvider: 'both', // modrinth | curseforge | both
  showSnapshots: false,
  autoUpdateCheck: false,
  // hesap
  // ParrotModL'ün kendi Azure uygulama kimliği. Gizli bir değer değildir:
  // açık istemci (public client) akışında her launcher bunu dağıtır.
  /**
   * Microsoft girişi için Azure uygulama kimliği. Varsayılan olarak BOŞ.
   * Burada eskiden birinci taraf (Microsoft'a ait) bir kimlik duruyordu;
   * Microsoft bu kimliklere kullanıcı onayı vermiyor ve giriş ekranı
   * "yükleniyor"da takılı kalıyordu. Kullanıcı kendi kaydettiği kimliği
   * Ayarlar > Hesap bölümünden giriyor.
   */
  msClientId: '',
  // kaydedilen özel temalar: [{ id, name, colors, bgImage, bgOpacity }]
  savedThemes: [],
  activeSavedTheme: '',
  // Discord durum paylaşımı (Rich Presence)
  discordRpc: true,
  discordShowProfile: true,
};

class Store {
  constructor() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS);
    this.accounts = { active: null, list: [] };
    this.profiles = [];
    this.skins = [];
  }

  load() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, readJson(P.configFile('settings.json'), {}));
    P.setRoot(this.settings.dataDir);
    this.accounts = readJson(P.configFile('accounts.json'), { active: null, list: [] });
    if (!Array.isArray(this.accounts.list)) this.accounts = { active: null, list: [] };
    this.profiles = readJson(path.join(P.root(), 'profiles.json'), []);
    if (!Array.isArray(this.profiles)) this.profiles = [];
    this.skins = readJson(path.join(P.root(), 'skins.json'), []);
    if (!Array.isArray(this.skins)) this.skins = [];
    return this;
  }

  saveSettings() {
    writeJson(P.configFile('settings.json'), this.settings);
  }
  saveAccounts() {
    writeJson(P.configFile('accounts.json'), this.accounts);
  }
  saveProfiles() {
    writeJson(path.join(P.root(), 'profiles.json'), this.profiles);
  }
  saveSkins() {
    writeJson(path.join(P.root(), 'skins.json'), this.skins);
  }
}

module.exports = { Store, DEFAULT_SETTINGS, readJson, writeJson };
