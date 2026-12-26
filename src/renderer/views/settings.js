/* Ayarlar — pop-up olarak açılır, sol tarafta ikonlu sekmeler */
(function () {
  const { el, T, toast, modal, confirmDialog, promptDialog, applyTheme, fmtBytes, spinnerBlock, toggleRow, sliderRow } = window.UI;
  const api = window.api;
  const State = window.State;

  /**
   * Sekmeler konularına göre gruplu: önce görünüş ve dil, sonra oyunla ilgili
   * olanlar, sonra hesap ve veri, en sonda hakkında.
   */
  const SECTIONS = [
    { id: 'game', key: 'settings.game', icon: () => Icons.play },
    { id: 'java', key: 'settings.java', icon: () => Icons.cpu },
    { id: 'content', key: 'settings.content', icon: () => Icons.package },
    { id: 'account', key: 'settings.account', icon: () => Icons.user },
    { id: 'storage', key: 'settings.storage', icon: () => Icons.folder },
    { id: 'sync', key: 'settings.sync', icon: () => Icons.refresh },
    { id: 'appearance', key: 'settings.appearance', icon: () => Icons.palette },
    { id: 'language', key: 'settings.language', icon: () => Icons.language },
    { id: 'discord', key: 'settings.discord', icon: () => Icons.discord },
    { id: 'about', key: 'settings.about', icon: () => Icons.info },
  ];

  /** ParrotModL Discord sunucusu. */
  const DISCORD_INVITE = 'https://discord.gg/uSSPXrWBPw';

  let current = 'game';
  let openModal = null;
  let selectPane = null; // açık pencerenin bölme değiştirme işlevi

  async function open(section) {
    if (openModal) return;
    if (section) current = section;
    State.settings = await api.settings.get();
    State.appInfo = await api.app.info();

    const nav = el('div', { class: 'settings-nav' });
    const paneHead = el('div', { class: 'settings-pane-head' });
    const body = el('div', { class: 'settings-body' });
    const pane = el('div', { class: 'settings-pane' }, paneHead, body);

    nav.appendChild(el('div', { class: 'nav-title', text: T('settings.title') }));
    const buttons = {};
    for (const s of SECTIONS) {
      const b = el('button', {
        class: current === s.id ? 'active' : '',
        html: s.icon() + `<span>${window.UI.esc(T(s.key))}</span>`,
        'data-s': s.id,
        onClick: () => select(s.id),
      });
      buttons[s.id] = b;
      nav.appendChild(b);
    }

    const box = el('div', { class: 'modal settings-modal' }, nav, pane);
    const m = modal({
      bare: true,
      body: box,
      onClose: () => {
        openModal = null;
        selectPane = null;
      },
    });
    openModal = m;

    function select(id) {
      current = id;
      for (const [k, b] of Object.entries(buttons)) b.classList.toggle('active', k === id);
      paneHead.innerHTML = '';
      paneHead.appendChild(el('h2', { text: T('settings.' + id) }));
      paneHead.appendChild(el('button', { class: 'btn icon ghost', html: Icons.x, onClick: () => m.close() }));
      body.innerHTML = '';
      const fn = { appearance, game, java, content, sync, account, language, storage, discord, about }[id];
      Promise.resolve(fn(body)).catch((e) => {
        body.innerHTML = '';
        body.appendChild(el('div', { class: 'card', text: e.message, style: { color: 'var(--red)' } }));
      });
    }
    selectPane = select;
    select(current);
    return m;
  }

  async function save(patch, { silent = true } = {}) {
    const res = await api.settings.set(patch);
    State.settings = res.settings;
    applyTheme(State.settings);
    if (!silent) toast(T('common.saved'), 'ok', null, 1500);
    if (res.needsRestart) toast(T('settings.dataDirRestart'), 'info', null, 9000);
    return res;
  }

  // ---------------------------------------------------------------- görünüm
  function appearance(pane) {
    // ---- tema kartları
    const grid = el('div', { class: 'theme-grid' });
    const customCard = el('div', { style: { display: State.settings.theme === 'custom' ? '' : 'none' } });

    for (const th of window.UI.THEMES) {
      const [bg, surface, accentish] = th.preview;
      const card = el(
        'button',
        {
          class: 'theme-card' + (State.settings.theme === th.id ? ' sel' : ''),
          onClick: async () => {
            await save({ theme: th.id });
            // Özel tema seçimi arka plan kartının kilidini de değiştiriyor.
            reopen('appearance');
          },
        },
        el(
          'div',
          { class: 'theme-prev', style: { background: bg } },
          el('div', { class: 'p-side', style: { background: surface } }),
          el(
            'div',
            { class: 'p-main' },
            el('div', { class: 'p-line', style: { background: accentish, width: '70%' } }),
            el('div', { class: 'p-line', style: { background: surface, width: '90%' } }),
            el('div', { class: 'p-line', style: { background: surface, width: '50%' } })
          )
        ),
        el('div', { class: 'tc-lbl' }, el('b', { text: T('settings.theme.' + th.id) }), el('span', { text: T('settings.theme.' + th.id + 'Hint') }))
      );
      grid.appendChild(card);
    }

    pane.appendChild(
      el('div', { class: 'card' }, el('h3', { text: T('settings.theme') }), el('div', { class: 'sub', text: T('settings.themeHint') }), grid)
    );

    // ---- kayıtlı özel temalar
    /**
     * Özel temada yapılan renkler (ve varsa arka plan görseli) bir adla
     * saklanıyor; buradan tek tıkla geri seçilebiliyor. Başka bir temadayken
     * de seçilebilir — seçince tema Özel'e geçer.
     */
    const saved = Array.isArray(State.settings.savedThemes) ? State.settings.savedThemes : [];
    const savedGrid = el('div', { class: 'theme-grid' });
    for (const th of saved) {
      const c = th.colors || {};
      const bg = c['--bg'] || '#111';
      const surface = c['--surface'] || '#222';
      const accent = c['--accent'] || '#3b82f6';
      const active = State.settings.theme === 'custom' && State.settings.activeSavedTheme === th.id;
      const card = el(
        'div',
        {
          class: 'theme-card saved-theme' + (active ? ' sel' : ''),
          role: 'button',
          tabindex: '0',
          onClick: async () => {
            await save({
              theme: 'custom',
              customColors: { ...c },
              bgImage: th.bgImage || '',
              bgOpacity: th.bgOpacity || State.settings.bgOpacity || 20,
              activeSavedTheme: th.id,
            });
            toast(T('settings.savedThemeApplied', { name: th.name }), 'ok');
            reopen('appearance');
          },
        },
        el(
          'div',
          { class: 'theme-prev', style: { background: bg } },
          el('div', { class: 'p-side', style: { background: surface } }),
          el(
            'div',
            { class: 'p-main' },
            el('div', { class: 'p-line', style: { background: accent, width: '70%' } }),
            el('div', { class: 'p-line', style: { background: surface, width: '90%' } })
          )
        ),
        el(
          'div',
          { class: 'tc-lbl' },
          el('b', { text: th.name }),
          el('span', { text: th.bgImage ? T('settings.savedThemeWithBg') : T('settings.savedThemeColors') })
        ),
        el('button', {
          class: 'saved-theme-del',
          html: Icons.trash,
          title: T('common.delete'),
          onClick: async (ev) => {
            ev.stopPropagation();
            const ok = await confirmDialog({
              title: T('common.delete'),
              message: T('settings.savedThemeDelete', { name: th.name }),
              confirmText: T('common.delete'),
              danger: true,
            });
            if (!ok) return;
            const next = saved.filter((x) => x.id !== th.id);
            const patch = { savedThemes: next };
            if (State.settings.activeSavedTheme === th.id) patch.activeSavedTheme = '';
            await save(patch);
            reopen('appearance');
          },
        })
      );
      savedGrid.appendChild(card);
    }

    const saveCurrentBtn = el('button', {
      class: 'btn sm primary',
      html: Icons.save + `<span>${window.UI.esc(T('settings.saveCurrentTheme'))}</span>`,
      disabled: State.settings.theme !== 'custom',
      title: State.settings.theme !== 'custom' ? T('settings.saveThemeNeedsCustom') : '',
      onClick: async () => {
        const name = await promptDialog({
          title: T('settings.saveCurrentTheme'),
          label: T('common.name'),
          value: T('settings.myTheme') + ' ' + (saved.length + 1),
        });
        if (!name) return;
        const entry = {
          id: 't' + Date.now().toString(36),
          name: String(name).trim().slice(0, 40),
          colors: { ...(State.settings.customColors || {}) },
          bgImage: State.settings.bgImage || '',
          bgOpacity: State.settings.bgOpacity || 20,
        };
        await save({ savedThemes: [...saved, entry], activeSavedTheme: entry.id });
        toast(T('settings.themeSaved', { name: entry.name }), 'ok');
        reopen('appearance');
      },
    });

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.savedThemes') }),
        el('div', { class: 'sub', text: T('settings.savedThemesHint') }),
        saved.length ? savedGrid : el('div', { class: 'sub', style: { opacity: '0.8' }, text: T('settings.noSavedThemes') }),
        el('div', { style: { marginTop: '12px' } }, saveCurrentBtn)
      )
    );

    // ---- özel renkler (sadece custom temada)
    const colorGrid = el('div', { class: 'color-grid' });
    const cs = () => getComputedStyle(document.documentElement);
    const readVar = (name) => {
      const custom = State.settings.customColors && State.settings.customColors[name];
      if (custom) return custom;
      const base = rgbToHex(cs().getPropertyValue('--bg').trim());
      const over = name === '--border' ? rgbToHex(cs().getPropertyValue('--surface').trim(), base) || base : base;
      return rgbToHex(cs().getPropertyValue(name).trim(), over);
    };

    for (const [name, label] of window.UI.COLOR_VARS) {
      colorGrid.appendChild(
        el(
          'div',
          { class: 'color-row' },
          el('input', {
            type: 'color',
            'data-var': name,
            value: readVar(name) || '#000000',
            onInput: async (e) => {
              const next = Object.assign({}, State.settings.customColors || {});
              next[name] = e.target.value;
              await save({ customColors: next, activeSavedTheme: '' });
            },
          }),
          el('span', { text: label })
        )
      );
    }
    customCard.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.customColors') }),
        el('div', { class: 'sub', text: T('settings.customColorsHint') }),
        colorGrid,
        el('button', {
          class: 'btn sm ghost',
          style: { marginTop: '12px' },
          html: Icons.refresh + `<span>${window.UI.esc(T('settings.resetColors'))}</span>`,
          onClick: async () => {
            await save({ customColors: {}, activeSavedTheme: '' });
            reopen();
          },
        })
      )
    );
    // ---- renk araçları: tek renkten palet üret / hazır temadan çek
    /**
     * Renk seçici bırakıldığı an (change) paleti uyguluyor ve üstteki renk
     * kutuları yerinde tazeleniyor; pencereyi kapatıp açmaya gerek yok.
     */
    const applyPalette = async (hex) => {
      const next = Object.assign({}, State.settings.customColors || {}, window.UI.paletteFrom(hex));
      await save({ customColors: next, activeSavedTheme: '' });
      for (const [name] of window.UI.COLOR_VARS) {
        const input = colorGrid.querySelector(`input[data-var="${name}"]`);
        if (input && next[name]) input.value = next[name];
      }
    };
    const baseColorInput = el('input', {
      type: 'color',
      value: readVar('--accent') || '#3b82f6',
      onChange: (e) => applyPalette(e.target.value),
    });

    customCard.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.paletteTitle') }),
        el('div', { class: 'sub', text: T('settings.paletteHint') }),
        el(
          'div',
          { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
          el('label', { class: 'color-row', style: { cursor: 'pointer' } }, baseColorInput, el('span', { text: T('settings.paletteBase') })),
          el('button', {
            class: 'btn sm',
            html: Icons.palette + `<span>${window.UI.esc(T('settings.pullFromTheme'))}</span>`,
            onClick: () => pullFromTheme(),
          })
        )
      )
    );

    pane.appendChild(customCard);

    // ---- arayüz ölçeği
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.uiScale') }),
        el('div', { class: 'sub', text: T('settings.uiScaleHint') }),
        sliderRow({
          min: 70,
          max: 150,
          step: 5,
          value: State.settings.uiScale || 100,
          format: (v) => v + '%',
          onInput: (v) => (document.documentElement.style.zoom = v === 100 ? '' : String(v / 100)),
          onChange: (v) => save({ uiScale: v }),
        })
      )
    );

    // ---- arka plan görseli
    const bgInput = el('input', { class: 'input', placeholder: T('settings.bgImagePh'), value: State.settings.bgImage || '' });
    /* Seçilen görselin küçük önizlemesi. */
    const bgPreview = el('div', { class: 'bg-preview' });
    const paintBgPreview = (src) => {
      bgPreview.innerHTML = '';
      if (!src) {
        bgPreview.classList.remove('has');
        bgPreview.appendChild(el('span', { text: T('settings.bgNone') }));
        return;
      }
      bgPreview.classList.add('has');
      bgPreview.appendChild(el('img', { src: toBgUrl(src), alt: '' }));
    };
    paintBgPreview(State.settings.bgImage);
    /**
     * Arka plan görseli yalnız Özel temada seçilebiliyor; diğer temalar kendi
     * tasarımlarıyla kalıyor. Kart o yüzden kilitli görünüyor.
     */
    const bgLocked = State.settings.theme !== 'custom';
    pane.appendChild(
      el(
        'div',
        { class: 'card' + (bgLocked ? ' locked' : '') },
        el('h3', { text: T('settings.bgImage') }),
        el('div', { class: 'sub', text: bgLocked ? T('settings.bgOnlyCustom') : T('settings.bgImageHint') }),
        bgPreview,
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          bgInput,
          el('button', {
            class: 'btn',
            html: Icons.folder,
            title: T('common.browse'),
            onClick: async () => {
              const f = await api.settings.pickImage();
              if (!f) return;
              bgInput.value = f;
              paintBgPreview(f);
              await save({ bgImage: f });
            },
          }),
          el('button', {
            class: 'btn',
            text: T('common.apply'),
            onClick: () => {
              paintBgPreview(bgInput.value.trim());
              save({ bgImage: bgInput.value.trim() });
            },
          }),
          el('button', {
            class: 'btn ghost',
            text: T('common.clear'),
            onClick: () => {
              bgInput.value = '';
              paintBgPreview('');
              save({ bgImage: '' });
            },
          })
        ),
        el(
          'div',
          { style: { marginTop: '12px' } },
          el('div', { class: 'field' }, el('label', { text: T('settings.bgOpacity') })),
          sliderRow({
            min: 5,
            max: 60,
            step: 5,
            value: State.settings.bgOpacity || 20,
            format: (v) => v + '%',
            onChange: (v) => save({ bgOpacity: v }),
          })
        )
      )
    );

    // ---- tema dışa/içe aktarma
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.themeExport') }),
        el('div', { class: 'sub', text: T('settings.themeExportHint') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', {
            class: 'btn sm',
            html: Icons.themeExport + `<span>${window.UI.esc(T('settings.themeExport'))}</span>`,
            onClick: async () => {
              try {
                const r = await api.settings.exportTheme();
                if (r) toast(T('settings.themeExported'), 'ok');
              } catch (e) {
                toast(e.message, 'err');
              }
            },
          }),
          el('button', {
            class: 'btn sm',
            html: Icons.themeImport + `<span>${window.UI.esc(T('settings.themeImport'))}</span>`,
            onClick: async () => {
              try {
                const s = await api.settings.importTheme();
                if (!s) return;
                State.settings = s;
                applyTheme(s);
                toast(T('settings.themeImported'), 'ok');
                reopen('appearance');
              } catch (e) {
                toast(e.message === 'BAD_THEME' ? T('settings.themeBadFile') : e.message, 'err');
              }
            },
          })
        )
      )
    );

    // ---- performans
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.performance') }),
        el('div', { class: 'sub', text: T('settings.perfHint') }),
        toggleRow(T('settings.lowSpec'), T('settings.lowSpecHint'), State.settings.lowSpec, (v) =>
          save({ lowSpec: v })
        ),
        toggleRow(T('settings.animations'), T('settings.animationsHint'), State.settings.animations !== false, (v) =>
          save({ animations: v })
        ),
        toggleRow(T('settings.blur'), T('settings.blurHint'), State.settings.blurEffects !== false, (v) =>
          save({ blurEffects: v })
        ),
        toggleRow(T('settings.shadows'), T('settings.shadowsHint'), State.settings.shadows !== false, (v) =>
          save({ shadows: v })
        ),
        toggleRow(T('settings.gradients'), T('settings.gradientsHint'), State.settings.gradients !== false, (v) =>
          save({ gradients: v })
        ),
        toggleRow(T('settings.compact'), T('settings.compactHint'), State.settings.compactCards, (v) =>
          save({ compactCards: v })
        )
      )
    );
  }

  /** Hazır bir temanın renklerini özel temaya kopyalar. */
  function pullFromTheme() {
    const list = el('div', { class: 'theme-grid' });
    for (const t of window.UI.THEMES) {
      if (t.id === 'custom') continue;
      list.appendChild(
        el(
          'button',
          {
            class: 'theme-card',
            onClick: async () => {
              m.close();
              const next = Object.assign({}, State.settings.customColors || {}, window.UI.readThemeVars(t.id));
              await save({ customColors: next, activeSavedTheme: '' });
              reopen('appearance');
              toast(T('settings.colorsPulled', { name: T('settings.theme.' + t.id) }), 'ok');
            },
          },
          el(
            'div',
            { class: 'theme-prev', style: { background: t.preview[0] } },
            el('div', { class: 'p-side', style: { background: t.preview[1] } }),
            el(
              'div',
              { class: 'p-main' },
              el('div', { class: 'p-line', style: { background: t.preview[2], width: '70%' } }),
              el('div', { class: 'p-line', style: { background: t.preview[1], width: '90%' } })
            )
          ),
          el('div', { class: 'tc-lbl' }, el('b', { text: T('settings.theme.' + t.id) }))
        )
      );
    }
    const m = modal({ title: T('settings.pullFromTheme'), subtitle: T('settings.pullFromThemeHint'), body: list, width: 'md' });
  }

  /**
   * Ortak çevirici kullanılıyor: yarı saydam değerler (kenar renkleri gibi)
   * zeminin üzerine harmanlanıp gerçekte görünen renge çevriliyor. Yerel kopya
   * alfayı atıyor, kenarlar bembeyaz görünüyordu.
   */
  function rgbToHex(v, over) {
    return window.UI.rgbToHex(v, over);
  }

  // ---------------------------------------------------------------- oyun
  function game(pane) {
    const total = State.appInfo.totalMemoryMb || 8192;
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.memory') }),
        el('div', { class: 'sub', text: T('settings.memoryHint') }),
        sliderRow({
          min: 1024,
          max: Math.max(4096, Math.min(total - 1024, 32768)),
          step: 512,
          value: State.settings.memoryMb,
          format: (v) => (v / 1024).toFixed(1) + ' GB',
          onChange: (v) => save({ memoryMb: v }),
        })
      )
    );

    const w = el('input', { class: 'input', type: 'number', value: State.settings.width });
    const h = el('input', { class: 'input', type: 'number', value: State.settings.height });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.resolution') }),
        el('div', { class: 'sub', text: T('settings.resolutionHint') }),
        el(
          'div',
          { class: 'grid-2' },
          el('div', { class: 'field' }, el('label', { text: T('common.width') }), w),
          el('div', { class: 'field' }, el('label', { text: T('common.height') }), h)
        ),
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } },
          el('button', {
            class: 'btn sm primary',
            text: T('common.save'),
            onClick: () => save({ width: Number(w.value) || 1280, height: Number(h.value) || 720 }, { silent: false }),
          })
        ),
        toggleRow(T('settings.fullscreen'), T('settings.fullscreenHint'), State.settings.fullscreen, (v) =>
          save({ fullscreen: v })
        )
      )
    );

    const jvm = el('textarea', { class: 'input', rows: 3, value: State.settings.jvmArgs || '' });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.jvmArgs') }),
        el('div', { class: 'sub', text: T('settings.jvmArgsHint') }),
        jvm,
        el(
          'div',
          { style: { display: 'flex', gap: '8px', marginTop: '10px', justifyContent: 'flex-end' } },
          el('button', {
            class: 'btn sm ghost',
            text: T('settings.jvmReset'),
            onClick: () => {
              jvm.value = '-XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 -XX:MaxGCPauseMillis=50';
              save({ jvmArgs: jvm.value }, { silent: false });
            },
          }),
          el('button', { class: 'btn sm primary', text: T('common.save'), onClick: () => save({ jvmArgs: jvm.value }, { silent: false }) })
        )
      )
    );

    const after = el(
      'select',
      { class: 'select', onChange: (e) => save({ afterLaunch: e.target.value }) },
      ...[
        ['minimize', T('settings.afterLaunch.minimize')],
        ['keep', T('settings.afterLaunch.keep')],
        ['close', T('settings.afterLaunch.hide')],
      ].map(([v, label]) => el('option', { value: v, text: label, selected: State.settings.afterLaunch === v }))
    );
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.afterLaunch') }),
        el('div', { class: 'sub', text: T('settings.afterLaunchHint') }),
        after,
        el('div', { style: { marginTop: '6px' } }),
        toggleRow(T('settings.showConsole'), T('settings.showConsoleHint'), State.settings.showConsole, (v) =>
          save({ showConsole: v })
        ),
        toggleRow(T('settings.closeToTray'), T('settings.closeToTrayHint'), State.settings.closeToTray, (v) =>
          save({ closeToTray: v })
        )
      )
    );
  }

  // ---------------------------------------------------------------- java
  async function java(pane) {
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.javaTitle') }),
        el('div', { class: 'sub', text: T('settings.javaHint') }),
        toggleRow(T('settings.autoJava'), T('settings.autoJavaHint'), State.settings.autoJava !== false, (v) =>
          save({ autoJava: v })
        )
      )
    );

    const pathInput = el('input', { class: 'input', value: State.settings.javaPath || '', placeholder: T('settings.javaPathPh') });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.javaPath') }),
        el('div', { class: 'sub', text: T((State.appInfo || {}).platform === 'linux' ? 'settings.javaPathHintLinux' : 'settings.javaPathHint') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          pathInput,
          el('button', {
            class: 'btn',
            html: Icons.folder,
            title: T('common.browse'),
            onClick: async () => {
              const p = (State.appInfo || {}).platform === 'linux' ? await api.settings.pickFile('java') : await api.settings.pickFile('java.exe', [{ name: 'Java', extensions: ['exe', ''] }]);
              if (p) {
                pathInput.value = p;
                save({ javaPath: p }, { silent: false });
              }
            },
          }),
          el('button', { class: 'btn primary', text: T('common.save'), onClick: () => save({ javaPath: pathInput.value.trim() }, { silent: false }) })
        )
      )
    );

    const listCard = el('div', { class: 'card' }, el('h3', { text: T('settings.javaFound') }), spinnerBlock(T('settings.javaScanning')));
    pane.appendChild(listCard);

    try {
      const found = await api.java.scan();
      listCard.innerHTML = '';
      listCard.appendChild(el('h3', { text: `${T('settings.javaFound')} (${found.length})` }));
      listCard.appendChild(el('div', { class: 'sub', text: T('settings.javaFoundHint') }));
      if (!found.length) {
        listCard.appendChild(el('div', { style: { color: 'var(--text-3)', fontSize: '13px' }, text: T('settings.javaNone') }));
      }
      const rows = el('div', { class: 'row-list' });
      for (const j of found) {
        rows.appendChild(
          el(
            'div',
            { class: 'row-item' },
            el('div', { class: 'ph', html: Icons.cpu }),
            el('div', { class: 'info' }, el('div', { class: 'nm', text: 'Java ' + j.major }), el('div', { class: 'sub', text: j.path })),
            el('button', {
              class: 'btn sm',
              text: T('settings.javaUse'),
              onClick: () => {
                pathInput.value = j.path;
                save({ javaPath: j.path }, { silent: false });
              },
            })
          )
        );
      }
      listCard.appendChild(rows);

      const dl = el(
        'div',
        { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' } },
        el('span', { text: T('settings.javaDownload'), style: { fontSize: '12.5px', color: 'var(--text-3)' } })
      );
      for (const major of [8, 17, 21]) {
        dl.appendChild(
          el('button', {
            class: 'btn sm',
            text: `Java ${major}`,
            onClick: async (e) => {
              const b = e.currentTarget;
              b.disabled = true;
              const off = api.on('java:progress', (p) => (b.textContent = `${p.percent || 0}%`));
              try {
                const v = await api.java.install(major);
                toast(T('settings.javaInstalled', { v: v.major }), 'ok');
                reopen('java');
              } catch (err) {
                toast(err.message, 'err');
                b.disabled = false;
                b.textContent = `Java ${major}`;
              } finally {
                off();
              }
            },
          })
        );
      }
      listCard.appendChild(dl);
    } catch (e) {
      listCard.innerHTML = '';
      listCard.appendChild(el('div', { text: e.message, style: { color: 'var(--red)' } }));
    }
  }

  // ---------------------------------------------------------------- içerik
  function content(pane) {
    const provider = el(
      'select',
      { class: 'select', onChange: (e) => save({ defaultProvider: e.target.value }) },
      ...['both', 'modrinth', 'curseforge'].map((v) =>
        el('option', { value: v, text: T('settings.provider.' + v), selected: State.settings.defaultProvider === v })
      )
    );
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.provider') }),
        el('div', { class: 'sub', text: T('settings.providerHint') }),
        provider,
        el('div', { style: { marginTop: '6px' } }),
        toggleRow(T('settings.snapshots'), T('settings.snapshotsHint'), State.settings.showSnapshots, (v) =>
          save({ showSnapshots: v })
        ),
        toggleRow(T('settings.autoUpdateCheck'), T('settings.autoUpdateCheckHint'), State.settings.autoUpdateCheck, (v) =>
          save({ autoUpdateCheck: v })
        )
      )
    );

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.concurrency') }),
        el('div', { class: 'sub', text: T('settings.concurrencyHint') }),
        sliderRow({
          min: 2,
          max: 16,
          step: 1,
          value: State.settings.downloadConcurrency,
          format: (v) => v + ' ' + T('settings.concurrencyUnit'),
          onChange: (v) => save({ downloadConcurrency: v }),
        })
      )
    );

    const cfKey = el('input', { class: 'input', type: 'password', value: State.settings.curseforgeKey || '', placeholder: T('settings.cfKeyPh') });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.cfKey') }),
        el('div', { class: 'sub', text: T('settings.cfKeyHint') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          cfKey,
          el('button', { class: 'btn primary', text: T('common.save'), onClick: () => save({ curseforgeKey: cfKey.value.trim() }, { silent: false }) })
        ),
        el('button', {
          class: 'btn sm ghost',
          style: { marginTop: '10px' },
          html: Icons.external + `<span>${window.UI.esc(T('settings.cfKeyGet'))}</span>`,
          onClick: () => api.app.openExternal('https://console.curseforge.com/'),
        })
      )
    );
  }

  // ---------------------------------------------------------------- hesap
  async function account(pane) {
    const accounts = await api.accounts.list();
    const card = el('div', { class: 'card' }, el('h3', { text: T('settings.accounts') }), el('div', { class: 'sub', text: T('settings.accountsHint') }));
    const rows = el('div', { class: 'row-list' });
    for (const a of accounts) {
      rows.appendChild(
        el(
          'div',
          { class: 'row-item' },
          a.avatar ? el('img', { src: a.avatar, alt: '' }) : el('div', { class: 'ph', html: Icons.user }),
          el(
            'div',
            { class: 'info' },
            el('div', { class: 'nm', text: a.name }),
            el('div', { class: 'sub', text: a.type === 'microsoft' ? T('account.microsoft') : T('account.offline') })
          ),
          a.active ? el('span', { class: 'chip green', text: T('account.active') }) : null,
          !a.active
            ? el('button', {
                class: 'btn sm',
                text: T('account.select'),
                onClick: async () => {
                  await api.accounts.setActive(a.id);
                  await window.UI.loadAccounts();
                  reopen('account');
                },
              })
            : null,
          el('button', {
            class: 'btn icon sm ghost',
            html: Icons.trash,
            title: T('common.remove'),
            onClick: async () => {
              const ok = await confirmDialog({
                title: T('common.remove'),
                message: T('account.removeConfirm', { name: a.name }),
                confirmText: T('common.remove'),
                danger: true,
              });
              if (!ok) return;
              await api.accounts.remove(a.id);
              await window.UI.loadAccounts();
              reopen('account');
            },
          })
        )
      );
    }
    card.appendChild(rows);
    card.appendChild(
      el(
        'div',
        { style: { marginTop: '12px' } },
        el('button', {
          class: 'btn primary',
          html: Icons.plus + `<span>${window.UI.esc(T('account.add'))}</span>`,
          onClick: () => {
            if (openModal) openModal.close();
            window.Views.accounts.open();
          },
        })
      )
    );
    pane.appendChild(card);

    const clientId = el('input', { class: 'input', value: State.settings.msClientId || '', placeholder: '00000000-0000-0000-0000-000000000000' });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.msSetup') }),
        el('div', { class: 'sub', text: T('settings.msSetupHint') }),
        el('div', { class: 'field' }, el('label', { text: T('settings.msClientId') }), clientId),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
          el('button', { class: 'btn sm primary', text: T('common.save'), onClick: () => save({ msClientId: clientId.value.trim() }, { silent: false }) }),
          el('button', {
            class: 'btn sm ghost',
            html: Icons.external + `<span>${window.UI.esc(T('settings.msAzure'))}</span>`,
            onClick: () => api.app.openExternal('https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'),
          }),
          el('button', {
            class: 'btn sm ghost',
            html: Icons.shield + `<span>${window.UI.esc(T('settings.msReview'))}</span>`,
            onClick: () => api.app.openExternal('https://aka.ms/mce-reviewappid'),
          })
        )
      )
    );
  }

  // ---------------------------------------------------------------- dil
  function language(pane) {
    const list = el('div', { class: 'lang-list' });
    for (const l of window.I18N.LANGS) {
      const sel = (State.settings.language || 'en') === l.code;
      list.appendChild(
        el(
          'button',
          {
            class: 'lang-row' + (sel ? ' sel' : ''),
            onClick: async () => {
              await save({ language: l.code });
              window.UI.refreshRoute();
              reopen('language');
            },
          },
          el('span', { class: 'flag', text: l.code.toUpperCase() }),
          el('span', { class: 'lr-body' }, el('b', { text: l.native }), el('span', { text: l.name })),
          sel ? el('span', { class: 'tick', html: Icons.check }) : null
        )
      );
    }
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.languageTitle') }),
        el('div', { class: 'sub', text: T('settings.languageHint') }),
        list
      )
    );
  }

  // ---------------------------------------------------------------- depolama
  function storage(pane) {
    const dir = el('input', { class: 'input', value: State.settings.dataDir || State.appInfo.dataDir, readonly: true });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.dataDir') }),
        el('div', { class: 'sub', text: T('settings.dataDirHint') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px' } },
          dir,
          el('button', {
            class: 'btn',
            text: T('settings.dataDirChange'),
            onClick: async () => {
              const p = await api.settings.pickFolder(T('settings.dataDir'));
              if (!p) return;
              const ok = await confirmDialog({
                title: T('settings.dataDirChange'),
                message: T('settings.dataDirConfirm'),
                confirmText: T('settings.dataDirChange'),
              });
              if (!ok) return;
              dir.value = p;
              await save({ dataDir: p });
            },
          }),
          el('button', {
            class: 'btn icon',
            html: Icons.folder,
            title: T('common.openFolder'),
            onClick: () => api.app.openPath(State.settings.dataDir || State.appInfo.dataDir),
          })
        )
      )
    );

    const usageBody = el('div', { style: { fontSize: '13px', color: 'var(--text-3)' } });
    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.usage') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' } },
          el('button', {
            class: 'btn sm',
            html: Icons.refresh + `<span>${window.UI.esc(T('settings.usageScan'))}</span>`,
            onClick: async (e) => {
              e.currentTarget.disabled = true;
              usageBody.innerHTML = '';
              usageBody.appendChild(spinnerBlock());
              try {
                const u = await api.app.diskUsage();
                usageBody.innerHTML = '';
                const dl = el('dl', { class: 'kv' });
                for (const [k, v] of Object.entries(u)) {
                  dl.appendChild(el('dt', { text: k }));
                  dl.appendChild(el('dd', { text: fmtBytes(v) }));
                }
                usageBody.appendChild(dl);
              } catch (err) {
                usageBody.textContent = err.message;
              } finally {
                e.currentTarget.disabled = false;
              }
            },
          })
        ),
        usageBody
      )
    );

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.reset') }),
        el('div', { class: 'sub', text: T('settings.resetHint') }),
        el('button', {
          class: 'btn danger',
          html: Icons.refresh + `<span>${window.UI.esc(T('settings.resetBtn'))}</span>`,
          onClick: async () => {
            const ok = await confirmDialog({
              title: T('settings.reset'),
              message: T('settings.resetConfirm'),
              confirmText: T('settings.resetBtn'),
              danger: true,
            });
            if (!ok) return;
            State.settings = await api.settings.reset();
            applyTheme(State.settings);
            toast(T('settings.resetDone'), 'ok');
            reopen('storage');
          },
        })
      )
    );
  }

  // ---------------------------------------------------------------- hakkında
  // ------------------------------------------------------------------ senkronize
  /** Senkronize edilebilir ayarlar; anahtar adları arka uçla ortak. */
  const SYNC_KEYS = [
    { id: 'gameOptions', key: 'sync.gameOptions', hint: 'sync.gameOptionsHint' },
    { id: 'servers', key: 'sync.servers', hint: 'sync.serversHint' },
    { id: 'resourcePacks', key: 'sync.resourcePacks', hint: 'sync.resourcePacksHint' },
    { id: 'commandHistory', key: 'sync.commandHistory', hint: 'sync.commandHistoryHint' },
    { id: 'hotbars', key: 'sync.hotbars', hint: 'sync.hotbarsHint' },
  ];

  async function sync(pane) {
    await window.UI.loadProfiles();
    const cfg = Object.assign({ source: '', gameOptions: false, servers: false, resourcePacks: false, commandHistory: false, hotbars: false }, State.settings.sync || {});

    const saveCfg = (patch) => {
      Object.assign(cfg, patch);
      return save({ sync: { ...cfg } });
    };

    // ---- kaynak profil
    const sourceSel = el(
      'select',
      { class: 'select', onChange: (e) => saveCfg({ source: e.target.value }) },
      el('option', { value: '', text: T('sync.pickSource'), selected: !cfg.source }),
      ...State.profiles.map((p) =>
        el('option', { value: p.id, text: `${p.name} — ${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}`, selected: cfg.source === p.id })
      )
    );

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('sync.source') }),
        el('div', { class: 'sub', text: T('sync.sourceHint') }),
        sourceSel
      )
    );

    // ---- neler taşınacak
    const card = el('div', { class: 'card' }, el('h3', { text: T('sync.whatTitle') }), el('div', { class: 'sub', text: T('sync.whatHint') }));
    for (const k of SYNC_KEYS) {
      card.appendChild(toggleRow(T(k.key), T(k.hint), !!cfg[k.id], (v) => saveCfg({ [k.id]: v })));
    }
    pane.appendChild(card);

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('sync.howTitle') }),
        el('div', { class: 'sub', text: T('sync.howHint') })
      )
    );
  }

  // ---------------------------------------------------------------- discord
  async function discord(pane) {
    let status = { connected: false, enabled: true };
    try {
      status = await api.discord.status();
    } catch {}

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.discordRpc') }),
        el('div', { class: 'sub', text: T('settings.discordRpcHint') }),
        toggleRow(T('settings.discordEnable'), T('settings.discordEnableHint'), State.settings.discordRpc !== false, async (v) => {
          await save({ discordRpc: v });
          reopen('discord');
        }),
        toggleRow(
          T('settings.discordShowProfile'),
          T('settings.discordShowProfileHint'),
          State.settings.discordShowProfile !== false,
          (v) => save({ discordShowProfile: v })
        ),
        el('div', {
          class: 'sub',
          style: { marginTop: '10px' },
          text:
            State.settings.discordRpc === false
              ? T('settings.discordOff')
              : status.connected
              ? T('settings.discordConnected')
              : T('settings.discordNotFound'),
        })
      )
    );

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.discordServer') }),
        el('div', { class: 'sub', text: T('settings.discordServerHint') }),
        el('button', {
          class: 'btn primary sm',
          html: Icons.discord + `<span>${window.UI.esc(T('settings.discordJoin'))}</span>`,
          onClick: () => api.app.openExternal(DISCORD_INVITE),
        })
      )
    );
  }

  function about(pane) {
    const i = State.appInfo;
    pane.appendChild(
      el(
        'div',
        { class: 'card', style: { textAlign: 'center', padding: '26px' } },
        el('img', { src: 'assets/logo.png', style: { width: '64px', height: '64px', borderRadius: '18px', margin: '0 auto 12px' }, alt: '' }),
        el('h3', { text: 'ParrotModL', style: { fontSize: '19px' } }),
        el('div', { class: 'sub', text: T('settings.version') + ' ' + i.version }),
        el('p', { style: { color: 'var(--text-2)', fontSize: '13px', maxWidth: '420px', margin: '0 auto' }, text: T('settings.aboutText') }),
        el('button', {
          class: 'btn primary sm',
          style: { marginTop: '14px' },
          html: Icons.discord + `<span>${window.UI.esc(T('settings.discordJoin'))}</span>`,
          onClick: () => api.app.openExternal(DISCORD_INVITE),
        })
      )
    );

    const dl = el('dl', { class: 'kv' });
    const add = (k, v) => {
      dl.appendChild(el('dt', { text: k }));
      dl.appendChild(el('dd', { text: String(v) }));
    };
    add(T('settings.version'), i.version);
    add('Electron', i.electron);
    add('Node.js', i.node);
    add('Platform', i.platform + ' / ' + i.arch);
    add(T('settings.systemMemory'), ((i.totalMemoryMb || 0) / 1024).toFixed(1) + ' GB');
    add(T('settings.dataDir'), i.dataDir);
    pane.appendChild(el('div', { class: 'card' }, el('h3', { text: T('settings.systemInfo') }), dl));

    pane.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('settings.links') }),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', { class: 'btn sm', html: Icons.external + '<span>Modrinth</span>', onClick: () => api.app.openExternal('https://modrinth.com') }),
          el('button', {
            class: 'btn sm',
            html: Icons.external + '<span>CurseForge</span>',
            onClick: () => api.app.openExternal('https://www.curseforge.com/minecraft'),
          }),
          el('button', {
            class: 'btn sm',
            html: Icons.folder + `<span>${window.UI.esc(T('settings.logFolder'))}</span>`,
            onClick: () => api.app.openPath(i.logsDir),
          })
        )
      )
    );
  }

  /**
   * Bölmeyi yerinde tazeler. Eskiden pencereyi kapatıp yeniden açıyordu;
   * her küçük değişiklikte ayarlar göz kırpıyor, bazen üst üste açılıyordu.
   */
  /** Yerel dosya yolunu <img> ile gösterilebilir hâle getirir. */
  function toBgUrl(src) {
    const v = String(src || '').trim();
    if (!v) return '';
    if (/^(https?:|data:|pml:|assets\/)/i.test(v)) return v;
    return 'file:///' + v.replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function reopen(section) {
    if (openModal && selectPane) {
      selectPane(section || current);
      return;
    }
    if (openModal) openModal.close();
    openModal = null;
    open(section || current);
  }

  window.Views.settings = { open };
})();
