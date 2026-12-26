/* Skin Seçici — kütüphane, Minecraft varsayılanları, 3B önizleme, pelerinler */
(function () {
  const { el, T, toast, modal, confirmDialog, promptDialog, emptyState, contextMenu } = window.UI;
  const api = window.api;
  const State = window.State;

  // ---------------------------------------------------------------- model
  const S = 9; // minecraft birimi başına piksel

  const BOX = {
    head: { w: 8, h: 8, d: 8, uv: { r: [0, 8], f: [8, 8], l: [16, 8], b: [24, 8], t: [8, 0], m: [16, 0] } },
    hat: { w: 8, h: 8, d: 8, uv: { r: [32, 8], f: [40, 8], l: [48, 8], b: [56, 8], t: [40, 0], m: [48, 0] }, inflate: 0.55 },
    body: { w: 8, h: 12, d: 4, uv: { r: [16, 20], f: [20, 20], l: [28, 20], b: [32, 20], t: [20, 16], m: [28, 16] } },
    jacket: { w: 8, h: 12, d: 4, uv: { r: [16, 36], f: [20, 36], l: [28, 36], b: [32, 36], t: [20, 32], m: [28, 32] }, inflate: 0.4 },
    /**
     * Kollarda "slim" (Alex) modeli 3 piksel geniş. Ön ve arka yüz 3, yan
     * yüzler 4 piksel olduğu için dokudaki yatay konumlar klasik modelden
     * kayıyor; aynı koordinatları kullanmak kolu bir piksel kaymış gösteriyordu.
     * Bu yüzden ince model için ayrı UV veriyoruz.
     */
    armR: {
      w: 4, h: 12, d: 4, slimmable: true,
      uv: { r: [40, 20], f: [44, 20], l: [48, 20], b: [52, 20], t: [44, 16], m: [48, 16] },
      uvSlim: { r: [40, 20], f: [44, 20], l: [47, 20], b: [51, 20], t: [44, 16], m: [47, 16] },
    },
    sleeveR: {
      w: 4, h: 12, d: 4, slimmable: true,
      uv: { r: [40, 36], f: [44, 36], l: [48, 36], b: [52, 36], t: [44, 32], m: [48, 32] },
      uvSlim: { r: [40, 36], f: [44, 36], l: [47, 36], b: [51, 36], t: [44, 32], m: [47, 32] },
      inflate: 0.4,
    },
    armL: {
      w: 4, h: 12, d: 4, slimmable: true,
      uv: { r: [32, 52], f: [36, 52], l: [40, 52], b: [44, 52], t: [36, 48], m: [40, 48] },
      uvSlim: { r: [32, 52], f: [36, 52], l: [39, 52], b: [43, 52], t: [36, 48], m: [39, 48] },
    },
    sleeveL: {
      w: 4, h: 12, d: 4, slimmable: true,
      uv: { r: [48, 52], f: [52, 52], l: [55, 52], b: [59, 52], t: [52, 48], m: [55, 48] },
      uvSlim: { r: [48, 52], f: [52, 52], l: [55, 52], b: [59, 52], t: [52, 48], m: [55, 48] },
      inflate: 0.4,
    },
    legR: { w: 4, h: 12, d: 4, uv: { r: [0, 20], f: [4, 20], l: [8, 20], b: [12, 20], t: [4, 16], m: [8, 16] } },
    pantR: { w: 4, h: 12, d: 4, uv: { r: [0, 36], f: [4, 36], l: [8, 36], b: [12, 36], t: [4, 32], m: [8, 32] }, inflate: 0.4 },
    legL: { w: 4, h: 12, d: 4, uv: { r: [16, 52], f: [20, 52], l: [24, 52], b: [28, 52], t: [20, 48], m: [24, 48] } },
    pantL: { w: 4, h: 12, d: 4, uv: { r: [0, 52], f: [4, 52], l: [8, 52], b: [12, 52], t: [4, 48], m: [8, 48] }, inflate: 0.4 },
  };

  const LEGACY_MIRROR = { armL: 'armR', legL: 'legR' };

  /**
   * Minecraft'ın varsayılan skinleri. textures.minecraft.net adresleri kalıcıdır.
   * Yeni bir varsayılan eklenirse listeye yazmak yeterli.
   *
   * variant değerleri dokudan ölçülerek belirlendi: 64x64 bir skinde kol
   * 3 piksel genişse (55,20) noktası saydam kalır. Alex, Efe, Makena, Noor
   * ve Zuri ince; Steve, Ari ve Kai klasik.
   */
  const DEFAULT_SKINS = [
    { id: 'steve', name: 'Steve', variant: 'classic', hash: '1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b' },
    { id: 'alex', name: 'Alex', variant: 'slim', hash: '83cee5ca6afcdb171285aa00e8049c297b2dbeba0efb8ff970a5677a1b644032' },
    { id: 'ari', name: 'Ari', variant: 'classic', hash: '4c05ab9e07b3505dc3ec11370c3bdce5570ad2fb2b562e9b9dd9cf271f81aa44' },
    { id: 'efe', name: 'Efe', variant: 'slim', hash: 'fece7017b1bb13926d1158864b283b8b930271f80a90482f174cca6a17e88236' },
    { id: 'kai', name: 'Kai', variant: 'classic', hash: 'e5cdc3243b2153ab28a159861be643a4fc1e3c17d291cdd3e57a7f370ad676f3' },
    { id: 'makena', name: 'Makena', variant: 'slim', hash: '7cb3ba52ddd5cc82c0b050c3f920f87da36add80165846f479079663805433db' },
    { id: 'noor', name: 'Noor', variant: 'slim', hash: '6c160fbd16adbc4bff2409e70180d911002aebcfa811eb6ec3d1040761aea6dd' },
    { id: 'zuri', name: 'Zuri', variant: 'slim', hash: 'eee522611005acf256dbd152e992c60c0bb7978cb0f3127807700e478ad97664' },
  ];
  const defaultUrl = (h) => 'https://textures.minecraft.net/texture/' + h;

  /**
   * Doku parçasını kesip data-url'e çevirir.
   * flipX — eski 64x32 skinlerde aynalanan uzuvlar için
   * flipY — kutunun ALT yüzü için: Minecraft dokusunda alt yüz, üst yüze göre
   *         ters saklanıyor; çevirmezsek kafanın altı baş aşağı görünüyor.
   */
  function cropFace(img, sx, sy, sw, sh, scale, flipX, flipY) {
    const c = document.createElement('canvas');
    c.width = sw * scale;
    c.height = sh * scale;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.translate(flipX ? c.width : 0, flipY ? c.height : 0);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(img, sx * scale, sy * scale, sw * scale, sh * scale, 0, 0, sw * scale, sh * scale);
    return c.toDataURL();
  }

  function buildCube(img, spec, texScale, { slim = false, flipSides = false } = {}) {
    /* İnce model YALNIZ kolları daraltır. Bacaklar da 4 piksel geniş olduğu
     * için eski koşul onları da inceltiyor, model bozuk görünüyordu. */
    const w = slim && spec.slimmable ? 3 : spec.w;
    const inflate = spec.inflate || 0;
    const W = (w + inflate) * S;
    const H = (spec.h + inflate) * S;
    const D = (spec.d + inflate) * S;
    const uw = w;

    const cube = el('div', { class: 'cube' });
    /**
     * Yüzler tam boyunda çizilince kenarlarda alt piksel boşluklar kalıyor ve
     * model köşelerinden delikliymiş gibi görünüyordu (CSS 3B'nin bilinen dikiş
     * sorunu). Her yüzü yarım piksel büyütüp yarım piksel geri kaydırıyoruz;
     * komşu yüzler birbirinin üstüne binince dikişler kapanıyor.
     */
    const BLEED = 1;
    const face = (dataUrl, fw, fh, transform) => {
      const w = fw + BLEED;
      const h = fh + BLEED;
      cube.appendChild(
        el('div', {
          style: {
            width: w + 'px',
            height: h + 'px',
            marginLeft: -w / 2 + 'px',
            marginTop: -h / 2 + 'px',
            backgroundImage: `url(${dataUrl})`,
            backgroundSize: '100% 100%',
            transform,
          },
        })
      );
    };

    // İnce modelde kol yüzlerinin doku konumları farklı.
    const u = slim && spec.uvSlim ? spec.uvSlim : spec.uv;
    const crop = (pos, cw, ch, fx, fy) => cropFace(img, pos[0], pos[1], cw, ch, texScale, fx, fy);

    face(crop(u.f, uw, spec.h, flipSides), W, H, `translateZ(${D / 2}px)`);
    face(crop(u.b, uw, spec.h, flipSides), W, H, `rotateY(180deg) translateZ(${D / 2}px)`);
    face(crop(u.l, spec.d, spec.h, flipSides), D, H, `rotateY(90deg) translateZ(${W / 2}px)`);
    face(crop(u.r, spec.d, spec.h, flipSides), D, H, `rotateY(-90deg) translateZ(${W / 2}px)`);
    face(crop(u.t, uw, spec.d, flipSides), W, D, `rotateX(90deg) translateZ(${H / 2}px)`);
    // alt yüz: dikey çevrilmiş doku
    face(crop(u.m, uw, spec.d, flipSides, true), W, D, `rotateX(-90deg) translateZ(${H / 2}px)`);
    return cube;
  }

  function buildPlayer(img, { slim = false, capeImg = null } = {}) {
    const texScale = Math.max(1, Math.round(img.width / 64));
    const legacy = img.height === 32;

    const root = el('div', { class: 'player' });
    const place = (node, x, y, z = 0) => {
      node.style.transform = `translate3d(${x * S}px, ${y * S}px, ${z * S}px)`;
      root.appendChild(node);
    };
    const add = (key, x, y, z) => {
      let spec = BOX[key];
      let flip = false;
      if (legacy && LEGACY_MIRROR[key]) {
        spec = BOX[LEGACY_MIRROR[key]];
        flip = true;
      }
      if (legacy && /^(jacket|sleeve|pant)/.test(key)) return;
      place(buildCube(img, spec, texScale, { slim, flipSides: flip }), x, y, z);
    };

    const armX = slim ? 5.5 : 6;
    add('body', 0, 0);
    add('head', 0, -10);
    add('armR', -armX, 0);
    add('armL', armX, 0);
    add('legR', -2, 12);
    add('legL', 2, 12);
    add('hat', 0, -10);
    if (!legacy) {
      add('jacket', 0, 0);
      add('sleeveR', -armX, 0);
      add('sleeveL', armX, 0);
      add('pantR', -2, 12);
      add('pantL', 2, 12);
    }

    if (capeImg) {
      const cs = Math.max(1, Math.round(capeImg.width / 64));
      const spec = { w: 10, h: 16, d: 1, uv: { f: [12, 1], b: [1, 1], l: [0, 1], r: [11, 1], t: [1, 0], m: [11, 0] } };
      const cube = buildCube(capeImg, spec, cs, {});
      /**
       * Pelerin eskiden kendi ortasından döndürülüyordu; üst kenar öne gelip
       * gövdenin (ve ceket katmanının) içine giriyordu. Artık omuz hizasındaki
       * üst kenardan asılıyor, yalnız alt kısmı geriye açılıyor. Ceket katmanı
       * 2.2 birim geride bittiği için pelerin ön yüzü 2.3'ten başlıyor.
       */
      cube.style.transform =
        `translate3d(0px, ${-6 * S}px, ${-2.8 * S}px) rotateX(-8deg) translate3d(0px, ${8 * S}px, 0px)`;
      root.appendChild(cube);
    }
    return root;
  }

  // ------------------------------------------------- kart icin sabit cizim
  /**
   * Kartlardaki tam boy karakter. Her kart icin onlarca 3B div kurmak yerine
   * modeli bir kez tuvale ciziyoruz: dik izdusumde kutunun her yuzu dokudan
   * bir paralelkenara dogrusal eslenir, bu yuzden setTransform + drawImage
   * birebir dogru sonuc veriyor. Yuzler arkadan one sirayla ciziliyor.
   */
  const RENDER_YAW = (24 * Math.PI) / 180;
  const RENDER_PITCH = (-12 * Math.PI) / 180;

  function projector(yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return (p) => {
      const x1 = p[0] * cy + p[2] * sy;
      const z1 = -p[0] * sy + p[2] * cy;
      return [x1, p[1] * cp - z1 * sp, p[1] * sp + z1 * cp];
    };
  }

  function boxFaces(c, W, H, D) {
    const x0 = c[0] - W / 2, x1 = c[0] + W / 2;
    const y0 = c[1] - H / 2, y1 = c[1] + H / 2;
    const z0 = c[2] - D / 2, z1 = c[2] + D / 2;
    return {
      f: { p: [x0, y0, z1], u: [W, 0, 0], v: [0, H, 0], n: [0, 0, 1] },
      b: { p: [x1, y0, z0], u: [-W, 0, 0], v: [0, H, 0], n: [0, 0, -1] },
      r: { p: [x0, y0, z0], u: [0, 0, D], v: [0, H, 0], n: [-1, 0, 0] },
      l: { p: [x1, y0, z1], u: [0, 0, -D], v: [0, H, 0], n: [1, 0, 0] },
      t: { p: [x0, y0, z0], u: [W, 0, 0], v: [0, 0, D], n: [0, -1, 0] },
      m: { p: [x0, y1, z0], u: [W, 0, 0], v: [0, 0, D], n: [0, 1, 0] },
    };
  }

  function renderBody(img, { slim = false, width = 150, height = 190, yaw = RENDER_YAW, pitch = RENDER_PITCH } = {}) {
    const ts = Math.max(1, Math.round(img.width / 64));
    const legacy = img.height === 32;
    const proj = projector(yaw, pitch);
    const armX = slim ? 5.5 : 6;
    const parts = [];
    const add = (key, x, y, z = 0) => {
      let spec = BOX[key];
      let flip = false;
      if (legacy && LEGACY_MIRROR[key]) {
        spec = BOX[LEGACY_MIRROR[key]];
        flip = true;
      }
      if (legacy && /^(jacket|sleeve|pant)/.test(key)) return;
      const w = slim && spec.slimmable ? 3 : spec.w;
      const inf = spec.inflate || 0;
      parts.push({ spec, w, flip, center: [x, y, z], dims: [w + inf, spec.h + inf, spec.d + inf], overlay: !!inf, uv: slim && spec.uvSlim ? spec.uvSlim : spec.uv });
    };
    add('body', 0, 0);
    add('head', 0, -10);
    add('armR', -armX, 0);
    add('armL', armX, 0);
    add('legR', -2, 12);
    add('legL', 2, 12);
    add('hat', 0, -10);
    if (!legacy) {
      add('jacket', 0, 0);
      add('sleeveR', -armX, 0);
      add('sleeveL', armX, 0);
      add('pantR', -2, 12);
      add('pantL', 2, 12);
    }

    // sigdirmak icin tum koselerin izdusum sinirlari
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of parts) {
      const [cx, cy, cz] = pt.center;
      const [W, H, D] = pt.dims;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const q = proj([cx + (sx * W) / 2, cy + (sy * H) / 2, cz + (sz * D) / 2]);
        minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]);
        minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
      }
    }
    const pad = 4;
    const scale = Math.min((width - pad * 2) / (maxX - minX), (height - pad * 2) / (maxY - minY));
    const ox = (width - (maxX - minX) * scale) / 2 - minX * scale;
    const oy = (height - (maxY - minY) * scale) / 2 - minY * scale;

    const c = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    c.style.width = width + 'px';
    c.style.height = height + 'px';
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    // uzaktan yakina; kaplama katmani hemen kendi parcasinin ustune
    parts.forEach((pt, i) => (pt.depth = proj(pt.center)[2] + (pt.overlay ? 0.01 : 0) + i * 1e-6));
    parts.sort((a, b) => a.depth - b.depth);

    const E = 0.03; // dikis kapatmak icin hafif tasma
    for (const pt of parts) {
      const faces = boxFaces(pt.center, ...pt.dims);
      const { w, spec, uv } = pt;
      const size = { f: [w, spec.h], b: [w, spec.h], r: [spec.d, spec.h], l: [spec.d, spec.h], t: [w, spec.d], m: [w, spec.d] };
      for (const k of ['b', 'r', 'l', 'm', 't', 'f']) {
        let f = faces[k];
        if (proj(f.n)[2] <= 1e-6) continue;
        // eski skinlerde sol uzuv sag uzvun aynasi: yan yuzler yer degistirir
        const tk = pt.flip ? ({ r: 'l', l: 'r' }[k] || k) : k;
        if (pt.flip) f = { p: f.p.map((v, j) => v + f.u[j]), u: f.u.map((v) => -v), v: f.v };
        const [sw, sh] = size[tk];
        const src = uv[tk];
        const P = proj(f.p), U = proj(f.u), V = proj(f.v);
        ctx.setTransform(
          (U[0] * scale * dpr) / sw, (U[1] * scale * dpr) / sw,
          (V[0] * scale * dpr) / sh, (V[1] * scale * dpr) / sh,
          (ox + P[0] * scale) * dpr, (oy + P[1] * scale) * dpr
        );
        try {
          ctx.drawImage(img, src[0] * ts, src[1] * ts, sw * ts, sh * ts, -E, -E, sw + 2 * E, sh + 2 * E);
        } catch {}
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return c;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image could not be loaded'));
      img.src = src;
    });
  }

  function faceThumb(img, size = 72) {
    const s = Math.max(1, Math.round(img.width / 64));
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 8 * s, 8 * s, 8 * s, 8 * s, 0, 0, size, size);
    try {
      ctx.drawImage(img, 40 * s, 8 * s, 8 * s, 8 * s, 0, 0, size, size);
    } catch {}
    return c;
  }

  function capeThumb(img, h = 58) {
    const s = Math.max(1, Math.round(img.width / 64));
    const c = document.createElement('canvas');
    c.width = Math.round((10 / 16) * h);
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 1 * s, 1 * s, 10 * s, 16 * s, 0, 0, c.width, c.height);
    return c;
  }

  // ---------------------------------------------------------------- görünüm
  let selected = null; // {dataUrl, variant, name, id, builtin}
  let stageHost = null;
  let currentCapeUrl = null;
  /** Seçilip henüz uygulanmamış pelerin; "Hesaba uygula" ile gönderilir. */
  let pendingCape = null;
  let disposeDrag = null;
  const closed = new Set(); // katlanmış bölümler

  async function render(host) {
    const skins = await api.skins.list();
    await window.UI.loadAccounts();
    const acc = State.account;
    disposeDrag = null;

    host.appendChild(
      el(
        'div',
        { class: 'page-head bare' },
        el(
          'div',
          { class: 'head-actions' },
          el('button', {
            class: 'btn',
            html: Icons.download + `<span>${window.UI.esc(T('skins.importCurrent'))}</span>`,
            title: T('skins.importCurrentHint'),
            onClick: importCurrent,
          }),
          el('button', {
            class: 'btn',
            html: Icons.user + `<span>${window.UI.esc(T('skins.fromUser'))}</span>`,
            onClick: fromUsername,
          }),
          el('button', {
            class: 'btn primary',
            html: Icons.plus + `<span>${window.UI.esc(T('skins.add'))}</span>`,
            onClick: addSkin,
          })
        )
      )
    );

    // ---- sol sütun: önizleme
    stageHost = el('div', { class: 'skin-stage' });
    const nameTag = el('div', { class: 'skin-name', text: acc ? acc.name : 'Player' });

    const applyBtn = el('button', {
      class: 'btn primary',
      style: { flex: 1 },
      html: Icons.upload + `<span>${window.UI.esc(T('skins.apply'))}</span>`,
      id: 'apply-skin',
      onClick: applySelected,
    });

    const leftCol = el(
      'div',
      { style: { display: 'grid', gap: '12px', justifyItems: 'stretch', textAlign: 'center' } },
      el('div', {}, nameTag),
      stageHost,
      el(
        'div',
        { style: { display: 'flex', gap: '8px', width: '100%' } },
        applyBtn,
        el('button', { class: 'btn icon', html: Icons.refresh, title: T('skins.showCurrent'), onClick: showAccountSkin })
      ),
      acc && acc.type !== 'microsoft'
        ? el('div', {
            class: 'card',
            style: {
              padding: '11px 13px',
              fontSize: '12px',
              color: 'var(--amber)',
              background: 'rgba(255,176,46,.08)',
              borderColor: 'rgba(255,176,46,.25)',
              lineHeight: '1.6',
            },
            text: T('skins.needMicrosoft'),
          })
        : null
    );

    // ---- sağ sütun: bölümler
    const rightCol = el('div', {});

    // Kaydedilmiş skinler
    const savedGrid = el('div', { class: 'skin-grid compact' });
    savedGrid.appendChild(
      el(
        'button',
        { class: 'skin-add', onClick: addSkin },
        el('span', { html: Icons.plus }),
        el('b', { text: T('skins.add') }),
        el('small', { text: T('skins.addDrop') })
      )
    );
    // kartlar paralel hazırlanır; sıralı await her skinde sayfayı bekletiyordu
    for (const t of await Promise.all(skins.map(savedTile))) savedGrid.appendChild(t);
    rightCol.appendChild(section('saved', T('skins.saved'), savedGrid));

    // Minecraft varsayılanları
    const defGrid = el('div', { class: 'skin-grid compact' });
    for (const d of DEFAULT_SKINS) defGrid.appendChild(defaultTile(d));
    rightCol.appendChild(section('default', T('skins.default'), defGrid));

    // Pelerinler
    const capeGrid = el('div', { class: 'cape-grid' });
    if (!acc || acc.type !== 'microsoft') {
      capeGrid.appendChild(
        el('div', { class: 'card', style: { fontSize: '12.5px', color: 'var(--text-3)', gridColumn: '1/-1' }, text: T('skins.capesNeedAccount') })
      );
    } else if (!acc.capes || !acc.capes.length) {
      capeGrid.appendChild(
        el('div', { class: 'card', style: { fontSize: '12.5px', color: 'var(--text-3)', gridColumn: '1/-1' }, text: T('skins.noCapes') })
      );
    } else {
      capeGrid.appendChild(capeTile({ id: '', alias: T('skins.noCape'), url: '' }, acc));
      for (const c of acc.capes) capeGrid.appendChild(capeTile(c, acc));
    }
    rightCol.appendChild(section('capes', T('skins.capes'), capeGrid));

    host.appendChild(el('div', { class: 'skin-layout' }, leftCol, rightCol));

    // ---- ilk önizleme
    const activeCape = acc && acc.capes ? acc.capes.find((c) => c.state === 'ACTIVE') : null;
    currentCapeUrl = activeCape ? activeCape.url : null;

    /**
     * Sayfa her açıldığında solda hesapta ŞU AN kullanılan skin + pelerin
     * görünür. Kütüphanedeki ilk skin değil; başka bir kart seçilince o gelir.
     */
    showAccountSkin();

    return () => {
      if (disposeDrag) disposeDrag();
      disposeDrag = null;
      stageHost = null;
    };
  }

  /** Katlanabilir bölüm başlığı. */
  function section(id, title, content) {
    const isClosed = closed.has(id);
    const head = el('h3', {}, el('span', { html: Icons.chevronDown, style: { display: 'flex' } }), title);
    const wrap = el('div', { class: 'skin-section' + (isClosed ? ' closed' : '') }, head, content);
    head.addEventListener('click', () => {
      const nowClosed = !wrap.classList.contains('closed');
      wrap.classList.toggle('closed', nowClosed);
      if (nowClosed) closed.add(id);
      else closed.delete(id);
    });
    return wrap;
  }

  // ---------------------------------------------------------------- kutucuklar
  /** Kartin ustundeki ad + kucuk kol tipi etiketi. */
  function tileLabel(name, variant) {
    return el(
      'div',
      { class: 'lbl' },
      el('span', { text: name, title: name }),
      el('small', { text: variant === 'slim' ? T('skins.slim') : T('skins.classic') })
    );
  }

  async function savedTile(s) {
    const tile = el('div', { class: 'skin-tile', 'data-id': s.id });
    const prev = el('div', { class: 'prev' });
    tile.appendChild(tileLabel(s.name, s.variant));
    tile.appendChild(prev);
    try {
      prev.appendChild(renderBody(await loadImage(s.dataUrl), { slim: s.variant === 'slim', width: 80, height: 100 }));
    } catch {
      prev.appendChild(el('div', { text: '?', style: { color: 'var(--text-3)' } }));
    }
    tile.addEventListener('click', () => selectSkin(s, tile));
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const pt = window.UI.pointerXY(e);
      contextMenu(pt.x, pt.y, [
        { label: T('skins.apply'), icon: Icons.upload, onClick: () => applySkin(s.id) },
        { label: T('skinEditor.editThis'), icon: Icons.brush, onClick: () => window.UI.go('skinEditor', { skinId: s.id }) },
        {
          label: s.variant === 'slim' ? T('skins.classic') : T('skins.slim'),
          icon: Icons.edit,
          onClick: async () => {
            await api.skins.variant(s.id, s.variant === 'slim' ? 'classic' : 'slim');
            window.UI.refreshRoute();
          },
        },
        {
          label: T('common.rename'),
          icon: Icons.edit,
          onClick: async () => {
            const name = await promptDialog({ title: T('common.rename'), label: T('common.name'), value: s.name });
            if (!name) return;
            await api.skins.rename(s.id, name);
            window.UI.refreshRoute();
          },
        },
        '-',
        {
          label: T('common.delete'),
          icon: Icons.trash,
          danger: true,
          onClick: async () => {
            const ok = await confirmDialog({
              title: T('common.delete'),
              message: T('skins.deleteConfirm', { name: s.name }),
              confirmText: T('common.delete'),
              danger: true,
            });
            if (!ok) return;
            await api.skins.remove(s.id);
            window.UI.refreshRoute();
          },
        },
      ]);
    });
    return tile;
  }

  /** Minecraft varsayılanı — kütüphaneye kaydedilmemiş, doğrudan önizlenir. */
  function defaultTile(d) {
    const url = defaultUrl(d.hash);
    const tile = el('div', { class: 'skin-tile', 'data-def': d.id });
    const prev = el('div', { class: 'prev' });
    tile.appendChild(tileLabel(d.name, d.variant));
    tile.appendChild(prev);
    // görseli ana süreç üzerinden çek (CORS ve tuval kirlenmesi olmasın)
    api.skins
      .fetchImage(url)
      .then(loadImage)
      .then((img) => {
        prev.innerHTML = '';
        prev.appendChild(renderBody(img, { slim: d.variant === 'slim', width: 80, height: 100 }));
        tile._dataUrl = img.src;
      })
      .catch(() => prev.appendChild(el('div', { text: '?', style: { color: 'var(--text-3)' } })));

    tile.addEventListener('click', () => {
      selected = { id: 'def-' + d.id, name: d.name, variant: d.variant, dataUrl: tile._dataUrl || url, builtin: true };
      document.querySelectorAll('.skin-tile').forEach((t) => t.classList.toggle('sel', t === tile));
      renderStage(selected.dataUrl, d.variant);
    });
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const pt = window.UI.pointerXY(e);
      contextMenu(pt.x, pt.y, [
        {
          label: T('skins.add'),
          icon: Icons.plus,
          onClick: async () => {
            try {
              const dataUrl = tile._dataUrl || (await api.skins.fetchImage(url));
              await api.skins.add({ name: d.name, variant: d.variant, dataUrl });
              toast(d.name, 'ok');
              window.UI.refreshRoute();
            } catch (err) {
              toast(err.message, 'err');
            }
          },
        },
        { label: T('skins.apply'), icon: Icons.upload, onClick: () => applyBuiltin(d) },
      ]);
    });
    return tile;
  }

  function capeTile(cape, acc) {
    const active = (cape.id || '') === ((acc.capes.find((c) => c.state === 'ACTIVE') || {}).id || '');
    const tile = el('div', { class: 'cape-tile' + (active ? ' sel' : ''), 'data-cape': cape.id || '' });
    const holder = el('div', { style: { height: '58px', display: 'grid', placeItems: 'center' } });
    tile.appendChild(holder);
    tile.appendChild(el('span', { text: cape.alias || T('skins.capes') }));
    if (cape.url) {
      api.skins
        .fetchImage(cape.url)
        .then(loadImage)
        .then((img) => holder.appendChild(capeThumb(img, 58)))
        .catch(() => holder.appendChild(el('div', { text: '?', style: { color: 'var(--text-3)' } })));
    } else {
      holder.appendChild(el('div', { html: Icons.x, style: { width: '24px', color: 'var(--text-3)' } }));
    }
    /**
     * Pelerin seçimi artık anında hesaba işlenmiyor: önce önizlemede görünüyor,
     * "Hesaba uygula" dendiğinde skinle birlikte kaydediliyor.
     */
    tile.addEventListener('click', () => {
      pendingCape = { id: cape.id || null, url: cape.url || '', alias: cape.alias || T('skins.noCape') };
      document.querySelectorAll('.cape-tile').forEach((t) => t.classList.toggle('sel', t === tile));
      currentCapeUrl = cape.url || null;
      // skin seçilmemiş olsa da önizlemedeki skinle pelerin hemen görünsün
      if (selected) renderStage(selected.dataUrl, selected.variant);
      else if (stageSkin) renderStage(stageSkin.src, stageSkin.variant);
      else showAccountSkin(true);
    });
    return tile;
  }

  // ---------------------------------------------------------------- sahne
  function selectSkin(s, tile) {
    selected = { ...s, builtin: false };
    document.querySelectorAll('.skin-tile').forEach((t) => t.classList.toggle('sel', t === tile));
    renderStage(s.dataUrl, s.variant);
  }

  /** Önizlemede o an gösterilen skin; pelerin değişince yeniden çizmek için. */
  let stageSkin = null;
  async function renderStage(src, variant) {
    if (!stageHost) return;
    stageSkin = { src, variant };
    if (disposeDrag) {
      disposeDrag();
      disposeDrag = null;
    }
    stageHost.innerHTML = '';
    stageHost.appendChild(el('div', { class: 'spinner' }));
    try {
      const url = src.startsWith('data:') ? src : await api.skins.fetchImage(src);
      const img = await loadImage(url);
      let capeImg = null;
      if (currentCapeUrl) {
        try {
          const cu = currentCapeUrl.startsWith('data:') ? currentCapeUrl : await api.skins.fetchImage(currentCapeUrl);
          capeImg = await loadImage(cu);
        } catch {}
      }
      if (!stageHost) return;
      const player = buildPlayer(img, { slim: variant === 'slim', capeImg });
      stageHost.innerHTML = '';
      stageHost.appendChild(
        el('div', { style: { transformStyle: 'preserve-3d', transform: 'translateY(-10px)' } }, player)
      );
      stageHost.appendChild(
        el('div', { class: 'hintbar' }, el('span', { html: Icons.resize }), el('span', { text: T('skins.rotate') }))
      );
      disposeDrag = attachDrag(stageHost, player);
    } catch (e) {
      if (!stageHost) return;
      stageHost.innerHTML = '';
      stageHost.appendChild(el('div', { style: { color: 'var(--red)', fontSize: '12.5px' }, text: e.message }));
    }
  }

  /**
   * Sürükleyerek döndürme. Dinleyicileri ve animasyon döngüsünü döndürdüğü
   * fonksiyonla kaldırıyor; aksi halde her skin seçiminde biri daha birikiyordu.
   */
  function attachDrag(stage, player) {
    let ry = -22;
    let rx = 6;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let auto = true;
    let raf = null;

    const apply = () => (player.style.transform = `rotateX(${rx}deg) rotateY(${ry}deg)`);
    apply();

    const tick = () => {
      if (auto) {
        ry += 0.35;
        apply();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const onDown = (e) => {
      dragging = true;
      auto = false;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onMove = (e) => {
      if (!dragging) return;
      ry += (e.clientX - lastX) * 0.55;
      rx = Math.max(-45, Math.min(45, rx - (e.clientY - lastY) * 0.35));
      lastX = e.clientX;
      lastY = e.clientY;
      apply();
    };
    const onUp = () => (dragging = false);
    const onDbl = () => (auto = !auto);

    stage.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    stage.addEventListener('dblclick', onDbl);

    return () => {
      cancelAnimationFrame(raf);
      stage.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      stage.removeEventListener('dblclick', onDbl);
    };
  }

  // ---------------------------------------------------------------- eylemler
  async function addSkin() {
    const nameInput = el('input', { class: 'input', placeholder: T('common.name') });
    let variant = 'classic';
    const variantSeg = el('div', { class: 'seg' });
    for (const [v, label] of [['classic', T('skins.classic')], ['slim', T('skins.slim')]]) {
      variantSeg.appendChild(
        el('button', {
          class: v === variant ? 'active' : '',
          text: label,
          onClick: (e) => {
            variant = v;
            [...variantSeg.children].forEach((c) => c.classList.toggle('active', c === e.currentTarget));
          },
        })
      );
    }

    const preview = el('div', { style: { display: 'grid', placeItems: 'center', minHeight: '0' } });
    const drop = el('div', {
      style: {
        border: '1.5px dashed var(--border-strong)',
        borderRadius: '14px',
        padding: '26px',
        textAlign: 'center',
        color: 'var(--text-3)',
        cursor: 'pointer',
        fontSize: '13px',
      },
      html: Icons.upload + `<div style="margin-top:8px">${window.UI.esc(T('skins.addDrop'))}</div>`,
    });
    const fileInput = el('input', { type: 'file', accept: 'image/png', style: { display: 'none' } });
    let dataUrl = '';

    const handleFile = (f) => {
      if (!f) return;
      const r = new FileReader();
      r.onload = async () => {
        dataUrl = r.result;
        preview.innerHTML = '';
        try {
          preview.appendChild(faceThumb(await loadImage(dataUrl), 90));
          if (!nameInput.value) nameInput.value = f.name.replace(/\.png$/i, '');
        } catch {}
      };
      r.readAsDataURL(f);
    };

    drop.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.style.borderColor = 'var(--accent)';
    });
    drop.addEventListener('dragleave', () => (drop.style.borderColor = 'var(--border-strong)'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.style.borderColor = 'var(--border-strong)';
      handleFile(e.dataTransfer.files[0]);
    });

    const m = modal({
      title: T('skins.add'),
      subtitle: '64x64 PNG',
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        drop,
        fileInput,
        preview,
        el('div', { class: 'field' }, el('label', { text: T('common.name') }), nameInput),
        el('div', { class: 'field' }, el('label', { text: T('skins.armType') }), variantSeg)
      ),
      footer: [
        el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }),
        el('button', {
          class: 'btn primary',
          text: T('common.save'),
          onClick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              if (!dataUrl) {
                const res = await api.skins.add({ name: nameInput.value, variant });
                if (!res) {
                  e.currentTarget.disabled = false;
                  return;
                }
              } else {
                await api.skins.add({ name: nameInput.value, variant, dataUrl });
              }
              m.close();
              window.UI.refreshRoute();
            } catch (err) {
              e.currentTarget.disabled = false;
              toast(err.message, 'err');
            }
          },
        }),
      ],
    });
  }

  /** Hesapta şu an takılı skini kütüphaneye kaydeder. */
  async function importCurrent() {
    const acc = State.account;
    const active = acc && acc.skins ? acc.skins.find((x) => x.state === 'ACTIVE') : null;
    if (!acc || acc.type !== 'microsoft' || !active) {
      toast(T('skins.importCurrentNone'), 'err');
      return;
    }
    try {
      const dataUrl = await api.skins.fetchImage(active.url);
      const variant = String(active.variant).toUpperCase() === 'SLIM' ? 'slim' : 'classic';
      const name = active.alias || T('skins.currentName', { name: acc.name });
      await api.skins.add({ name, variant, dataUrl });
      toast(T('skins.importedCurrent'), 'ok');
      window.UI.refreshRoute();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function fromUsername() {
    const name = await promptDialog({
      title: T('skins.fromUser'),
      label: T('account.playerName'),
      placeholder: 'Notch',
      confirmText: T('common.apply'),
    });
    if (!name) return;
    try {
      await api.skins.addFromUsername(name);
      toast(name, 'ok');
      window.UI.refreshRoute();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function applySelected() {
    if (!selected) return applyCapeOnly();
    if (selected.builtin) return applyBuiltin(selected);
    applySkin(selected.id);
  }

  /** Bekleyen pelerini hesaba işler; skin seçilmemişse tek başına da çalışır. */
  async function applyPendingCape() {
    if (!pendingCape) return;
    await api.skins.setCape(pendingCape.id);
    pendingCape = null;
  }

  async function applyCapeOnly() {
    if (!pendingCape) return;
    const btn = document.getElementById('apply-skin');
    if (btn) btn.disabled = true;
    try {
      await applyPendingCape();
      toast(T('skins.capeApplied'), 'ok');
      await window.UI.loadAccounts();
      window.UI.refreshRoute();
    } catch (e) {
      toast(e.message, 'err', T('skins.applyFailed'), 9000);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /** Varsayılan skini uygulamak için önce kütüphaneye kaydedip sonra yüklüyoruz. */
  async function applyBuiltin(d) {
    const btn = document.getElementById('apply-skin');
    if (btn) btn.disabled = true;
    try {
      const url = d.dataUrl && d.dataUrl.startsWith('data:') ? d.dataUrl : await api.skins.fetchImage(defaultUrl(d.hash) || d.dataUrl);
      const entry = await api.skins.add({ name: d.name, variant: d.variant, dataUrl: url });
      await api.skins.apply(entry.id);
      await applyPendingCape();
      toast(T('skins.applied'), 'ok');
      await window.UI.loadAccounts();
      window.UI.refreshRoute();
    } catch (e) {
      toast(e.message, 'err', T('skins.applyFailed'), 9000);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function applySkin(id) {
    const btn = document.getElementById('apply-skin');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" style="width:15px;height:15px"></span>';
    }
    try {
      await api.skins.apply(id);
      await applyPendingCape();
      toast(T('skins.applied'), 'ok');
      await window.UI.loadAccounts();
    } catch (e) {
      toast(e.message, 'err', T('skins.applyFailed'), 9000);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = Icons.upload + `<span>${window.UI.esc(T('skins.apply'))}</span>`;
      }
    }
  }

  /**
   * Modeli hesapta şu an takılı olan skin + pelerine döndürür. Seçimleri ve
   * bekleyen pelerini bırakır; hesapta hiçbir şey değişmez.
   */
  function showAccountSkin(keepCape = false) {
    const acc = State.account;
    selected = null;
    const activeCape = acc && acc.capes ? acc.capes.find((c) => c.state === 'ACTIVE') : null;
    if (!keepCape) {
      pendingCape = null;
      currentCapeUrl = activeCape ? activeCape.url : null;
    }
    document.querySelectorAll('.skin-tile').forEach((t) => t.classList.remove('sel'));
    if (!keepCape) {
      document.querySelectorAll('.cape-tile').forEach((t) => {
        const id = t.getAttribute('data-cape') || '';
        t.classList.toggle('sel', id === ((activeCape && activeCape.id) || ''));
      });
    }
    const activeSkin = acc && acc.skins ? acc.skins.find((s) => s.state === 'ACTIVE') : null;
    if (activeSkin) {
      renderStage(activeSkin.url, String(activeSkin.variant).toUpperCase() === 'SLIM' ? 'slim' : 'classic');
    } else {
      // çevrimdışı hesap: oyun içinde varsayılan skin görünür
      renderStage(defaultUrl(DEFAULT_SKINS[0].hash), 'classic');
    }
  }

  window.Views.skins = { render, buildPlayer, renderBody, loadImage, faceThumb, DEFAULT_SKINS };
})();
