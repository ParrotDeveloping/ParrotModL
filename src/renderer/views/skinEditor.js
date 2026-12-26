/* Skin Editörü — NeedCoolerShoes editörünü (GPL-3.0) launcher'a gömer.
   Editör ayrı bir çerçevede çalışır; ParrotModL ile yalnızca postMessage
   üzerinden konuşur (bkz. vendor/skin-editor/pml-bridge.js). */
(function () {
  const { el, T, toast, modal, promptDialog, emptyState, spinnerBlock, go } = window.UI;
  const api = window.api;
  const State = window.State;

  const EDITOR_URL = 'vendor/skin-editor/index.html';

  let frame = null;
  let ready = false;
  let pendingLoad = null; // hazır olmadan istenen skin
  let helloTimer = null;
  const waiters = new Map(); // dışa aktarma istekleri: id -> resolve/reject

  function post(msg) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(msg, '*');
  }

  /** Launcher'ın o anki tema renkleri; editör bunlarla boyanır. */
  function themeVars() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return {
      bg: v('--bg'),
      bg2: v('--bg-2'),
      surface: v('--surface'),
      surface2: v('--surface-2'),
      surface3: v('--surface-3'),
      text: v('--text'),
      text2: v('--text-2'),
      text3: v('--text-3'),
      accent: v('--accent'),
    };
  }
  function sendTheme() {
    post({ type: 'pml:theme', vars: themeVars() });
  }

  function onMessage(ev) {
    if (!frame || ev.source !== frame.contentWindow) return; // yalnız kendi editörümüz
    const m = ev.data || {};
    if (m.type === 'pml:ready') {
      if (!ready) {
        ready = true;
        clearInterval(helloTimer);
        sendTheme();
        if (pendingLoad) {
          post({ type: 'pml:load', ...pendingLoad });
          pendingLoad = null;
        }
      }
    } else if (m.type === 'pml:exported') {
      const w = waiters.get(m.id);
      if (w) {
        waiters.delete(m.id);
        w.resolve({ dataUrl: m.dataUrl, variant: m.variant === 'slim' ? 'slim' : 'classic' });
      }
    } else if (m.type === 'pml:error') {
      const w = m.id && waiters.get(m.id);
      if (w) {
        waiters.delete(m.id);
        w.reject(new Error(m.message || 'Editör hatası'));
      } else {
        toast(m.message || 'Editör hatası', 'err');
      }
    }
  }

  /** Editördeki güncel skini PNG olarak ister. */
  function exportSkin() {
    return new Promise((resolve, reject) => {
      if (!ready) return reject(new Error(T('skinEditor.notReady')));
      const id = 'x' + Math.random().toString(36).slice(2);
      waiters.set(id, { resolve, reject });
      post({ type: 'pml:export', id });
      setTimeout(() => {
        if (waiters.has(id)) {
          waiters.delete(id);
          reject(new Error(T('skinEditor.exportTimeout')));
        }
      }, 10000);
    });
  }

  /** Bir skini editöre açar (editör hazır değilse hazır olunca). */
  function loadIntoEditor(dataUrl, variant) {
    const payload = { dataUrl, variant: variant === 'slim' ? 'slim' : 'classic' };
    if (ready) post({ type: 'pml:load', ...payload });
    else pendingLoad = payload;
  }

  /** Editördeki skini kütüphaneye kaydeder; kaydı döndürür. */
  async function saveToLibrary({ silent = false } = {}) {
    const { dataUrl, variant } = await exportSkin();
    const name = await promptDialog({
      title: T('skinEditor.saveTitle'),
      label: T('common.name'),
      value: T('skinEditor.defaultName'),
    });
    if (!name) return null;
    const entry = await api.skins.add({ name, variant, dataUrl });
    if (!silent) {
      toast(T('skinEditor.saved', { name }), 'ok');
    }
    return entry;
  }

  async function applyToAccount(btn) {
    if (!State.account || State.account.type !== 'microsoft') {
      toast(T('skinEditor.needMicrosoft'), 'err');
      return;
    }
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>';
    try {
      const entry = await saveToLibrary({ silent: true });
      if (!entry) return;
      await api.skins.apply(entry.id);
      toast(T('skins.applied'), 'ok');
      await window.UI.loadAccounts();
    } catch (e) {
      toast(e.message, 'err', T('skins.applyFailed'), 9000);
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  }

  /** Kütüphaneden skin seçtirip editöre açar. */
  async function openFromLibrary() {
    const body = el('div', {}, spinnerBlock());
    const m = modal({ title: T('skinEditor.openTitle'), subtitle: T('skinEditor.openHint'), body, width: 'md' });
    let list = [];
    try {
      list = await api.skins.list();
    } catch (e) {
      m.setBody(emptyState(Icons.alert, T('common.error'), e.message));
      return;
    }
    if (!list.length) {
      m.setBody(emptyState(Icons.skin, T('skinEditor.libraryEmpty'), ''));
      return;
    }
    const grid = el('div', { class: 'se-pick-grid' });
    for (const s of list) {
      grid.appendChild(
        el(
          'button',
          {
            class: 'se-pick',
            onClick: () => {
              m.close();
              loadIntoEditor(s.dataUrl, s.variant);
              toast(T('skinEditor.opened', { name: s.name }), 'ok');
            },
          },
          el('img', { src: s.dataUrl, alt: '' }),
          el('span', { text: s.name }),
          el('small', { text: s.variant === 'slim' ? T('skins.slim') : T('skins.classic') })
        )
      );
    }
    m.setBody(grid);
  }

  async function render(host, param) {
    ready = false;
    pendingLoad = null;

    // Skin Seçici'den "Editörde aç" ile gelindiyse o skini hazırla.
    if (param && param.skinId) {
      try {
        const list = await api.skins.list();
        const s = list.find((x) => x.id === param.skinId);
        if (s) pendingLoad = { dataUrl: s.dataUrl, variant: s.variant };
      } catch {}
    }

    const applyBtn = el('button', {
      class: 'btn primary',
      html: Icons.upload + `<span>${window.UI.esc(T('skins.apply'))}</span>`,
      title: T('skinEditor.applyHint'),
      onClick: (e) => applyToAccount(e.currentTarget),
    });

    host.appendChild(
      el(
        'div',
        { class: 'page-head bare se-head' },
        // lisans gereği kaynak bağlantısı: düğmelerin solunda küçük yazı
        el('div', { class: 'se-credit' }, T('skinEditor.credit') + ' ', el('button', {
          class: 'link-name',
          text: 'NeedCoolerShoes (GPL-3.0)',
          onClick: () => api.app.openExternal('https://github.com/NeedCoolerShoes/editor'),
        })),
        el(
          'div',
          { class: 'head-actions' },
          el('button', {
            class: 'btn',
            html: Icons.folder + `<span>${window.UI.esc(T('skinEditor.open'))}</span>`,
            onClick: openFromLibrary,
          }),
          el('button', {
            class: 'btn',
            html: Icons.download + `<span>${window.UI.esc(T('skinEditor.save'))}</span>`,
            onClick: async () => {
              try {
                const entry = await saveToLibrary();
                if (entry) toast(T('skinEditor.savedHint'), 'info', null, 5000);
              } catch (e) {
                toast(e.message, 'err');
              }
            },
          }),
          el('button', {
            class: 'btn',
            html: Icons.skin + `<span>${window.UI.esc(T('nav.skins'))}</span>`,
            onClick: () => go('skins'),
          }),
          applyBtn
        )
      )
    );

    frame = el('iframe', {
      class: 'se-frame',
      src: EDITOR_URL,
      title: 'NeedCoolerShoes Skin Editor',
    });
    host.appendChild(el('div', { class: 'se-wrap' }, frame));

    window.addEventListener('message', onMessage);
    // tema ya da özel renkler değişince editör de canlı değişsin
    const themeObs = new MutationObserver(() => ready && sendTheme());
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    frame.addEventListener('load', () => post({ type: 'pml:theme', vars: themeVars() }));
    /* İframe dinleyici kurulmadan önce "hazırım" diyebilir; hazır olana
       kadar arada bir "merhaba" diyerek yeniden sorduruyoruz. */
    clearInterval(helloTimer);
    helloTimer = setInterval(() => post({ type: 'pml:hello' }), 400);

    return () => {
      window.removeEventListener('message', onMessage);
      themeObs.disconnect();
      clearInterval(helloTimer);
      for (const w of waiters.values()) w.reject(new Error('cancelled'));
      waiters.clear();
      frame = null;
      ready = false;
    };
  }

  window.Views.skinEditor = { render, loadIntoEditor };
})();
