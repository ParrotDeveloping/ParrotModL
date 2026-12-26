/*
 * ParrotModL köprüsü — NeedCoolerShoes editörünü launcher'a bağlar.
 *
 * Bu dosya ParrotModL tarafından eklendi; editörün kendi kodu değiştirilmedi.
 * Editör iframe içinde çalışıyor, launcher ile yalnızca postMessage üzerinden
 * konuşuyor ve yalnızca kendi üst penceresinden gelen mesajları dinliyor.
 *
 *   üst -> editör : { type: 'pml:load', dataUrl, variant }   skini editöre aç
 *                   { type: 'pml:export', id }               PNG iste
 *                   { type: 'pml:variant', variant }         model değiştir
 *                   { type: 'pml:theme', vars }              launcher temasını uygula
 *   editör -> üst : { type: 'pml:ready' }
 *                   { type: 'pml:exported', id, dataUrl, variant }
 *                   { type: 'pml:error', id, message }
 */
(function () {
  'use strict';

  // Tarayıcı sürümüne ait "beta site" notunu launcher içinde gösterme.
  const style = document.createElement('style');
  /* Editör tarayıcı sürümünde 1000x670 kutuya sığdırılıyor; launcher'da
     sayfanın tamamını kaplasın, köşe/kenar boşluğu kalmasın. */
  style.textContent =
    '#app > p { display: none !important; }' +
    'html,body,#app{background:var(--pml-bg,#151515)!important;overflow:hidden}' +
    'ncrs-ui{max-width:none!important;max-height:none!important;width:100%!important;height:100%!important;border-radius:0!important}';
  document.head.appendChild(style);

  // ------------------------------------------------------------ tema
  /**
   * Editörün bileşenleri renkleri kendi gölge DOM'larının içine sabit
   * yazıyor; dışarıdan CSS ile ulaşılamıyor. Bu yüzden her stil kuralındaki
   * gri tonlarını açıklığına göre launcher'ın katmanlarına (arka plan, yüzey,
   * kenarlık, yazı) ve editörün mavi vurgusunu launcher'ın vurgusuna
   * bağlıyoruz. Kurallar bir kez var(--pml-...) yapılıyor; tema değişince
   * yalnız kökteki değişkenler güncelleniyor.
   */
  const COLOR_RE = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?\s*\)|#([0-9a-f]{3}|[0-9a-f]{6})\b/gi;
  function tierFor(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    // editörün mavi vurgusu (#55b2ff ve yakınları)
    if (b > 200 && r < 140 && b - r > 80) return 'accent';
    if (max - min > 18) return null; // renkli tonlara dokunma
    const L = (r + g + b) / 3;
    if (L <= 22) return 'bg';
    if (L <= 30) return 'bg2';
    if (L <= 40) return 'surface';
    if (L <= 56) return 'surface2';
    if (L <= 75) return 'surface3';
    if (L <= 150) return 'text3';
    if (L <= 235) return 'text2';
    return 'text';
  }
  // editör bazı yerlerde rengi adla yazmış ("color: white")
  const NAMED = { white: 'text', whitesmoke: 'text', black: 'bg' };
  const NAMED_RE = /(^|[\s,(])(white|whitesmoke|black)(?=$|[\s,)!;])/gi;
  function mapColors(val) {
    if (/^\s*(url|image-set)\(/i.test(val)) return val;
    val = val.replace(NAMED_RE, (m, pre, name) => `${pre}var(--pml-${NAMED[name.toLowerCase()]}, ${name})`);
    return val.replace(COLOR_RE, (m, r, g, b, a, hex) => {
      if (hex) {
        const h = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      }
      const t = tierFor(Number(r), Number(g), Number(b));
      if (!t) return m;
      if (a !== undefined && Number(a) < 1) {
        // yarı saydam gölgeler aynen kalsın; yarı saydam paneller temaya uysun
        if (Number(a) < 0.5 || t === 'text' || t === 'accent') return m;
        return `color-mix(in srgb, var(--pml-${t}) ${Math.round(Number(a) * 100)}%, transparent)`;
      }
      return `var(--pml-${t}, ${m})`;
    });
  }
  const doneSheets = new WeakSet();
  function themeRules(rules) {
    for (const rule of rules) {
      if (rule.cssRules && !rule.style) {
        themeRules(rule.cssRules); // @media, @supports
        continue;
      }
      const st = rule.style;
      if (!st) continue;
      for (let i = 0; i < st.length; i++) {
        const prop = st[i];
        const val = st.getPropertyValue(prop);
        if (!val || val.includes('--pml-')) continue;
        const next = mapColors(val);
        if (next !== val) st.setProperty(prop, next, st.getPropertyPriority(prop));
      }
    }
  }
  function themeSheet(sheet) {
    if (!sheet || doneSheets.has(sheet)) return;
    try {
      themeRules(sheet.cssRules);
      doneSheets.add(sheet);
    } catch {}
  }
  function themeRoot(root) {
    for (const sh of root.adoptedStyleSheets || []) themeSheet(sh);
    for (const sh of root.styleSheets || []) themeSheet(sh);
    for (const elx of root.querySelectorAll('*')) {
      const inline = elx.getAttribute && elx.getAttribute('style');
      if (inline && !elx.__pmlStyled && COLOR_RE.test(inline)) {
        COLOR_RE.lastIndex = 0;
        elx.setAttribute('style', mapColors(inline));
      }
      COLOR_RE.lastIndex = 0;
      if (elx.getAttribute) elx.__pmlStyled = true;
      if (elx.shadowRoot) themeRoot(elx.shadowRoot);
    }
  }
  /**
   * 3B görünüm alanının zemini editörde dama desenli bir görsel; koyu, gri
   * ve açık seçenekleri var. Temanın arka plan açıklığına göre seçiyoruz ki
   * açık temada editörün ortası kapkara kalmasın.
   */
  function luminance(css) {
    const probe = document.createElement('span');
    probe.style.color = css;
    document.body.appendChild(probe);
    const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(getComputedStyle(probe).color);
    probe.remove();
    return m ? (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) / 255 : 0;
  }
  function pickViewportBg(bg) {
    if (!bg) return;
    const L = luminance(bg);
    const want = L > 0.6 ? 'editor-light' : L > 0.3 ? 'editor-gray' : 'editor-dark';
    const visit = (root) => {
      for (const e of root.querySelectorAll('*')) {
        if (e.classList && (e.classList.contains('editor-dark') || e.classList.contains('editor-gray') || e.classList.contains('editor-light'))) {
          e.classList.remove('editor-dark', 'editor-gray', 'editor-light');
          e.classList.add(want);
        }
        if (e.shadowRoot) visit(e.shadowRoot);
      }
    };
    visit(document);
  }
  let themed = false;
  let scanTimer = null;
  function applyTheme(vars) {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars || {})) {
      if (/^[a-z0-9]+$/i.test(k) && typeof v === 'string' && v.length < 80) root.style.setProperty('--pml-' + k, v);
    }
    themed = true;
    themeRoot(document);
    pickViewportBg(vars && vars.bg);
    // yeni açılan pencereler / menüler için ara ara yeniden tara
    if (!scanTimer) scanTimer = setInterval(() => themed && themeRoot(document), 1500);
  }

  function editor() {
    const ui = document.querySelector('ncrs-ui');
    return ui && ui.editor ? ui.editor : null;
  }

  function whenReady(cb, tries = 0) {
    const ed = editor();
    if (ed) return cb(ed);
    if (tries > 200) return; // ~30 sn
    setTimeout(() => whenReady(cb, tries + 1), 150);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  window.addEventListener('message', (ev) => {
    // Yalnız launcher'ın kendisinden gelen mesajlar.
    if (ev.source !== window.parent) return;
    const msg = ev.data || {};
    const reply = (m) => window.parent.postMessage(m, '*');

    /* Üst pencere dinleyicisini iframe yüklendikten SONRA kurmuş olabilir;
       ilk "hazırım" mesajı o durumda kaçar. "hello" gelince yeniden söylüyoruz. */
    if (msg.type === 'pml:hello') {
      whenReady(() => reply({ type: 'pml:ready' }));
    } else if (msg.type === 'pml:load') {
      whenReady((ed) => {
        try {
          /* resetProject katmanları tamamen boşaltıyor; editör ise görsel
             eklerken SEÇİLİ bir katman bekliyor (yoksa isBlank hatası).
             Önce boş bir katman açıp seçtiriyoruz, skin onun içine yükleniyor. */
          ed.resetProject();
          ed.addLayer();
          if (msg.variant === 'slim' || msg.variant === 'classic') ed.setVariant(msg.variant);
          ed.addLayerFromImageURL(msg.dataUrl);
        } catch (e) {
          reply({ type: 'pml:error', message: String(e && e.message ? e.message : e) });
        }
      });
    } else if (msg.type === 'pml:theme') {
      applyTheme(msg.vars);
      whenReady(() => applyTheme(msg.vars));
    } else if (msg.type === 'pml:variant') {
      whenReady((ed) => {
        if (msg.variant === 'slim' || msg.variant === 'classic') ed.setVariant(msg.variant);
      });
    } else if (msg.type === 'pml:export') {
      whenReady(async (ed) => {
        try {
          const canvas = ed.layers.render();
          const blob = await canvas.convertToBlob({ type: 'image/png' });
          const dataUrl = await blobToDataUrl(blob);
          reply({ type: 'pml:exported', id: msg.id, dataUrl, variant: ed.getVariant() });
        } catch (e) {
          reply({ type: 'pml:error', id: msg.id, message: String(e && e.message ? e.message : e) });
        }
      });
    }
  });

  whenReady(() => window.parent.postMessage({ type: 'pml:ready' }, '*'));
})();
