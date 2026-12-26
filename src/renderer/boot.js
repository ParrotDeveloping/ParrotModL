/* Uygulama açılışı */
(function () {
  const api = window.api;
  const { applyTheme, go, back, forward, toast, $, T } = window.UI;
  const State = window.State;

  let booted = false;
  const bootStart = performance.now();
  const splashStatus = (key) => {
    const n = document.getElementById('splash-status');
    if (n) n.textContent = T(key);
  };
  /** Açılış ekranını kısa bir süre gösterip yumuşakça kaldırır. */
  function hideSplash() {
    const sp = document.getElementById('splash');
    if (!sp) return;
    const wait = Math.max(0, 650 - (performance.now() - bootStart));
    setTimeout(() => {
      sp.classList.add('out');
      setTimeout(() => sp.remove(), 500);
    }, wait);
  }
  // bir şey takılırsa açılış ekranı sonsuza dek kalmasın
  setTimeout(hideSplash, 12000);

  async function boot() {
    if (booted) return;
    booted = true;

    // pencere kontrolleri
    $('#tb-min').addEventListener('click', () => api.window.minimize());
    $('#tb-max').addEventListener('click', () => api.window.maximize());
    $('#tb-close').addEventListener('click', () => api.window.close());
    $('#tb-back').addEventListener('click', () => back());
    $('#tb-fwd').addEventListener('click', () => forward());

    try {
      State.settings = await api.settings.get();
      applyTheme(State.settings);
      splashStatus('splash.accounts');
    } catch (e) {
      console.error('ayarlar yüklenemedi', e);
    }

    try {
      State.appInfo = await api.app.info();
    } catch {}

    try {
      await window.UI.loadAccounts();
    } catch (e) {
      console.error(e);
    }

    try {
      const running = await api.game.running();
      running.forEach((id) => State.running.add(id));
    } catch {}

    // oyun olayları — hangi sayfada olursak olalım
    api.on('game:event', (evt) => {
      if (evt.type === 'exit') {
        State.running.delete(evt.profileId);
        State.progress.delete(evt.profileId);
      } else if (evt.type === 'status' && evt.state === 'running') {
        State.running.add(evt.profileId);
      } else if (evt.type === 'status' && evt.state === 'error') {
        State.running.delete(evt.profileId);
      }
      window.UI.renderRunningChip();
      window.UI.renderRail();
    });

    // klavye kısayolları
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key >= '1' && e.key <= '4') {
        const item = window.UI.NAV[Number(e.key) - 1];
        if (item) go(item.id);
      }
      if (e.key === 'F5') {
        e.preventDefault();
        window.UI.refreshRoute();
      }
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault();
        window.Views.settings.open();
      }
      // Alt+Sol / Alt+Sağ
      if (e.altKey && e.key === 'ArrowLeft') back();
      if (e.altKey && e.key === 'ArrowRight') forward();
    });

    /**
     * Farenin yan tuşları (button 3 = geri, 4 = ileri). Chromium bunları
     * mouseup olarak veriyor; varsayılan davranışı olmadığı için biz işliyoruz.
     */
    window.addEventListener('mouseup', (e) => {
      if (e.button === 3) {
        e.preventDefault();
        back();
      } else if (e.button === 4) {
        e.preventDefault();
        forward();
      }
    });
    window.addEventListener('mousedown', (e) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    });
    // bazı sürücüler yan tuşları auxclick olarak da gönderiyor
    window.addEventListener('auxclick', (e) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    });

    // dışarıya link açma
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href^="http"]');
      if (a) {
        e.preventDefault();
        api.app.openExternal(a.href);
      }
    });

    splashStatus('splash.profiles');
    await window.UI.loadProfiles();
    await go('home');
    window.UI.initUpdater();
    hideSplash();

    /**
     * .pmlpack / .mrpack dosyasına çift tıklanarak açıldıysa doğrudan
     * aktarma akışını başlat. Uygulama zaten açıkken gelen dosya da aynı
     * kanaldan geliyor (app:openPack).
     */
    const startImport = (file) => {
      if (!file) return;
      if (State.route !== 'home') go('home');
      setTimeout(() => window.Views.home.importPackFile(file), 250);
    };
    api.on('app:openPack', (p) => startImport(p && p.file));
    try {
      startImport(await api.app.pendingPack());
    } catch {}

    if (!State.accounts.length) {
      setTimeout(() => toast(T('boot.addAccount'), 'info', T('boot.welcome'), 7000), 900);
    }
  }

  window.addEventListener('error', (e) => console.error(e.error || e.message));

  document.addEventListener('DOMContentLoaded', boot);
  if (document.readyState !== 'loading') boot();
})();
