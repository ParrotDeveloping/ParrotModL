/* ParrotModL — ortak renderer çekirdeği: state, router, tema, UI yardımcıları */
(function () {
  const api = window.api;

  const State = {
    settings: {},
    accounts: [],
    account: null,
    profiles: [],
    running: new Set(),
    progress: new Map(), // profileId -> {stage, percent}
    pending: new Map(), // geçici hayalet kartlar: key -> {kind, name, percent, stage}
    appInfo: {},
    route: 'home',
    routeParam: null,
    versionsCache: null,
  };
  window.State = State;

  // ------------------------------------------------------------- yardımcılar
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    /* Görseller ekrana girince ve ana iş parçacığını kilitlemeden çözülsün;
     * yüzlerce kartlık listelerde açılışı belirgin hızlandırıyor. */
    if (tag === 'img') {
      node.decoding = 'async';
      if (!attrs || !attrs.loading) node.loading = 'lazy';
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style' && typeof v === 'object') {
        // "--renk" gibi CSS değişkenleri Object.assign ile atanmıyor
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith('--')) node.style.setProperty(sk, sv);
          else node.style[sk] = sv;
        }
      }
      else if (k === 'tip') tip(node, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return node;
  };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const esc = (s) =>
    String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const T = (k, vars) => (window.I18N ? window.I18N.t(k, vars) : k);

  const fmtNum = (n) => {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(1).replace('.0', '') + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.0', '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace('.0', '') + 'K';
    return String(n);
  };

  const fmtBytes = (b) => {
    b = Number(b) || 0;
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
    return b + ' B';
  };

  const fmtDate = (t) => {
    if (!t) return '-';
    return new Date(t).toLocaleDateString(window.I18N ? window.I18N.locale() : 'en-US', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const fmtAgo = (t) => {
    if (!t) return T('time.never');
    const s = (Date.now() - new Date(t).getTime()) / 1000;
    if (s < 60) return T('time.justNow');
    if (s < 3600) return Math.floor(s / 60) + ' ' + T('time.min');
    if (s < 86400) return Math.floor(s / 3600) + ' ' + T('time.hour');
    if (s < 2592000) return Math.floor(s / 86400) + ' ' + T('time.day');
    if (s < 31536000) return Math.floor(s / 2592000) + ' ' + T('time.month');
    return Math.floor(s / 31536000) + ' ' + T('time.year');
  };

  const fmtPlaytime = (sec) => {
    sec = Number(sec) || 0;
    const mn = T('time.minShort');
    const hr = T('time.hourShort');
    if (sec < 60) return '0 ' + mn;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return h ? `${h} ${hr} ${m} ${mn}` : `${m} ${mn}`;
  };

  const LOADER_LABEL = { vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', horizon: 'Horizon' };
  const LOADER_COLOR = {
    vanilla: '#8b93a7',
    fabric: '#d4b483',
    forge: '#9aa7c7',
    neoforge: '#f07a3f',
    quilt: '#bb7fd4',
    horizon: '#ff8a3d',
  };
  const typeLabel = (t) => T('type.' + t, t);

  function debounce(fn, ms = 300) {
    let h;
    return (...a) => {
      clearTimeout(h);
      h = setTimeout(() => fn(...a), ms);
    };
  }

  /** Animasyonlar açık mı? Kapanış animasyonlarının süresini buna göre veriyoruz. */
  function prefersAnim() {
    return document.documentElement.getAttribute('data-anim') !== 'off';
  }

  /**
   * Bir elemanı kapanış animasyonuyla kaldırır.
   * Animasyon kapalıysa anında siler, açıkken CSS'teki .closing kuralını bekler.
   */
  function closeWithAnim(node, ms = 150, after) {
    if (!node || !node.isConnected) return;
    if (!prefersAnim()) {
      node.remove();
      if (after) after();
      return;
    }
    node.classList.add('closing');
    setTimeout(() => {
      node.remove();
      if (after) after();
    }, ms);
  }

  // ------------------------------------------------------------- ipucu balonu
  let tipNode = null;
  let tipTimer = null;
  function tip(node, text) {
    node.addEventListener('mouseenter', () => {
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => {
        if (!tipNode) {
          tipNode = el('div', { class: 'tip' });
          document.body.appendChild(tipNode);
        }
        tipNode.textContent = typeof text === 'function' ? text() : text;
        const r = rectOf(node);
        tipNode.style.left = r.right + 10 + 'px';
        tipNode.style.top = r.top + r.height / 2 + 'px';
        tipNode.style.transform = 'translateY(-50%)';
        // ekranın dışına taşarsa sola al
        const tr = tipNode.getBoundingClientRect();
        if (tr.right > viewportSize().w - 8) {
          tipNode.style.left = Math.max(8, r.left - tr.width - 10) + 'px';
        }
        tipNode.classList.add('show');
      }, 320);
    });
    const hide = () => {
      clearTimeout(tipTimer);
      if (tipNode) tipNode.classList.remove('show');
    };
    node.addEventListener('mouseleave', hide);
    node.addEventListener('click', hide);
    return node;
  }

  // ------------------------------------------------------------- bildirim
  function toast(message, kind = 'info', title = null, ms = 4200) {
    const root = $('#toasts');
    const icon = kind === 'ok' ? Icons.check : kind === 'err' ? Icons.alert : Icons.info;
    const node = el(
      'div',
      { class: `toast ${kind}` },
      el('div', { class: 'tico', html: icon }),
      el('div', { class: 'tx', html: (title ? `<b>${esc(title)}</b>` : '') + esc(message) })
    );
    root.appendChild(node);
    const kill = () => closeWithAnim(node, 200);
    node.addEventListener('click', kill);
    setTimeout(kill, ms);
    return kill;
  }

  // ------------------------------------------------------------- modal
  function modal({ title, subtitle, body, footer, width = '', onClose, closeOnBackdrop = true, bare = false }) {
    const root = $('#modal-root');
    const overlay = el('div', { class: 'overlay' });

    /**
     * bare modda gelen eleman DOĞRUDAN kutu olur. Eskiden sınıfsız bir sarmalayıcı
     * ekleniyordu; içindeki .settings-modal'ın width:100%'i o daralan sarmalayıcıya
     * göre hesaplandığı için ayarlar penceresi sekme değiştikçe boyut değiştiriyordu.
     */
    const box = bare && body ? body : el('div', { class: (bare ? '' : 'modal ') + width });

    if (!bare) {
      const head = el(
        'div',
        { class: 'modal-head' },
        el('div', {}, el('h2', { text: title }), subtitle ? el('p', { text: subtitle }) : null),
        el('button', { class: 'btn icon ghost', html: Icons.x, onClick: () => close() })
      );
      box.appendChild(head);
      const bodyEl = el('div', { class: 'modal-body' });
      if (typeof body === 'string') bodyEl.innerHTML = body;
      else if (body) bodyEl.appendChild(body);
      box.appendChild(bodyEl);
      if (footer) {
        const f = el('div', { class: 'modal-foot' });
        (Array.isArray(footer) ? footer : [footer]).forEach((b) => f.appendChild(b));
        box.appendChild(f);
      }
      box._body = bodyEl;
    }

    overlay.appendChild(box);
    root.appendChild(overlay);

    let closing = false;
    function close() {
      if (closing) return;
      closing = true;
      // kapanış animasyonu bitince kaldır
      overlay.classList.add('closing');
      document.removeEventListener('keydown', onKey);
      const done = () => {
        overlay.remove();
        if (onClose) onClose();
      };
      const ms = prefersAnim() ? 150 : 0;
      setTimeout(done, ms);
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    }
    document.addEventListener('keydown', onKey);
    if (closeOnBackdrop) {
      overlay.addEventListener('mousedown', (e) => {
        if (e.target === overlay) close();
      });
    }
    /** Gövdeyi sonradan değiştirir (önce yükleniyor, sonra içerik gösteren pencereler). */
    const setBody = (node) => {
      const host = box._body || box;
      host.innerHTML = '';
      host.appendChild(node);
    };
    return { close, setBody, body: box._body, box, overlay };
  }

  function confirmDialog({ title, message, confirmText, danger = false }) {
    return new Promise((resolve) => {
      let done = false;
      const m = modal({
        title,
        body: el('p', { text: message, style: { color: 'var(--text-2)', lineHeight: '1.6' } }),
        footer: [
          el('button', {
            class: 'btn',
            text: T('common.cancel'),
            onClick: () => {
              done = true;
              m.close();
              resolve(false);
            },
          }),
          el('button', {
            class: 'btn ' + (danger ? 'danger' : 'primary'),
            text: confirmText || T('common.confirm'),
            onClick: () => {
              done = true;
              m.close();
              resolve(true);
            },
          }),
        ],
        onClose: () => {
          if (!done) resolve(false);
        },
      });
    });
  }

  function promptDialog({ title, label, value = '', placeholder = '', confirmText }) {
    return new Promise((resolve) => {
      let done = false;
      const input = el('input', { class: 'input', value, placeholder });
      const finish = (v) => {
        done = true;
        m.close();
        resolve(v);
      };
      const m = modal({
        title,
        body: el('div', { class: 'field' }, el('label', { text: label }), input),
        footer: [
          el('button', { class: 'btn', text: T('common.cancel'), onClick: () => finish(null) }),
          el('button', { class: 'btn primary', text: confirmText || T('common.save'), onClick: () => finish(input.value.trim()) }),
        ],
        onClose: () => {
          if (!done) resolve(null);
        },
      });
      setTimeout(() => input.focus(), 40);
      input.addEventListener('keydown', (e) => e.key === 'Enter' && finish(input.value.trim()));
    });
  }

  // ------------------------------------------------------------- bağlam menüsü
  /**
   * Arayüz ölçeği kökte CSS `zoom` ile veriliyor.
   *
   * Ölçerek doğrulanan davranış (isabet testiyle, rect'e bakarak değil):
   *   - getBoundingClientRect ve fare koordinatları DÜZEN pikseli döndürür.
   *   - Kökün içindeki position:fixed bir katman da aynı düzen uzayında
   *     konumlanır; ekrana `left * ölçek` noktasına çizilir.
   * Yani ikisi zaten aynı uzayda: dönüşüm YAPMAMAK doğrusu. Katmana ayrıca
   * `zoom` vermek ölçeği iki kez uygulayıp menüyü ekran dışına atıyordu.
   *
   * Kırpma da düzen uzayında yapılmalı: window.innerWidth ekran pikseli,
   * documentElement.clientWidth ise düzen pikseli verir.
   */
  function uiZoom() {
    const z = Number(document.documentElement.style.zoom);
    return z > 0 ? z : 1;
  }
  /**
   * Kayan katmanlar için görünür alan — düzen pikselinde.
   * documentElement.clientWidth ölçekten etkilenmiyor (her zaman 1280 dönüyor),
   * bu yüzden ekran genişliğini ölçeğe bölüyoruz; yoksa %90'da menüler
   * gereksiz yere sola kırpılıyordu.
   */
  function viewportSize() {
    const z = uiZoom();
    return { w: window.innerWidth / z, h: window.innerHeight / z };
  }
  function rectOf(node) {
    return node.getBoundingClientRect();
  }
  /**
   * Fare olaylarinin clientX/clientY degerleri EKRAN pikselinde geliyor,
   * getBoundingClientRect ise DUZEN pikselinde. Kayan katmanlar duzen
   * uzayinda konumlandigi icin fare noktasini olcege bolmek gerekiyor;
   * yoksa %100 disindaki her olcekte sag tik menusu kayiyordu.
   */
  function pointerXY(e) {
    const z = uiZoom();
    return { x: e.clientX / z, y: e.clientY / z };
  }

  function contextMenu(x, y, items) {
    $$('.ctx').forEach((c) => c.remove());
    const menu = el('div', { class: 'ctx' });
    for (const it of items) {
      if (!it) continue;
      if (it === '-') {
        menu.appendChild(el('hr'));
        continue;
      }
      menu.appendChild(
        el(
          'button',
          {
            class: it.danger ? 'danger' : '',
            onClick: () => {
              closeWithAnim(menu, 120);
              it.onClick();
            },
          },
          it.icon ? el('span', { html: it.icon, style: { display: 'flex' } }) : null,
          it.label
        )
      );
    }
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    const vp = viewportSize();
    menu.style.left = Math.max(6, Math.min(x, vp.w - r.width - 8)) + 'px';
    menu.style.top = Math.max(6, Math.min(y, vp.h - r.height - 8)) + 'px';
    const off = (e) => {
      if (!(e.target instanceof Node) || !menu.contains(e.target)) {
        closeWithAnim(menu, 120);
        document.removeEventListener('mousedown', off);
        document.removeEventListener('wheel', off);
        window.removeEventListener('blur', off);
      }
    };
    setTimeout(() => {
      document.addEventListener('mousedown', off);
      document.addEventListener('wheel', off);
      // iframe (skin editoru) icine tiklaninca ust belgeye mousedown gelmiyor
      window.addEventListener('blur', off);
    }, 0);
    return menu;
  }

  // ------------------------------------------------------------- tema
  function hexToRgb(hex) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex).trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [59, 130, 246];
  }
  function shade(hex, amt) {
    const [r, g, b] = hexToRgb(hex);
    const f = (v) => Math.max(0, Math.min(255, Math.round(v + amt))).toString(16).padStart(2, '0');
    return `#${f(r)}${f(g)}${f(b)}`;
  }

  /**
   * Hazır temalar. "custom" hariç hepsinin renkleri styles.css içinde tanımlı.
   * preview: [arka plan, yüzey, vurgu] — ayarlardaki küçük önizleme için.
   */
  const THEMES = [
    // Orijinal varsayılan tema; listede de ilk sırada duruyor.
    { id: 'original', preview: ['#0b1220', '#0f1829', '#3b82f6'] },
    { id: 'black', preview: ['#0e0e10', '#191a1d', '#3b82f6'] },
    { id: 'oled', preview: ['#000000', '#0a0a0b', '#3b82f6'] },
    { id: 'white', preview: ['#f4f5f7', '#ffffff', '#3b82f6'] },
    { id: 'hacker', preview: ['#050a06', '#0a140c', '#22e56a'] },
    { id: 'dracula', preview: ['#282a36', '#343746', '#bd93f9'] },
    { id: 'nord', preview: ['#2e3440', '#3b4252', '#88c0d0'] },
    { id: 'custom', preview: ['#1a1030', '#241842', '#a06bff'] },
  ];

  /** Temanın kendi vurgu rengi (mavi dışına çıkan temalar için). */
  const THEME_ACCENT = {
    hacker: '#22e56a',
    dracula: '#bd93f9',
    nord: '#88c0d0',
  };

  /** Özel temada tek tek ayarlanabilen renkler. */
  /** Orijinal temanın kendi arka plan görseli. */
  const DEFAULT_BG = 'assets/parrotmodl_background.png';

  const COLOR_VARS = [
    ['--bg', 'bg'],
    ['--bg-2', 'bg2'],
    ['--surface', 'surface'],
    ['--surface-2', 'surface2'],
    ['--surface-3', 'surface3'],
    ['--border', 'border'],
    ['--text', 'text'],
    ['--text-2', 'text2'],
    ['--text-3', 'text3'],
    ['--accent', 'accent'],
    ['--green', 'green'],
    ['--amber', 'amber'],
    ['--red', 'red'],
  ];

  /**
   * Bir ana renkten uyumlu bir palet üretir.
   *
   * Tek tek on üç rengi elle seçmek zor; kullanıcı bir renk seçiyor, gerisini
   * aynı tondan türetiyoruz: koyudan açığa doğru zeminler, okunur yazı renkleri
   * ve seçilen rengin kendisi vurgu olarak. Açık bir renk seçilirse açık tema
   * üretilir.
   */
  function paletteFrom(hex) {
    const [h, s] = rgbToHsl(hex);
    const light = hslLum(hex) > 0.62;
    // Zeminlerde tonu koruyup doygunluğu kısıyoruz; renk "hissedilsin" ama göz yormasın.
    const tint = Math.min(s, light ? 0.22 : 0.3);
    const L = (l) => hslToHex(h, tint, l);
    const G = (l) => hslToHex(h, Math.min(tint, 0.12), l);
    return light
      ? {
          '--bg': L(0.96),
          '--bg-2': L(0.99),
          '--surface': L(1.0),
          '--surface-2': L(0.97),
          '--surface-3': L(0.93),
          '--border': L(0.86),
          '--text': G(0.12),
          '--text-2': G(0.33),
          '--text-3': G(0.5),
          '--accent': hex,
        }
      : {
          '--bg': L(0.06),
          '--bg-2': L(0.09),
          '--surface': L(0.11),
          '--surface-2': L(0.14),
          '--surface-3': L(0.19),
          '--border': L(0.24),
          '--text': G(0.96),
          '--text-2': G(0.74),
          '--text-3': G(0.54),
          '--accent': hex,
        };
  }

  function rgbToHsl(hex) {
    const [r0, g0, b0] = hexToRgb(hex).map((v) => v / 255);
    const max = Math.max(r0, g0, b0);
    const min = Math.min(r0, g0, b0);
    const l = (max + min) / 2;
    const d = max - min;
    if (!d) return [0, 0, l];
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r0) h = ((g0 - b0) / d + (g0 < b0 ? 6 : 0)) / 6;
    else if (max === g0) h = ((b0 - r0) / d + 2) / 6;
    else h = ((r0 - g0) / d + 4) / 6;
    return [h, s, l];
  }

  function hslToHex(h, s, l) {
    const f = (n) => {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(Math.max(0, Math.min(1, v)) * 255)
        .toString(16)
        .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
  }

  function hslLum(hex) {
    const [r, g, b] = hexToRgb(hex);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  /**
   * CSS renk degerini opak hex'e cevirir.
   *
   * Temaların kenar renkleri yarı saydam yazılıyor (örneğin
   * rgba(255,255,255,0.07)). Alfayı atıp sadece RGB'yi almak kenarları
   * bembeyaz yapıyordu; bunun yerine rengi zeminin üzerine harmanlıyoruz,
   * yani gözün gördüğü rengi üretiyoruz.
   */
  function rgbToHex(v, over) {
    const t = String(v).trim();
    if (t.startsWith('#')) return t.length === 4 ? '#' + [...t.slice(1)].map((c) => c + c).join('') : t;
    const m = /rgba?\(([^)]+)\)/.exec(t);
    if (!m) return '';
    const parts = m[1].split(',').map((x) => parseFloat(x));
    let [r, g, b] = parts.map((x) => Math.round(x));
    const a = parts.length > 3 ? parts[3] : 1;
    if (a < 1) {
      const [br, bg, bb] = hexToRgb(over || '#000000');
      r = Math.round(r * a + br * (1 - a));
      g = Math.round(g * a + bg * (1 - a));
      b = Math.round(b * a + bb * (1 - a));
    }
    return '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, '0')).join('');
  }

  /**
   * Hazır bir temanın renklerini okur. Temalar :root[data-theme=...] altında
   * tanımlı olduğu için kökün temasını bir an değiştirip okuyup geri alıyoruz;
   * arada boyama olmadığından ekranda titreme görünmüyor.
   */
  function readThemeVars(id) {
    const root = document.documentElement;
    const prev = root.getAttribute('data-theme');
    const inline = {};
    for (const [name] of COLOR_VARS) {
      inline[name] = root.style.getPropertyValue(name);
      root.style.removeProperty(name);
    }
    root.setAttribute('data-theme', id === 'custom' ? 'black' : id);
    const cs = getComputedStyle(root);
    const out = {};
    // Saydam değerleri harmanlamak için önce zemin renklerini çözüyoruz.
    const bgHex = rgbToHex(cs.getPropertyValue('--bg').trim()) || '#000000';
    const surfaceHex = rgbToHex(cs.getPropertyValue('--surface').trim(), bgHex) || bgHex;
    for (const [name] of COLOR_VARS) {
      const over = name === '--border' ? surfaceHex : bgHex;
      const v = rgbToHex(cs.getPropertyValue(name).trim(), over);
      if (v) out[name] = v;
    }
    if (THEME_ACCENT[id]) out['--accent'] = THEME_ACCENT[id];
    if (prev) root.setAttribute('data-theme', prev);
    else root.removeAttribute('data-theme');
    for (const [name] of COLOR_VARS) if (inline[name]) root.style.setProperty(name, inline[name]);
    return out;
  }

  function applyTheme(s) {
    const root = document.documentElement;
    const theme = THEMES.some((t) => t.id === s.theme) ? s.theme : 'black';

    // özel renkleri her seferinde temizle, sonra gerekiyorsa tekrar yaz
    for (const [name] of COLOR_VARS) root.style.removeProperty(name);
    root.style.removeProperty('--border-strong');
    root.style.removeProperty('--accent-700');
    root.style.removeProperty('--accent-soft');
    root.style.removeProperty('--accent-soft-2');
    root.style.removeProperty('--accent-text');

    // "custom" için taban olarak siyah temayı kullan, üstüne kullanıcı renklerini bas
    root.setAttribute('data-theme', theme === 'custom' ? 'black' : theme);

    const custom = (theme === 'custom' && s.customColors) || {};
    for (const [name] of COLOR_VARS) {
      if (custom[name]) root.style.setProperty(name, custom[name]);
    }
    if (custom['--border']) root.style.setProperty('--border-strong', custom['--border']);

    // vurgu rengi: özel temada seçilebilir, bazı temaların kendi rengi var, kalanı mavi
    const accent = custom['--accent'] || THEME_ACCENT[theme] || '#3b82f6';
    const [r, g, b] = hexToRgb(accent);
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-700', shade(accent, -30));
    root.style.setProperty('--accent-soft', `rgba(${r},${g},${b},0.15)`);
    root.style.setProperty('--accent-soft-2', `rgba(${r},${g},${b},0.28)`);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    root.style.setProperty('--accent-text', lum > 0.62 ? '#10131a' : '#ffffff');

    const lowSpec = s.lowSpec === true;
    root.setAttribute('data-anim', s.animations === false || lowSpec ? 'off' : 'on');
    root.setAttribute('data-blur', s.blurEffects === false || lowSpec ? 'off' : 'on');
    root.setAttribute('data-shadow', s.shadows === false || lowSpec ? 'off' : 'on');
    root.setAttribute('data-gradient', s.gradients === false || lowSpec ? 'off' : 'on');
    root.setAttribute('data-compact', s.compactCards ? 'on' : 'off');

    // arayüz ölçeği: her şeyi birlikte büyütür/küçültür
    const scale = Math.max(70, Math.min(150, Number(s.uiScale) || 100)) / 100;
    root.style.zoom = scale === 1 ? '' : String(scale);
    // vh birimleri ölçekle birlikte büyüyor; pencereye sığması gereken katmanlar bunu kullanır
    root.style.setProperty('--ui-zoom', String(scale || 1));
    /* Kayan katmanlar (menü, ipucu, hesap kutusu) position:fixed olduğu için
       kök zoom'undan etkilenmiyor; aynı oranı onlara ayrıca veriyoruz. */
    root.style.setProperty('--ui-scale', String(scale));

    /**
     * Arka plan görseli.
     *  - "Orijinal" tema kendi görseliyle geliyor (ParrotModL'ün açılış görseli).
     *  - Kendi görselini seçmek yalnızca Özel temada mümkün; diğer temalar
     *    kendi tasarımlarıyla kalsın diye kullanıcı görseli yok sayılıyor.
     */
    const bg = $('#bg-layer');
    root.style.setProperty('--bg-opacity', String((Number(s.bgOpacity) || 20) / 100));
    // Orijinal tema artık görselsiz; kendi görseli yalnız Özel temada
    const bgSrc = theme === 'custom' ? s.bgImage || '' : '';
    if (bgSrc) {
      bg.style.backgroundImage = `url("${String(bgSrc).replace(/"/g, '\\"')}")`;
      bg.classList.add('on');
      // Görsel arka plan varken yazıların arkasına yarı saydam zemin konuyor.
      root.setAttribute('data-bg', 'on');
    } else {
      bg.classList.remove('on');
      bg.style.backgroundImage = '';
      root.setAttribute('data-bg', 'off');
    }

    if (window.I18N) {
      window.I18N.setLanguage(s.language || 'en');
      renderRail();
      renderTitlebar();
    }
  }

  // ------------------------------------------------------------- router
  const NAV = [
    { id: 'home', key: 'nav.home', icon: () => Icons.home },
    { id: 'discover', key: 'nav.discover', icon: () => Icons.compass },
    { id: 'skins', key: 'nav.skins', icon: () => Icons.skin },
    { id: 'skinEditor', key: 'nav.skinEditor', icon: () => Icons.brush },
    { id: 'screenshots', key: 'nav.screenshots', icon: () => Icons.image },
    { id: 'servers', key: 'nav.servers', icon: () => Icons.server },
  ];

  const Views = {};
  window.Views = Views;

  /**
   * Geçmiş yığını. Her giriş kaydırma konumunu da tutuyor; geri gelince
   * kullanıcı bıraktığı yerde devam ediyor.
   */
  const history = [];
  let pos = -1;
  let navigating = false;
  let currentCleanup = null;

  function saveScroll() {
    if (pos >= 0 && history[pos]) history[pos].scroll = $('#main').scrollTop;
  }

  async function go(route, param = null, opts = {}) {
    saveScroll();
    if (!opts.replace) {
      history.splice(pos + 1);
      history.push({ route, param, scroll: 0 });
      pos = history.length - 1;
      if (history.length > 60) {
        history.shift();
        pos--;
      }
    } else if (history[pos]) {
      history[pos] = { route, param, scroll: 0 };
    }
    return render(opts.restoreScroll ? history[pos].scroll : 0);
  }

  async function render(scrollTo = 0) {
    const entry = history[pos];
    if (!entry) return;
    if (currentCleanup) {
      try {
        currentCleanup();
      } catch {}
      currentCleanup = null;
    }
    // sayfa degisince acik kalan sag tik / gorunum menuleri kapansin
    $$('.ctx').forEach((c) => c.remove());
    State.route = entry.route;
    State.routeParam = entry.param;
    // Discord durumu sayfaya göre değişiyor
    try {
      api.discord.route(entry.route);
    } catch {}
    renderRail();
    renderTitlebar();

    const host = $('#view');
    const view = Views[entry.route];

    /**
     * Ayarlar artık sayfa değil pop-up. Eski bir bağlantı ya da kısayol
     * "settings" rotasına giderse sayfayı boşaltmadan pencereyi açıyoruz.
     */
    if (view && typeof view.render !== 'function' && typeof view.open === 'function') {
      pos = Math.max(0, pos - 1);
      history.splice(pos + 1);
      view.open();
      return render(history[pos] ? history[pos].scroll : 0);
    }

    host.innerHTML = '';
    if (!view || typeof view.render !== 'function') {
      host.appendChild(el('div', { class: 'empty' }, el('h3', { text: T('common.notFound') })));
      return;
    }
    try {
      const res = await view.render(host, entry.param);
      if (typeof res === 'function') currentCleanup = res;
    } catch (e) {
      console.error(e);
      host.appendChild(
        el(
          'div',
          { class: 'empty' },
          el('span', { html: Icons.alert }),
          el('h3', { text: T('common.error') }),
          el('p', { text: e.message, style: { userSelect: 'text', maxWidth: '560px' } })
        )
      );
    }
    // içerik yerleştikten sonra kaydır
    requestAnimationFrame(() => {
      $('#main').scrollTop = scrollTo || 0;
    });
  }

  function canBack() {
    return pos > 0;
  }
  function canForward() {
    return pos < history.length - 1;
  }
  async function back() {
    if (!canBack() || navigating) return;
    navigating = true;
    saveScroll();
    pos--;
    await render(history[pos].scroll);
    navigating = false;
  }
  async function forward() {
    if (!canForward() || navigating) return;
    navigating = true;
    saveScroll();
    pos++;
    await render(history[pos].scroll);
    navigating = false;
  }
  function refreshRoute() {
    return render($('#main').scrollTop);
  }

  // ------------------------------------------------------------- kenar rayı
  function renderRail() {
    const nav = $('#rail-nav');
    if (!nav) return;
    nav.innerHTML = '';
    nav.style.display = 'flex';
    nav.style.flexDirection = 'column';
    nav.style.gap = '4px';
    for (const item of NAV) {
      const b = el('button', {
        class: 'rail-btn' + (State.route === item.id || (item.id === 'servers' && State.route === 'server') ? ' active' : ''),
        html: item.icon(),
        onClick: () => go(item.id),
      });
      tip(b, T(item.key));
      nav.appendChild(b);
    }

    // son oynanan profiller
    const recent = $('#rail-recent');
    if (recent) {
      recent.innerHTML = '';
      const list = [...State.profiles]
        .filter((p) => p.lastPlayed)
        .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))
        .slice(0, 8);
      for (const p of list) {
        const node = el('button', {
          class: 'rail-inst' + (State.running.has(p.id) ? ' running' : ''),
          onClick: () => go('profile', p.id),
        });
        if (p.iconUrl) node.appendChild(el('img', { src: p.iconUrl, alt: '' }));
        else node.textContent = (p.name[0] || '?').toUpperCase();
        tip(node, p.name);
        recent.appendChild(node);
      }
    }

    const setBtn = $('#rail-settings');
    if (setBtn && !setBtn._wired) {
      setBtn._wired = true;
      setBtn.innerHTML = Icons.settings;
      tip(setBtn, () => T('nav.settings'));
      setBtn.addEventListener('click', () => window.Views.settings.open());
    }
    const accBtn = $('#rail-account');
    if (accBtn) {
      accBtn.innerHTML = '';
      const a = State.account;
      if (a && a.avatar) {
        accBtn.appendChild(
          el('img', {
            src: a.avatar,
            alt: '',
            style: { width: '26px', height: '26px', borderRadius: '7px', imageRendering: 'pixelated' },
          })
        );
      } else {
        accBtn.innerHTML = Icons.user;
      }
      if (!accBtn._wired) {
        accBtn._wired = true;
        accBtn.addEventListener('click', (e) => window.Views.accounts.popover(e.currentTarget));
      }
      tip(accBtn, () => (State.account ? State.account.name : T('account.none')));
    }
  }

  // ------------------------------------------------------------- görev çubuğu
  const ROUTE_ICON = {
    home: () => Icons.home,
    discover: () => Icons.compass,
    skins: () => Icons.skin,
    screenshots: () => Icons.image,
    profile: () => Icons.cube,
    project: () => Icons.package,
    servers: () => Icons.server,
    server: () => Icons.server,
  };

  function routeTitle() {
    const r = State.route;
    if (r === 'profile') {
      const p = State.profiles.find((x) => x.id === State.routeParam);
      return p ? p.name : T('nav.home');
    }
    if (r === 'server') {
      const n = document.querySelector('.srv-head h1');
      return n ? n.textContent : T('nav.servers');
    }
    if (r === 'project') {
      return (State.routeParam && State.routeParam.title) || T('nav.discover');
    }
    const item = NAV.find((n) => n.id === r);
    return item ? T(item.key) : T('nav.home');
  }

  function renderTitlebar() {
    const back = $('#tb-back');
    const fwd = $('#tb-fwd');
    if (back) {
      back.innerHTML = Icons.back;
      back.disabled = !canBack();
      back.title = T('common.back');
    }
    if (fwd) {
      fwd.innerHTML = Icons.forward;
      fwd.disabled = !canForward();
      fwd.title = T('common.forward');
    }
    const route = $('#tb-route');
    if (route) {
      route.innerHTML = '';
      const ic = ROUTE_ICON[State.route];
      if (ic) route.appendChild(el('span', { html: ic(), style: { display: 'flex' } }));
      route.appendChild(el('span', { text: routeTitle() }));
    }
    renderRunningChip();
    renderUpdateChip();
    const min = $('#tb-min');
    const max = $('#tb-max');
    const close = $('#tb-close');
    if (min) min.title = T('window.minimize');
    if (max) max.title = T('window.maximize');
    if (close) close.title = T('window.close');
  }

  /**
   * Başlık çubuğundaki sürüm / güncelleme düğmesi. GitHub'da yeni bir sürüm
   * yayınlanınca "Güncelle" olur; yoksa yalnız launcher sürümünü gösterir.
   */
  let updateState = null;
  function renderUpdateChip() {
    const b = $('#tb-update');
    if (!b) return;
    const st = updateState || {};
    const ver = 'v' + (st.current || State.appVersion || '');
    b.className = 'tb-update';
    b.disabled = false;
    if (st.status === 'available') {
      b.classList.add('avail');
      b.innerHTML = Icons.download + `<span>${esc(T('update.available', { v: st.latest }))}</span>`;
      b.title = T('update.availableTitle', { v: st.latest });
    } else if (st.status === 'downloading' || st.status === 'installing') {
      b.classList.add('avail', 'busy');
      b.disabled = true;
      b.innerHTML =
        '<span class="spinner"></span>' +
        `<span>${esc(st.status === 'installing' ? T('update.installing') : T('update.downloading', { p: st.percent || 0 }))}</span>`;
      b.title = '';
    } else {
      b.innerHTML = `<span>${esc(ver)}</span>`;
      b.title = st.status === 'checking' ? T('update.checking') : T('update.upToDate');
      if (st.status === 'checking') b.classList.add('checking');
    }
  }
  async function onUpdateClick() {
    const st = updateState || {};
    if (st.status === 'available') {
      if (State.running.size) {
        toast(T('update.closeGame'), 'err');
        return;
      }
      const ok = await confirmDialog({
        title: T('update.confirmTitle', { v: st.latest }),
        message: T('update.confirmText', { cur: st.current, v: st.latest }),
        confirmText: T('update.button'),
      });
      if (!ok) return;
      try {
        await api.update.install();
      } catch (e) {
        toast(e.message, 'err', T('update.failed'), 9000);
      }
      return;
    }
    if (st.status === 'downloading' || st.status === 'installing' || st.status === 'checking') return;
    const res = await api.update.check().catch(() => null);
    if (res && res.status === 'latest') toast(T('update.upToDateToast', { v: res.current }), 'ok');
    else if (res && res.status === 'error') toast(T('update.checkFailed'), 'err');
  }
  async function initUpdater() {
    const b = $('#tb-update');
    if (b) b.addEventListener('click', onUpdateClick);
    try {
      const info = await api.app.info();
      State.appVersion = info.version;
    } catch {}
    try {
      updateState = await api.update.state();
    } catch {}
    api.update.onState((st) => {
      updateState = st;
      renderUpdateChip();
      maybeShowUpdatePopup();
    });
    renderUpdateChip();
    maybeShowUpdatePopup();
    showUpdatedPopup();
  }

  /**
   * Yayın notları İngilizce + açılır Türkçe bölümden oluşuyor. Dil Türkçe ise
   * <details> içindeki Türkçe kısmı, değilse üstteki İngilizce kısmı göster.
   */
  function pickNotes(body) {
    const text = String(body || '');
    const i = text.indexOf('<details');
    if (i < 0) return text;
    const lang = (State.settings && State.settings.language) || 'en';
    if (lang === 'tr') {
      const inner = text.slice(i).replace(/^<details[^>]*>/i, '').replace(/<summary>[\s\S]*?<\/summary>/i, '').replace(/<\/details>[\s\S]*$/i, '');
      return inner.trim() || text.slice(0, i);
    }
    return text.slice(0, i).trim();
  }
  function notesNode(body) {
    const md = window.ContentBrowser && window.ContentBrowser.renderMarkdown;
    const box = el('div', { class: 'markdown upd-notes' });
    if (md) box.innerHTML = md(pickNotes(body));
    else box.textContent = pickNotes(body);
    return box;
  }

  /** Açılışta yeni sürüm varsa bir kez sorar; "bir daha gösterme" o sürümü atlar. */
  let updatePopupShown = false;
  function maybeShowUpdatePopup() {
    const st = updateState || {};
    if (updatePopupShown || st.status !== 'available') return;
    if (State.settings && State.settings.skipUpdateVersion === st.latest) return;
    updatePopupShown = true;
    const never = el('input', { type: 'checkbox' });
    const close = async (update) => {
      if (never.checked) {
        try {
          await api.settings.set({ skipUpdateVersion: st.latest });
          State.settings.skipUpdateVersion = st.latest;
        } catch {}
      }
      m.close();
      if (update) onUpdateClick();
    };
    const m = modal({
      title: T('updpop.title', { v: st.latest }),
      subtitle: T('updpop.subtitle', { cur: st.current }),
      width: 'wide',
      body: notesNode(st.notes),
      footer: [
        el('label', { class: 'upd-never' }, never, el('span', { text: T('updpop.never') })),
        el('button', { class: 'btn', text: T('updpop.later'), onClick: () => close(false) }),
        el('button', { class: 'btn primary', html: Icons.download + `<span>${esc(T('update.button'))}</span>`, onClick: () => close(true) }),
      ],
    });
  }

  /** Güncellemeden sonraki ilk açılışta yeni sürümün notlarını gösterir. */
  async function showUpdatedPopup() {
    const s = State.settings || {};
    const cur = State.appVersion;
    if (!cur) return;
    const last = s.lastRunVersion;
    // eski sürümler lastRunVersion yazmıyordu: profil varsa bu bir güncellemedir
    const upgraded = (last && last !== cur) || (!last && (s.updatedFrom || (State.profiles && State.profiles.length)));
    try {
      await api.settings.set({ lastRunVersion: cur, updatedFrom: '' });
      State.settings.lastRunVersion = cur;
    } catch {}
    if (!upgraded) return;
    let notes = '';
    try {
      notes = (await api.update.notes(cur)).notes;
    } catch {}
    modal({
      title: T('updpop.doneTitle'),
      subtitle: T('updpop.doneSub', { v: cur }),
      width: 'wide',
      body: el(
        'div',
        {},
        el('div', { class: 'upd-done', html: Icons.check + `<span>${esc(T('updpop.doneLine', { v: cur }))}</span>` }),
        notes ? notesNode(notes) : el('div', { class: 'srv-hint', text: T('updpop.noNotes') })
      ),
    });
  }

  /** Görev çubuğundaki "çalışan profil" göstergesi. */
  function renderRunningChip() {
    const chip = $('#tb-running');
    if (!chip) return;
    const ids = [...State.running];
    const nm = chip.querySelector('.nm');
    if (!ids.length) {
      chip.classList.remove('on');
      nm.textContent = T('window.noInstances');
      chip.onclick = null;
      return;
    }
    chip.classList.add('on');
    if (ids.length === 1) {
      const p = State.profiles.find((x) => x.id === ids[0]);
      nm.textContent = p ? p.name : T('window.running', { n: 1 });
      chip.onclick = () => go('profile', ids[0]);
    } else {
      nm.textContent = T('window.running', { n: ids.length });
      chip.onclick = (e) =>
        contextMenu(
          pointerXY(e).x,
          pointerXY(e).y,
          ids.map((id) => {
            const p = State.profiles.find((x) => x.id === id);
            return { label: p ? p.name : id, icon: Icons.cube, onClick: () => go('profile', id) };
          })
        );
    }
  }

  // ------------------------------------------------------------- veri
  async function loadProfiles() {
    State.profiles = await api.profiles.list();
    renderRail();
    renderRunningChip();
    return State.profiles;
  }
  async function loadAccounts() {
    State.accounts = await api.accounts.list();
    State.account = State.accounts.find((a) => a.active) || State.accounts[0] || null;
    renderRail();
    return State.accounts;
  }

  // ------------------------------------------------------------- ufak parçalar
  function sourceChip(source) {
    if (source === 'horizon') return '<span class="chip hz">Horizon</span>';
    return source === 'curseforge'
      ? '<span class="chip cf">CurseForge</span>'
      : '<span class="chip mr">Modrinth</span>';
  }
  function loaderChip(loader) {
    const c = LOADER_COLOR[loader] || 'var(--text-3)';
    return `<span class="chip" style="color:${c};background:${c}22">${esc(LOADER_LABEL[loader] || loader)}</span>`;
  }
  function emptyState(icon, title, text, action) {
    return el(
      'div',
      { class: 'empty' },
      el('span', { html: icon }),
      el('h3', { text: title }),
      text ? el('p', { text, style: { maxWidth: '460px' } }) : null,
      action || null
    );
  }
  function spinnerBlock(text) {
    return el(
      'div',
      { class: 'loading-block' },
      el(
        'div',
        { style: { display: 'grid', placeItems: 'center', gap: '10px' } },
        el('div', { class: 'spinner' }),
        text ? el('div', { text, style: { color: 'var(--text-3)', fontSize: '12.5px' } }) : null
      )
    );
  }

  /**
   * Görsel yer tutucu. Resim yüklenene kadar harf gösterir; böylece yavaş
   * CDN'lerde boş gri kutu yerine hemen bir şey görünür.
   */
  function iconImg(url, fallbackText, cls = 'ic') {
    const letter = (String(fallbackText || '?').trim()[0] || '?').toUpperCase();
    const ph = el('div', { class: cls, text: letter });
    if (!url) return ph;
    const img = new Image();
    img.onload = () => {
      const real = el('img', { class: cls, src: url, alt: '' });
      if (ph.isConnected) ph.replaceWith(real);
    };
    img.src = url;
    return ph;
  }

  function toggleRow(title, desc, value, onChange) {
    const sw = el('div', { class: 'switch' + (value ? ' on' : '') });
    return el(
      'div',
      {
        class: 'row-toggle',
        style: { cursor: 'pointer' },
        onClick: () => {
          const v = !sw.classList.contains('on');
          sw.classList.toggle('on', v);
          onChange(v);
        },
      },
      el('div', { class: 'rt-text' }, el('strong', { text: title }), desc ? el('span', { text: desc }) : null),
      sw
    );
  }

  function sliderRow({ min, max, step, value, format, onInput, onChange }) {
    const val = el('span', { class: 'val', text: format(value) });
    const input = el('input', {
      type: 'range',
      min,
      max,
      step,
      value,
      onInput: (e) => {
        val.textContent = format(Number(e.target.value));
        if (onInput) onInput(Number(e.target.value));
      },
      onChange: (e) => onChange(Number(e.target.value)),
    });
    return el('div', { class: 'slider-row' }, input, val);
  }

  window.UI = {
    showUpdatedPopup,
    initUpdater,
    renderUpdateChip,
    el,
    $,
    $$,
    esc,
    rectOf,
    pointerXY,
    viewportSize,
    uiZoom,
    T,
    fmtNum,
    fmtBytes,
    fmtDate,
    fmtAgo,
    fmtPlaytime,
    toast,
    modal,
    confirmDialog,
    promptDialog,
    contextMenu,
    applyTheme,
    THEMES,
    COLOR_VARS,
    paletteFrom,
    readThemeVars,
    rgbToHex,
    go,
    back,
    forward,
    canBack,
    canForward,
    refreshRoute,
    renderRail,
    renderTitlebar,
    renderRunningChip,
    loadProfiles,
    loadAccounts,
    sourceChip,
    loaderChip,
    typeLabel,
    emptyState,
    spinnerBlock,
    debounce,
    iconImg,
    toggleRow,
    sliderRow,
    tip,
    prefersAnim,
    closeWithAnim,
    THEME_ACCENT,
    LOADER_LABEL,
    LOADER_COLOR,
    NAV,
  };
})();
