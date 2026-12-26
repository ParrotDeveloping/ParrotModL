/* Sunucular — yerel Minecraft sunucusu oluşturma, konsol, ayarlar, dışarıdan erişim */
(function () {
  const { el, T, toast, modal, confirmDialog, emptyState, spinnerBlock, toggleRow, sliderRow, esc } = window.UI;
  const api = window.api;

  const TYPES = [
    { id: 'paper', label: 'Paper', color: '#5b8def', loader: false },
    { id: 'vanilla', label: 'Vanilla', color: '#8b93a7', loader: false },
    { id: 'fabric', label: 'Fabric', color: '#d4b483', loader: true },
    { id: 'forge', label: 'Forge', color: '#9aa7c7', loader: true },
    { id: 'neoforge', label: 'NeoForge', color: '#f07a3f', loader: true },
  ];
  const typeOf = (id) => TYPES.find((t) => t.id === id) || TYPES[0];
  const gb = (mb) => (mb / 1024).toFixed(mb % 1024 ? 1 : 0) + ' GB';

  /** Ana süreçten gelen olayları açık sayfaya iletir. */
  const listeners = new Set();
  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    api.servers.onEvent((ev) => listeners.forEach((fn) => fn(ev)));
  }
  function listen(fn) {
    wire();
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function statusPill(s) {
    const st = s.status;
    const label =
      st === 'installing'
        ? T('srv.st.installing', { p: (s.install && s.install.percent) || 0 })
        : st === 'running' && s.players.length
          ? T('srv.st.runningN', { n: s.players.length })
          : T('srv.st.' + st);
    return el('span', { class: 'srv-pill ' + st }, el('i'), label);
  }

  function typeBadge(type, size = '') {
    const t = typeOf(type);
    return el('div', { class: 'srv-badge ' + size, style: { '--c': t.color }, text: t.label[0] });
  }

  function metaLine(s) {
    const t = typeOf(s.type);
    const lv = s.loaderVersion && t.loader ? ' · ' + s.loaderVersion.replace(s.mcVersion + '-', '') : '';
    return `${t.label} ${s.mcVersion}${lv} · ${gb(s.ram)} · ${T('srv.port')} ${s.port}`;
  }

  /** Büyük yeşil Başlat / kırmızı Durdur düğmesi (Aternos'taki gibi). */
  function startStopButton(s, size = '') {
    const running = ['running', 'starting'].includes(s.status);
    if (s.status === 'stopping') {
      return el('button', {
        class: 'btn danger atr-start ' + size,
        html: Icons.x + `<span>${esc(T('srv.kill'))}</span>`,
        onClick: (e) => {
          e.stopPropagation();
          api.servers.stop(s.id, true);
        },
      });
    }
    return el('button', {
      class: 'btn atr-start ' + size + (running ? ' danger' : ' go'),
      disabled: !running && s.status !== 'stopped',
      html: (running ? Icons.stop : Icons.play) + `<span>${esc(running ? T('srv.stop') : T('srv.start'))}</span>`,
      onClick: async (e) => {
        e.stopPropagation();
        try {
          if (running) await api.servers.stop(s.id);
          else await api.servers.start(s.id);
        } catch (err) {
          toast(err.message, 'err');
        }
      },
    });
  }

  /** Üç nokta / sağ tık menüsü. */
  function serverMenu(e, s) {
    const pt = window.UI.pointerXY(e);
    const running = ['running', 'starting', 'stopping'].includes(s.status);
    window.UI.contextMenu(pt.x, pt.y, [
      { label: T('srv.menu.open'), icon: Icons.terminal, onClick: () => window.UI.go('server', s.id) },
      {
        label: T('srv.menu.settings'),
        icon: Icons.settings,
        onClick: () => {
          detailTab = 'settings';
          window.UI.go('server', s.id);
        },
      },
      {
        label: T('common.rename'),
        icon: Icons.edit,
        onClick: async () => {
          const name = await window.UI.promptDialog({ title: T('common.rename'), label: T('common.name'), value: s.name });
          if (!name) return;
          try {
            await api.servers.update(s.id, { name });
            window.UI.refreshRoute();
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      },
      { label: T('srv.folder'), icon: Icons.folder, onClick: () => api.servers.openFolder(s.id) },
      {
        label: T('srv.menu.reinstall'),
        icon: Icons.refresh,
        onClick: async () => {
          if (running) return toast(T('srv.menu.stopFirst'), 'err');
          const ok = await confirmDialog({ title: T('srv.menu.reinstall'), message: T('srv.menu.reinstallConfirm'), confirmText: T('srv.menu.reinstall') });
          if (ok) api.servers.reinstall(s.id);
        },
      },
      '-',
      {
        label: T('srv.delete'),
        icon: Icons.trash,
        danger: true,
        onClick: async () => {
          if (running) return toast(T('srv.menu.stopFirst'), 'err');
          const ok = await confirmDialog({
            title: T('srv.delete'),
            message: T('srv.deleteConfirm', { name: s.name }),
            confirmText: T('common.delete'),
            danger: true,
          });
          if (!ok) return;
          try {
            await api.servers.remove(s.id);
            toast(T('srv.deleted'), 'ok');
            if (window.State.route === 'server') window.UI.go('servers', null, { replace: true });
            else window.UI.refreshRoute();
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      },
    ]);
  }

  // ================================================================ liste
  async function renderList(host) {
    host.appendChild(
      el(
        'div',
        { class: 'page-head bare' },
        el(
          'div',
          { class: 'head-actions' },
          el('button', {
            class: 'btn primary',
            html: Icons.plus + `<span>${esc(T('srv.new'))}</span>`,
            onClick: () => openCreate(),
          })
        )
      )
    );
    const grid = el('div', { class: 'srv-grid' });
    host.appendChild(grid);
    let list = await api.servers.list();

    function card(s) {
      const running = s.status === 'running' || s.status === 'starting' || s.status === 'stopping';
      const actBtn = startStopButton(s, 'sm');
      const dots = el('button', {
        class: 'btn icon ghost',
        html: Icons.dots,
        title: T('common.more'),
        onClick: (e) => {
          e.stopPropagation();
          serverMenu(e, s);
        },
      });
      const c = el(
        'div',
        { class: 'srv-card atr-card st-' + s.status, 'data-id': s.id, onClick: () => window.UI.go('server', s.id) },
        el('div', { class: 'atr-strip' }),
        el(
          'div',
          { class: 'atr-card-top' },
          typeBadge(s.type),
          el('div', { class: 'srv-body' }, el('b', { text: s.name }), el('small', { text: metaLine(s) })),
          dots
        ),
        el(
          'div',
          { class: 'atr-card-bottom' },
          statusPill(s),
          el('span', { class: 'atr-players', html: Icons.user + `<span>${s.players.length}/${s.maxPlayers || 20}</span>` }),
          el('span', { style: { flex: '1' } }),
          actBtn
        )
      );
      c.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        serverMenu(e, s);
      });
      if (running) c.classList.add('on');
      return c;
    }
    function paint() {
      grid.innerHTML = '';
      if (!list.length) {
        grid.appendChild(
          emptyState(
            Icons.server,
            T('srv.empty'),
            T('srv.emptyHint'),
            el('button', { class: 'btn primary', html: Icons.plus + `<span>${esc(T('srv.new'))}</span>`, onClick: () => openCreate() })
          )
        );
        return;
      }
      for (const s of list) grid.appendChild(card(s));
    }
    paint();
    const off = listen((ev) => {
      if (ev.type !== 'status' || !ev.server) return;
      const i = list.findIndex((x) => x.id === ev.id);
      if (i < 0) return;
      list[i] = ev.server;
      const old = grid.querySelector(`.srv-card[data-id="${ev.id}"]`);
      if (old) old.replaceWith(card(ev.server));
    });
    return off;
  }

  // ================================================================ oluşturma
  async function openCreate() {
    const total = (await api.servers.totalMemory().catch(() => 8192)) || 8192;
    const maxRam = Math.max(1024, Math.floor((total - 2048) / 512) * 512);
    let type = 'paper';
    let ram = Math.min(maxRam, total >= 12000 ? 4096 : 2048);
    const existing = await api.servers.list().catch(() => []);
    const usedPorts = new Set(existing.map((s) => s.port));
    let port = 25565;
    while (usedPorts.has(port)) port++;

    const nameInput = el('input', { class: 'input', placeholder: T('srv.namePh'), maxlength: 60 });
    const typeRow = el('div', { class: 'srv-types' });
    const mcSel = el('select', { class: 'select' });
    const lvSel = el('select', { class: 'select' });
    const lvField = el('div', { class: 'field' }, el('label', { text: T('srv.loaderVersion') }), lvSel);
    const typeHint = el('div', { class: 'srv-hint' });
    const portInput = el('input', { class: 'input', type: 'number', min: 1024, max: 65535, value: port });
    let onlineMode = true;
    const eula = el('input', { type: 'checkbox' });
    let seq = 0;

    function paintTypes() {
      typeRow.innerHTML = '';
      for (const t of TYPES) {
        typeRow.appendChild(
          el(
            'button',
            {
              class: 'srv-type' + (t.id === type ? ' on' : ''),
              style: { '--c': t.color },
              onClick: () => {
                if (type === t.id) return;
                type = t.id;
                paintTypes();
                loadVersions();
              },
            },
            typeBadge(t.id, 'sm'),
            el('span', { text: t.label })
          )
        );
      }
      typeHint.textContent = T('srv.typeHint.' + type);
      lvField.style.display = typeOf(type).loader ? '' : 'none';
    }

    async function loadVersions() {
      const my = ++seq;
      mcSel.innerHTML = '';
      mcSel.appendChild(el('option', { text: T('common.loading') }));
      mcSel.disabled = true;
      lvSel.innerHTML = '';
      try {
        const vers = await api.servers.gameVersions(type);
        if (my !== seq) return;
        mcSel.innerHTML = '';
        for (const v of vers) mcSel.appendChild(el('option', { value: v, text: v }));
        mcSel.disabled = false;
        await loadLoader();
      } catch (e) {
        if (my !== seq) return;
        mcSel.innerHTML = '';
        mcSel.appendChild(el('option', { text: T('common.error') }));
        toast(e.message, 'err');
      }
    }
    async function loadLoader() {
      lvSel.innerHTML = '';
      if (!typeOf(type).loader || !mcSel.value) return;
      const my = ++seq;
      lvSel.appendChild(el('option', { text: T('common.loading') }));
      lvSel.disabled = true;
      try {
        const list = await api.mc.loaderVersions(type, mcSel.value);
        if (my !== seq) return;
        lvSel.innerHTML = '';
        const best = list.find((l) => l.stable) || list[0];
        for (const l of list) lvSel.appendChild(el('option', { value: l.version, text: l.label || l.version, selected: best && l.version === best.version ? 'selected' : null }));
        if (!list.length) lvSel.appendChild(el('option', { value: '', text: T('srv.noLoader') }));
        lvSel.disabled = !list.length;
      } catch (e) {
        if (my !== seq) return;
        lvSel.innerHTML = '';
        lvSel.appendChild(el('option', { value: '', text: T('common.error') }));
      }
    }
    mcSel.addEventListener('change', loadLoader);

    const body = el(
      'div',
      { style: { display: 'grid', gap: '14px' } },
      el('div', { class: 'field' }, el('label', { text: T('common.name') }), nameInput),
      el('div', { class: 'field' }, el('label', { text: T('srv.type') }), typeRow, typeHint),
      el(
        'div',
        { class: 'srv-two' },
        el('div', { class: 'field' }, el('label', { text: T('srv.mcVersion') }), mcSel),
        lvField
      ),
      el(
        'div',
        { class: 'field' },
        el('label', { text: T('srv.ram') }),
        sliderRow({ min: 1024, max: maxRam, step: 512, value: ram, format: gb, onInput: (v) => (ram = v), onChange: (v) => (ram = v) }),
        el('div', { class: 'srv-hint', text: T('srv.ramHint', { total: gb(total) }) })
      ),
      el('div', { class: 'srv-two' }, el('div', { class: 'field' }, el('label', { text: T('srv.port') }), portInput)),
      toggleRow(T('srv.onlineMode'), T('srv.onlineModeHint'), true, (v) => (onlineMode = v)),
      el(
        'label',
        { class: 'srv-eula' },
        eula,
        el('span', {
          html: esc(T('srv.eula')).replace('{link}', '<a href="https://aka.ms/MinecraftEULA">Minecraft EULA</a>'),
        })
      )
    );
    paintTypes();
    loadVersions();

    const createBtn = el('button', {
      class: 'btn primary',
      text: T('srv.create'),
      onClick: async () => {
        if (!eula.checked) return toast(T('srv.needEula'), 'err');
        if (typeOf(type).loader && !lvSel.value) return toast(T('srv.noLoader'), 'err');
        createBtn.disabled = true;
        try {
          const s = await api.servers.create({
            name: nameInput.value,
            type,
            mcVersion: mcSel.value,
            loaderVersion: typeOf(type).loader ? lvSel.value : '',
            ram,
            port: Number(portInput.value) || 25565,
            onlineMode,
            eula: true,
          });
          m.close();
          window.UI.go('server', s.id);
        } catch (e) {
          createBtn.disabled = false;
          toast(e.message, 'err');
        }
      },
    });
    const m = modal({
      title: T('srv.new'),
      subtitle: T('srv.newSub'),
      width: 'wide',
      body,
      footer: [el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }), createBtn],
    });
  }

  // ================================================================ detay
  let detailTab = 'console';

  async function renderDetail(host, id) {
    let s;
    try {
      s = await api.servers.get(id);
    } catch (e) {
      host.appendChild(emptyState(Icons.alert, T('common.error'), e.message));
      return;
    }
    /*
     * Aternos düzeni: üstte büyük durum kartı (adres, durum, Başlat), altında
     * oyuncu / yazılım / RAM bilgileri; solda dikey menü, sağda içerik.
     */
    const titleEl = el('h1', { text: s.name });
    const metaEl = el('p', { text: metaLine(s) });
    const pillHost = el('div', { class: 'srv-pill-host' });
    const actions = el('div', { class: 'atr-actions' });
    const statusBig = el('div', { class: 'atr-status' });
    const addrEl = el('code', { class: 'atr-addr', text: 'localhost:' + s.port });
    const stats = el('div', { class: 'atr-stats' });
    const hero = el(
      'div',
      { class: 'srv-head atr-hero' },
      el('div', { class: 'atr-id' }, typeBadge(s.type, 'lg'), el('div', {}, titleEl, metaEl, pillHost)),
      el(
        'div',
        { class: 'atr-mid' },
        statusBig,
        el(
          'div',
          { class: 'atr-addr-row' },
          addrEl,
          el('button', {
            class: 'btn icon sm ghost',
            html: Icons.copy,
            title: T('common.copy'),
            onClick: () => {
              api.app.copy(addrEl.textContent);
              toast(T('srv.copied'), 'ok');
            },
          })
        )
      ),
      actions
    );
    host.appendChild(hero);
    host.appendChild(stats);
    // aynı ağdaki adres: arkadaşlara verilecek olan
    api.servers
      .access(s.id)
      .then((a) => {
        const lan = (a.lan || []).find((x) => !x.vpn) || (a.lan || [])[0];
        if (lan) addrEl.textContent = `${lan.ip}:${a.port}`;
      })
      .catch(() => {});
    const progress = el('div', { class: 'srv-progress' }, el('div', { class: 'tx' }), el('div', { class: 'bar' }, el('i')));
    const errorBox = el('div', { class: 'srv-error' });
    host.appendChild(progress);
    host.appendChild(errorBox);

    const tabs = el('div', { class: 'atr-nav' });
    const pane = el('div', { class: 'atr-pane' });
    host.appendChild(el('div', { class: 'atr-layout' }, tabs, pane));
    // Vanilla mod/plugin desteklemez; Paper'da "Pluginler", modlu türlerde "Modlar"
    const contentKind = s.type === 'paper' ? 'plugin' : s.type === 'vanilla' ? '' : 'mod';
    const TABS = [
      ['console', Icons.terminal],
      ...(contentKind ? [['content', Icons.package]] : []),
      ['access', Icons.world],
      ['settings', Icons.settings],
    ];
    if (!TABS.some((t) => t[0] === detailTab)) detailTab = 'console';
    const tabBtns = {};
    for (const [tid, ic] of TABS) {
      tabBtns[tid] = el('button', {
        class: 'atr-tab' + (detailTab === tid ? ' active' : ''),
        html: ic + `<span>${esc(tid === 'content' ? T('srv.tab.' + contentKind) : T('srv.tab.' + tid))}</span>`,
        onClick: () => selectTab(tid),
      });
      tabs.appendChild(tabBtns[tid]);
    }

    function paintHead() {
      titleEl.textContent = s.name;
      metaEl.textContent = metaLine(s);
      pillHost.innerHTML = '';
      hero.className = 'srv-head atr-hero st-' + s.status;
      statusBig.innerHTML = '';
      statusBig.appendChild(el('i'));
      statusBig.appendChild(el('span', { text: T('srv.big.' + s.status) }));
      actions.innerHTML = '';
      actions.appendChild(startStopButton(s, 'lg'));
      actions.appendChild(
        el('button', {
          class: 'btn icon ghost',
          html: Icons.dots,
          title: T('common.more'),
          onClick: (e) => serverMenu(e, s),
        })
      );
      const t = typeOf(s.type);
      stats.innerHTML = '';
      const stat = (ic, label, value) =>
        el('div', { class: 'atr-stat' }, el('span', { class: 'ic', html: ic }), el('div', {}, el('small', { text: label }), el('b', { text: value })));
      stats.appendChild(stat(Icons.user, T('srv.stat.players'), `${s.players.length} / ${s.maxPlayers || 20}`));
      stats.appendChild(stat(Icons.package, T('srv.stat.software'), `${t.label} ${s.mcVersion}`));
      stats.appendChild(stat(Icons.cpu, T('srv.stat.ram'), gb(s.ram)));
      stats.appendChild(stat(Icons.world, T('srv.port'), String(s.port)));
      const inst = s.status === 'installing' && s.install;
      progress.style.display = inst ? '' : 'none';
      if (inst) {
        progress.querySelector('.tx').textContent = `${s.install.stage} · %${s.install.percent}`;
        progress.querySelector('i').style.width = s.install.percent + '%';
      }
      errorBox.innerHTML = '';
      // kurulum hata verdiyse ya da launcher kurulum sırasında kapandıysa
      errorBox.style.display = s.status === 'notInstalled' ? '' : 'none';
      if (s.status === 'notInstalled') {
        errorBox.appendChild(el('div', { html: Icons.alert }));
        errorBox.appendChild(
          el('div', { class: 'tx', text: s.installError ? T('srv.installFailed', { msg: s.installError }) : T('srv.installIncomplete') })
        );
        errorBox.appendChild(
          el('button', {
            class: 'btn sm',
            html: Icons.refresh + `<span>${esc(T('srv.reinstall'))}</span>`,
            onClick: () => api.servers.reinstall(s.id),
          })
        );
      }
      window.UI.renderTitlebar();
    }

    let tabCleanup = null;
    async function selectTab(tid) {
      detailTab = tid;
      for (const [k, b] of Object.entries(tabBtns)) b.classList.toggle('active', k === tid);
      if (tabCleanup) tabCleanup();
      tabCleanup = null;
      pane.innerHTML = '';
      pane.appendChild(spinnerBlock());
      const fn = { console: tabConsole, content: tabContent, access: tabAccess, settings: tabSettings }[tid];
      const res = await fn(s, () => s);
      if (detailTab !== tid) {
        if (res && res.cleanup) res.cleanup();
        return;
      }
      pane.innerHTML = '';
      pane.appendChild(res.node);
      tabCleanup = res.cleanup || null;
    }

    paintHead();
    selectTab(detailTab);
    const off = listen((ev) => {
      if (ev.id !== s.id) return;
      if (ev.type === 'status' && ev.server) {
        s = ev.server;
        paintHead();
      }
    });
    return () => {
      off();
      if (tabCleanup) tabCleanup();
    };
  }

  // ---------------------------------------------------------------- konsol
  async function tabConsole(s0, cur) {
    const box = el('div', { class: 'srv-console' });
    const players = el('div', { class: 'srv-players' });
    const input = el('input', { class: 'input', placeholder: T('srv.cmdPh'), spellcheck: 'false' });
    const history = [];
    let hIdx = -1;
    const send = async () => {
      const v = input.value.trim();
      if (!v) return;
      try {
        await api.servers.command(cur().id, v);
        history.unshift(v);
        hIdx = -1;
        input.value = '';
      } catch (e) {
        toast(e.message, 'err');
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') send();
      else if (e.key === 'ArrowUp' && history.length) {
        hIdx = Math.min(history.length - 1, hIdx + 1);
        input.value = history[hIdx];
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        hIdx = Math.max(-1, hIdx - 1);
        input.value = hIdx < 0 ? '' : history[hIdx];
        e.preventDefault();
      }
    });
    const lineEl = (l) => {
      const cls = /\bERROR\b|Exception|SEVERE|FATAL/.test(l) ? 'e' : /\bWARN/.test(l) ? 'w' : /^\[ParrotModL\]|^> /.test(l) ? 'p' : '';
      return el('div', { class: cls, text: l });
    };
    const append = (lines) => {
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      const frag = document.createDocumentFragment();
      for (const l of lines) frag.appendChild(lineEl(l));
      box.appendChild(frag);
      while (box.childElementCount > 1500) box.firstChild.remove();
      if (atBottom) box.scrollTop = box.scrollHeight;
    };
    const paintPlayers = () => {
      const s = cur();
      players.innerHTML = '';
      players.appendChild(el('span', { class: 'lbl', text: T('srv.players', { n: s.players.length }) }));
      for (const p of s.players) players.appendChild(el('span', { class: 'chip', text: p }));
    };
    append(await api.servers.log(s0.id));
    if (!box.childElementCount) box.appendChild(el('div', { class: 'p', text: T('srv.consoleEmpty') }));
    paintPlayers();
    requestAnimationFrame(() => (box.scrollTop = box.scrollHeight));
    const off = listen((ev) => {
      if (ev.id !== s0.id) return;
      if (ev.type === 'log') append(ev.lines);
      if (ev.type === 'status') paintPlayers();
    });
    const node = el(
      'div',
      {},
      players,
      box,
      el(
        'div',
        { class: 'srv-cmd' },
        input,
        el('button', { class: 'btn primary', html: Icons.send || Icons.play, title: T('srv.send'), onClick: send })
      )
    );
    return { node, cleanup: off };
  }

  // ---------------------------------------------------------------- mod / plugin
  async function tabContent(s) {
    const node = el('div', { class: 'srv-content' });
    let data = await api.servers.content(s.id);
    const kind = data.kind; // mod ya da plugin
    const installedIds = () => new Set(data.items.map((i) => i.projectId).filter(Boolean));

    // ---- kurulu olanlar
    const listHost = el('div', { class: 'srv-installed' });
    const countEl = el('span', { class: 'cnt' });
    function paintInstalled() {
      listHost.innerHTML = '';
      countEl.textContent = String(data.items.length);
      if (!data.items.length) {
        listHost.appendChild(el('div', { class: 'srv-hint', text: T('srv.c.none.' + kind) }));
        return;
      }
      for (const it of data.items) {
        const sw = el('div', { class: 'switch' + (it.disabled ? '' : ' on'), title: T('srv.c.toggle') });
        sw.addEventListener('click', async () => {
          try {
            data = await api.servers.toggleContent(s.id, it.file);
            paintInstalled();
          } catch (e) {
            toast(e.message, 'err');
          }
        });
        listHost.appendChild(
          el(
            'div',
            { class: 'row-item srv-c-row' + (it.disabled ? ' off' : '') },
            window.UI.iconImg(it.icon, it.name),
            el(
              'div',
              { class: 'srv-c-body' },
              el('b', { text: it.name }),
              el('small', { text: [it.version, it.file, window.UI.fmtBytes(it.size)].filter(Boolean).join(' · ') })
            ),
            sw,
            el('button', {
              class: 'btn icon ghost',
              html: Icons.trash,
              title: T('common.delete'),
              onClick: async () => {
                const ok = await confirmDialog({
                  title: T('common.delete'),
                  message: T('srv.c.deleteConfirm', { name: it.name }),
                  confirmText: T('common.delete'),
                  danger: true,
                });
                if (!ok) return;
                data = await api.servers.removeContent(s.id, it.file);
                paintInstalled();
                paintResults();
              },
            })
          )
        );
      }
    }

    // ---- Modrinth araması
    const results = el('div', { class: 'srv-results' });
    const moreHost = el('div', { class: 'srv-more' });
    let hits = [];
    let total = 0;
    let query = '';
    let seq = 0;
    const busy = new Set();
    function resultCard(h) {
      const has = installedIds().has(h.id);
      const btn = el('button', {
        class: 'btn sm ' + (has ? '' : 'primary'),
        disabled: has || busy.has(h.id),
        html: busy.has(h.id)
          ? '<span class="spinner" style="width:14px;height:14px"></span>'
          : has
            ? Icons.check + `<span>${esc(T('common.installed'))}</span>`
            : Icons.download + `<span>${esc(T('common.install'))}</span>`,
        onClick: async () => {
          busy.add(h.id);
          paintResults();
          try {
            const names = await api.servers.installContent(s.id, h.id);
            data = await api.servers.content(s.id);
            paintInstalled();
            toast(
              names.length > 1
                ? T('srv.c.installedDeps', { name: names[0], n: names.length - 1 })
                : T('srv.c.installed', { name: names[0] }),
              'ok'
            );
          } catch (e) {
            toast(e.message, 'err');
          } finally {
            busy.delete(h.id);
            paintResults();
          }
        },
      });
      return el(
        'div',
        { class: 'row-item srv-c-row' },
        window.UI.iconImg(h.icon, h.title),
        el(
          'div',
          { class: 'srv-c-body' },
          el('b', { text: h.title }),
          el('small', { text: `${h.author} · ${window.UI.fmtNum(h.downloads)} ${T('srv.c.downloads')}` }),
          el('span', { class: 'ds', text: h.description || '' })
        ),
        btn
      );
    }
    function paintResults() {
      results.innerHTML = '';
      for (const h of hits) results.appendChild(resultCard(h));
      moreHost.innerHTML = '';
      if (hits.length < total) {
        moreHost.appendChild(el('button', { class: 'btn', text: T('srv.c.more'), onClick: () => search(true) }));
      }
    }
    async function search(more = false) {
      const my = ++seq;
      if (!more) {
        hits = [];
        results.innerHTML = '';
      }
      moreHost.innerHTML = '';
      moreHost.appendChild(spinnerBlock());
      try {
        const r = await api.servers.searchContent(s.id, query, more ? hits.length : 0);
        if (my !== seq) return; // yazarken eski aramalar geç gelirse basılmasın
        total = r.total;
        hits = more ? hits.concat(r.hits) : r.hits;
        paintResults();
        if (!hits.length) results.appendChild(el('div', { class: 'srv-hint', text: T('common.noResults') }));
      } catch (e) {
        if (my !== seq) return;
        moreHost.innerHTML = '';
        results.appendChild(el('div', { class: 'srv-bad', text: e.message }));
      }
    }
    const searchInput = el('input', {
      class: 'input',
      placeholder: T('srv.c.search.' + kind),
      onInput: window.UI.debounce((e) => {
        query = e.target.value.trim();
        search();
      }, 350),
    });

    node.appendChild(
      el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'srv-c-head' },
          el('h3', {}, T('srv.c.installedTitle.' + kind) + ' ', countEl),
          el(
            'div',
            { class: 'srv-row', style: { marginTop: '0' } },
            el('button', {
              class: 'btn sm',
              html: Icons.upload + `<span>${esc(T('srv.c.addFiles'))}</span>`,
              onClick: async () => {
                const n = await api.servers.addContentFiles(s.id);
                if (n) {
                  data = await api.servers.content(s.id);
                  paintInstalled();
                  toast(T('files.added', { n }), 'ok');
                }
              },
            }),
            el('button', {
              class: 'btn sm',
              html: Icons.folder + `<span>${esc(T('srv.c.folder', { dir: data.dir }))}</span>`,
              onClick: () => api.servers.contentFolder(s.id),
            })
          )
        ),
        el('div', { class: 'srv-hint', text: T('srv.c.restartNote') }),
        listHost
      )
    );
    node.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('srv.c.browseTitle.' + kind) }),
        el('div', { class: 'sub', text: T('srv.c.browseHint', { v: s.mcVersion }) }),
        el('div', { class: 'search-box', style: { marginBottom: '10px' } }, el('span', { html: Icons.search }), searchInput),
        results,
        moreHost
      )
    );
    paintInstalled();
    search();
    return { node };
  }

  // ---------------------------------------------------------------- erişim
  async function tabAccess(s) {
    const node = el('div', { class: 'srv-access' });
    let info = null;
    try {
      info = await api.servers.access(s.id);
    } catch (e) {
      node.appendChild(emptyState(Icons.alert, T('common.error'), e.message));
      return { node };
    }
    const copyRow = (label, value, note) =>
      el(
        'div',
        { class: 'srv-addr' },
        el('div', {}, el('small', { text: label }), el('code', { text: value }), note ? el('div', { class: 'note', text: note }) : null),
        el('button', {
          class: 'btn sm',
          html: Icons.copy + `<span>${esc(T('common.copy'))}</span>`,
          onClick: () => {
            api.app.copy(value);
            toast(T('srv.copied'), 'ok');
          },
        })
      );

    // 1) aynı ağ + sanal ağlar
    const lanCard = el('div', { class: 'card' }, el('h3', { text: T('srv.lanTitle') }), el('div', { class: 'sub', text: T('srv.lanHint') }));
    const vpns = info.lan.filter((a) => a.vpn);
    const plain = info.lan.filter((a) => !a.vpn);
    for (const a of plain) lanCard.appendChild(copyRow(a.name, `${a.ip}:${info.port}`));
    for (const a of vpns) lanCard.appendChild(copyRow(a.name, `${a.ip}:${info.port}`, T('srv.vpnNote', { name: a.name })));
    lanCard.appendChild(el('div', { class: 'srv-tip', html: Icons.alert + `<span>${esc(T((window.State.appInfo || {}).platform === 'linux' ? 'srv.firewallTipLinux' : 'srv.firewallTip'))}</span>` }));
    node.appendChild(lanCard);

    // 2) internet
    const pubCard = el('div', { class: 'card' }, el('h3', { text: T('srv.pubTitle') }), el('div', { class: 'sub', text: T('srv.pubHint') }));
    const result = el('div', { class: 'srv-result' });
    const upnpBtn = el('button', {
      class: 'btn primary',
      html: Icons.world + `<span>${esc(s.upnp ? T('srv.upnpClose') : T('srv.upnpOpen'))}</span>`,
      onClick: async () => {
        upnpBtn.disabled = true;
        result.innerHTML = '';
        result.appendChild(spinnerBlock(T('srv.upnpWorking')));
        try {
          if (s.upnp) {
            await api.servers.closePublic(s.id);
            s.upnp = false;
            result.innerHTML = '';
            upnpBtn.innerHTML = Icons.world + `<span>${esc(T('srv.upnpOpen'))}</span>`;
            return;
          }
          const r = await api.servers.openPublic(s.id);
          result.innerHTML = '';
          if (r.ok) {
            s.upnp = true;
            upnpBtn.innerHTML = Icons.world + `<span>${esc(T('srv.upnpClose'))}</span>`;
            result.appendChild(el('div', { class: 'srv-ok', text: T('srv.upnpOk') }));
            if (r.address) result.appendChild(copyRow(T('srv.pubAddr'), r.address, T('srv.pubAddrNote')));
          } else {
            result.appendChild(el('div', { class: 'srv-bad', text: T('srv.upnpFail.' + r.reason, { ip: r.routerIp || '', detail: r.detail || '' }) }));
            result.appendChild(manualHelp(info));
          }
        } catch (e) {
          result.innerHTML = '';
          result.appendChild(el('div', { class: 'srv-bad', text: e.message }));
        } finally {
          upnpBtn.disabled = false;
        }
      },
    });
    const testBtn = el('button', {
      class: 'btn',
      html: Icons.search + `<span>${esc(T('srv.testPublic'))}</span>`,
      onClick: async () => {
        const cur = await api.servers.get(s.id);
        if (cur.status !== 'running') return toast(T('srv.testNeedsRunning'), 'err');
        testBtn.disabled = true;
        const prev = testBtn.innerHTML;
        testBtn.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>';
        try {
          const r = await api.servers.checkPublic(s.id);
          toast(r.online ? T('srv.testOk', { a: r.address }) : T('srv.testFail', { a: r.address }), r.online ? 'ok' : 'err', '', 9000);
        } catch (e) {
          toast(e.message, 'err');
        } finally {
          testBtn.disabled = false;
          testBtn.innerHTML = prev;
        }
      },
    });
    pubCard.appendChild(el('div', { class: 'srv-row' }, upnpBtn, testBtn));
    pubCard.appendChild(result);
    node.appendChild(pubCard);

    // 3) diğer yollar
    node.appendChild(
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('srv.altTitle') }),
        el('div', { class: 'srv-alt', html: T('srv.altBody') })
      )
    );
    return { node };
  }

  function manualHelp(info) {
    const lan = (info.lan.find((a) => !a.vpn) || info.lan[0] || {}).ip || '192.168.x.x';
    return el('div', { class: 'srv-manual', html: T('srv.manualBody', { port: info.port, ip: esc(lan) }) });
  }

  // ---------------------------------------------------------------- ayarlar
  async function tabSettings(s) {
    const cfg = await api.servers.settings(s.id);
    const p = cfg.props || {};
    const total = (await api.servers.totalMemory().catch(() => 8192)) || 8192;
    const maxRam = Math.max(1024, Math.floor((total - 2048) / 512) * 512);
    const patch = { name: cfg.name, ram: cfg.ram, props: {} };
    const setProp = (k, v) => (patch.props[k] = v);
    const bool = (v) => String(v) === 'true';

    const input = (k, attrs = {}) =>
      el('input', { class: 'input', value: p[k] != null ? p[k] : '', ...attrs, onInput: (e) => setProp(k, e.target.value) });
    const select = (k, opts) => {
      const sel = el('select', { class: 'select', onChange: (e) => setProp(k, e.target.value) });
      for (const o of opts) sel.appendChild(el('option', { value: o, text: T('srv.opt.' + o), selected: p[k] === o ? 'selected' : null }));
      return sel;
    };
    const field = (label, ctl, hint) =>
      el('div', { class: 'field' }, el('label', { text: label }), ctl, hint ? el('div', { class: 'srv-hint', text: hint }) : null);

    const node = el(
      'div',
      { class: 'srv-settings' },
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('srv.general') }),
        el(
          'div',
          { class: 'srv-two' },
          field(T('common.name'), el('input', { class: 'input', value: cfg.name, maxlength: 60, onInput: (e) => (patch.name = e.target.value) })),
          field(T('srv.motd'), input('motd', { maxlength: 120 }))
        ),
        field(
          T('srv.ram'),
          sliderRow({ min: 1024, max: Math.max(maxRam, cfg.ram), step: 512, value: cfg.ram, format: gb, onInput: (v) => (patch.ram = v), onChange: (v) => (patch.ram = v) }),
          T('srv.restartNote')
        )
      ),
      el(
        'div',
        { class: 'card' },
        el('h3', { text: T('srv.game') }),
        el(
          'div',
          { class: 'srv-two' },
          field(T('srv.gamemode'), select('gamemode', ['survival', 'creative', 'adventure', 'spectator'])),
          field(T('srv.difficulty'), select('difficulty', ['peaceful', 'easy', 'normal', 'hard'])),
          field(T('srv.maxPlayers'), input('max-players', { type: 'number', min: 1, max: 500 })),
          field(T('srv.port'), input('server-port', { type: 'number', min: 1024, max: 65535 })),
          field(T('srv.viewDistance'), input('view-distance', { type: 'number', min: 3, max: 32 })),
          field(T('srv.spawnProtection'), input('spawn-protection', { type: 'number', min: 0, max: 64 }))
        ),
        toggleRow(T('srv.onlineMode'), T('srv.onlineModeHint'), bool(p['online-mode']), (v) => setProp('online-mode', v)),
        toggleRow(T('srv.pvp'), '', bool(p.pvp), (v) => setProp('pvp', v)),
        toggleRow(T('srv.whitelist'), T('srv.whitelistHint'), bool(p['white-list']), (v) => setProp('white-list', v)),
        toggleRow(T('srv.flight'), T('srv.flightHint'), bool(p['allow-flight']), (v) => setProp('allow-flight', v))
      ),
      el(
        'div',
        { class: 'srv-save' },
        el('button', {
          class: 'btn primary',
          html: Icons.save + `<span>${esc(T('common.save'))}</span>`,
          onClick: async () => {
            try {
              await api.servers.update(s.id, patch);
              toast(T('srv.saved'), 'ok');
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        })
      ),
      el(
        'div',
        { class: 'card danger-zone' },
        el('h3', { text: T('srv.deleteTitle') }),
        el('div', { class: 'sub', text: T('srv.deleteHint') }),
        el('button', {
          class: 'btn danger',
          html: Icons.trash + `<span>${esc(T('srv.delete'))}</span>`,
          onClick: async () => {
            const ok = await confirmDialog({
              title: T('srv.delete'),
              message: T('srv.deleteConfirm', { name: s.name }),
              confirmText: T('common.delete'),
              danger: true,
            });
            if (!ok) return;
            try {
              await api.servers.remove(s.id);
              toast(T('srv.deleted'), 'ok');
              window.UI.go('servers', null, { replace: true });
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        })
      )
    );
    return { node };
  }

  window.Views.servers = { render: renderList, openCreate };
  window.Views.server = { render: renderDetail };
})();
