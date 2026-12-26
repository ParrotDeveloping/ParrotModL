/* Ana Sayfa — kitaplık, profil oluşturma, aktarma, mod paketi çekme */
(function () {
  const {
    el,
    $,
    T,
    toast,
    modal,
    confirmDialog,
    promptDialog,
    contextMenu,
    go,
    emptyState,
    fmtAgo,
    fmtPlaytime,
    iconImg,
    spinnerBlock,
    debounce,
  } = window.UI;
  const api = window.api;
  const State = window.State;

  let gridHost = null;
  let searchTerm = '';
  let sortMode = 'recent';
  let groupFilter = '';
  /** Kart boyutu: sm | md | lg | list. Seçim tarayıcıda kalıcı. */
  /* Seç kipi: kartlar tıklanınca açılmaz, seçilir; üstte toplu işlem çubuğu. */
  let selectMode = false;
  const picked = new Set();
  let selBarHost = null;

  let viewMode = (() => {
    try {
      return localStorage.getItem('pml.viewMode') || 'md';
    } catch {
      return 'md';
    }
  })();

  const VIEW_ICON = { sm: () => Icons.viewSm, md: () => Icons.viewMd, lg: () => Icons.viewLg, list: () => Icons.viewList };

  // ---------------------------------------------------------------- render
  async function render(host) {
    await window.UI.loadProfiles();


    const searchInput = el('input', {
      class: 'input',
      placeholder: T('home.searchProfiles'),
      value: searchTerm,
      onInput: debounce((e) => {
        searchTerm = e.target.value;
        paint();
      }, 160),
    });

    // arama + eylemler aynı satırda (Modrinth kitaplık düzeni)
    host.appendChild(
      el(
        'div',
        { class: 'library-bar' },
        el('div', { class: 'search-box' }, el('span', { html: Icons.search }), searchInput),
        el('button', {
          class: 'btn',
          html: VIEW_ICON[viewMode]() + `<span>${window.UI.esc(T('home.view'))}</span>` + Icons.chevronDown,
          onClick: (e) => {
            const r = window.UI.rectOf(e.currentTarget);
            contextMenu(
              r.left,
              r.bottom + 6,
              ['sm', 'md', 'lg', 'list'].map((v) => ({
                label: T('home.view.' + v) + (viewMode === v ? '  ✓' : ''),
                icon: VIEW_ICON[v](),
                onClick: () => setViewMode(v),
              }))
            );
          },
        }),
        el('button', {
          class: 'btn' + (selectMode ? ' on' : ''),
          id: 'home-select-btn',
          html: (selectMode ? Icons.check : Icons.checkSquare) + `<span>${window.UI.esc(selectMode ? T('home.selectDone') : T('home.select'))}</span>`,
          onClick: () => setSelectMode(!selectMode),
        }),
        el('button', {
          class: 'btn primary',
          html: Icons.plus + `<span>${window.UI.esc(T('home.newInstance'))}</span>`,
          onClick: pickInstanceType,
        })
      )
    );

    const sortSel = el(
      'select',
      {
        class: 'select',
        style: { width: 'auto', minWidth: '150px' },
        onChange: (e) => {
          sortMode = e.target.value;
          paint();
        },
      },
      ...['recent', 'name', 'created', 'playtime'].map((v) =>
        el('option', { value: v, text: T('home.sort.' + v), selected: sortMode === v })
      )
    );

    const groups = [...new Set(State.profiles.map((p) => p.group).filter(Boolean))];
    const groupSel = el(
      'select',
      {
        class: 'select',
        style: { width: 'auto', minWidth: '140px' },
        onChange: (e) => {
          groupFilter = e.target.value;
          paint();
        },
      },
      el('option', { value: '', text: T('common.all'), selected: !groupFilter }),
      ...groups.map((g) => el('option', { value: g, text: g, selected: groupFilter === g }))
    );

    host.appendChild(el('div', { class: 'library-filters' }, sortSel, groups.length ? groupSel : null));

    selBarHost = el('div', {});
    host.appendChild(selBarHost);

    gridHost = el('div', { class: 'instance-grid' + (selectMode ? ' selecting' : ''), 'data-view': viewMode });
    host.appendChild(gridHost);
    paint();

    // ilerleme olayları
    /**
     * Kartın görsel durumu (boşta / başlatılıyor / çalışıyor) DOM'daki sınıfla
     * karşılaştırılır; değiştiğinde kart yenilenir, değişmediğinde yalnız ince
     * ilerleme çubuğu güncellenir. Böylece oyunu nereden başlatırsan başlat
     * (kitaplık ya da profil sayfası) kart aynı görünür.
     */
    const syncCardState = (profileId) => {
      if (!gridHost) return;
      const node = gridHost.querySelector(`.inst-card[data-id="${CSS.escape(profileId)}"]`);
      if (!node) return;
      const want = State.running.has(profileId)
        ? 'running'
        : State.progress.has(profileId)
        ? 'starting'
        : 'idle';
      const have = node.classList.contains('running')
        ? 'running'
        : node.classList.contains('starting')
        ? 'starting'
        : 'idle';
      if (want !== have) refreshCard(profileId);
      else updateCardProgress(profileId);
    };

    const offProgress = api.on('task:progress', (p) => {
      if (p.pendingKey && State.pending.has(p.pendingKey)) {
        const e = State.pending.get(p.pendingKey);
        if (p.profileId) {
          // Profil oluştu: artık gerçek kartı gizleyip yalnız hayaleti gösteriyoruz.
          e.profileId = p.profileId;
          paint();
          return;
        }
        if (p.percent != null) e.percent = p.percent;
        if (p.stage) e.stage = p.stage;
        paintGhost(p.pendingKey);
        return;
      }
      if (!p.profileId) return;
      State.progress.set(p.profileId, p);
      syncCardState(p.profileId);
    });
    const offDone = api.on('task:done', (p) => {
      if (!p.profileId) return;
      State.progress.delete(p.profileId);
      syncCardState(p.profileId);
    });
    const offGame = api.on('game:event', (evt) => {
      if (evt.type === 'status') {
        State.progress.set(evt.profileId, { stage: evt.stage, percent: evt.percent });
        if (evt.state === 'running') State.running.add(evt.profileId);
        if (evt.state === 'error') State.progress.delete(evt.profileId);
        syncCardState(evt.profileId);
      } else if (evt.type === 'exit') {
        State.running.delete(evt.profileId);
        State.progress.delete(evt.profileId);
        refreshCard(evt.profileId);
        if (evt.state === 'crashed') {
          toast(T('profile.crashed', { code: evt.code }), 'err', T('profile.crashTitle'));
        }
      }
    });

    return () => {
      offProgress();
      offDone();
      offGame();
      gridHost = null;
    };
  }

  // ---------------------------------------------------------------- seç kipi
  function setSelectMode(on) {
    selectMode = !!on;
    if (!selectMode) picked.clear();
    window.UI.refreshRoute();
  }

  function paintSelBar() {
    if (!selBarHost) return;
    selBarHost.innerHTML = '';
    if (!selectMode) return;
    const visible = visibleProfiles();
    const allOn = visible.length > 0 && visible.every((p) => picked.has(p.id));
    const allBox = el('input', {
      type: 'checkbox',
      checked: allOn,
      onChange: (e) => {
        if (e.target.checked) for (const p of visible) picked.add(p.id);
        else picked.clear();
        paint();
        paintSelBar();
      },
    });
    const none = picked.size === 0;
    selBarHost.appendChild(
      el(
        'div',
        { class: 'sel-bar home-sel' },
        el('label', { class: 'sel-all' }, allBox, el('span', { text: T('files.selectAll') })),
        el('span', { class: 'sel-count', text: none ? T('home.selectHint') : T('files.selected', { n: picked.size }) }),
        el('span', { style: { flex: '1' } }),
        el('button', {
          class: 'btn sm',
          html: Icons.folder + `<span>${window.UI.esc(T('home.moveToGroup'))}</span>`,
          disabled: none,
          onClick: bulkGroup,
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.upload + `<span>${window.UI.esc(T('home.exportSelected'))}</span>`,
          disabled: none,
          onClick: bulkExport,
        }),
        el('button', {
          class: 'btn sm danger',
          html: Icons.trash + `<span>${window.UI.esc(T('common.delete'))}</span>`,
          disabled: none,
          onClick: bulkDelete,
        })
      )
    );
  }

  /** Seçili profilleri tek onayla siler; silinenler hayalet kart olarak görünür. */
  async function bulkDelete() {
    const ids = [...picked];
    if (!ids.length) return;
    const running = ids.filter((id) => State.running.has(id));
    if (running.length) {
      toast(T('home.deleteRunning'), 'err');
      return;
    }
    const ok = await confirmDialog({
      title: T('common.delete'),
      message: T('home.bulkDeleteConfirm', { n: ids.length }),
      confirmText: T('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const byId = new Map(State.profiles.map((p) => [p.id, p]));
    const keys = [];
    for (const id of ids) {
      const p = byId.get(id);
      if (!p) continue;
      const key = 'deleting-' + id;
      keys.push([key, id]);
      State.pending.set(key, {
        kind: 'deleting',
        name: p.name,
        sub: `${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}`,
        iconUrl: p.iconUrl,
        profileId: id,
        percent: 30,
      });
    }
    picked.clear();
    paint();
    paintSelBar();
    let done = 0;
    for (const [key, id] of keys) {
      try {
        await api.profiles.remove(id, true);
        done++;
      } catch (e) {
        toast(e.message, 'err');
      }
      State.pending.delete(key);
    }
    await window.UI.loadProfiles();
    paint();
    paintSelBar();
    toast(T('home.bulkDeleted', { n: done }), 'ok');
  }

  async function bulkGroup() {
    const ids = [...picked];
    if (!ids.length) return;
    const name = await promptDialog({ title: T('home.moveToGroup'), label: T('home.groupName'), value: '' });
    if (name === null || name === undefined) return;
    for (const id of ids) {
      try {
        await api.profiles.update(id, { group: String(name).trim() });
      } catch (e) {
        toast(e.message, 'err');
      }
    }
    await window.UI.loadProfiles();
    toast(T('home.grouped', { n: ids.length }), 'ok');
    window.UI.refreshRoute();
  }

  /** Seçili profilleri sırayla .pmlpack olarak dışa aktarır. */
  async function bulkExport() {
    const ids = [...picked];
    if (!ids.length) return;
    const kill = toast(T('export.working'), 'info', null, 600000);
    let done = 0;
    for (const id of ids) {
      try {
        const res = await api.profiles.exportPack(id, { format: 'pmlpack' });
        if (res) done++;
      } catch (e) {
        toast(e.message, 'err');
      }
    }
    kill();
    if (done) toast(T('home.bulkExported', { n: done }), 'ok');
  }

  function setViewMode(v) {
    viewMode = v;
    try {
      localStorage.setItem('pml.viewMode', v);
    } catch {}
    window.UI.refreshRoute();
  }

  function visibleProfiles() {
    let list = [...State.profiles];
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          String(p.mcVersion).includes(q) ||
          String(p.loader || '').includes(q)
      );
    }
    if (groupFilter) list = list.filter((p) => p.group === groupFilter);
    const by = {
      recent: (a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || (b.created || 0) - (a.created || 0),
      name: (a, b) => a.name.localeCompare(b.name, window.I18N.locale()),
      created: (a, b) => (b.created || 0) - (a.created || 0),
      playtime: (a, b) => (b.playTime || 0) - (a.playTime || 0),
    };
    list.sort(by[sortMode] || by.recent);
    return list;
  }

  /** Sayfayı tamamen yeniden çizer — boş durum mesajı da ızgaranın içinde kalır. */
  function paint() {
    if (!gridHost) return;
    gridHost.innerHTML = '';
    const list = visibleProfiles();
    const pending = [...State.pending.entries()];

    if (!list.length && !pending.length) {
      gridHost.style.display = 'block';
      gridHost.appendChild(
        searchTerm
          ? emptyState(Icons.search, T('common.noResults'), '')
          : emptyState(Icons.cube, T('home.noProfiles'), T('home.noProfilesHint'))
      );
      return;
    }
    gridHost.style.display = '';
    /**
     * Aktarma sırasında profil veritabanına erkenden yazılıyor. Sayfa
     * yenilenirse hem hayalet kart hem de yarım kalmış gerçek kart görünüyor,
     * iş bitince hayalet kaybolup diğeri kalıyordu. Hayaletin sahiplendiği
     * profili listeden düşürerek tek kart bırakıyoruz.
     */
    const owned = new Set(pending.map(([, i]) => i.profileId).filter(Boolean));
    for (const [key, info] of pending) gridHost.appendChild(ghostCard(key, info));
    for (const p of list) if (!owned.has(p.id)) gridHost.appendChild(card(p));
    paintSelBar();
  }

  // ---------------------------------------------------------------- kartlar
  function card(p) {
    const running = State.running.has(p.id);
    const prog = State.progress.get(p.id);

    const art = el('div', { class: 'card-art' });
    if (p.iconUrl) art.appendChild(el('img', { src: p.iconUrl, alt: '' }));
    else art.appendChild(el('div', { class: 'letter', text: (p.name[0] || '?').toUpperCase() }));

    /**
     * Üç durum: boşta (oynat), başlatılıyor (dönen halka, görsel karartılmış),
     * çalışıyor (kırmızı durdur). Başlatılırken basılırsa açılış iptal edilir.
     */
    const starting = !running && State.progress.has(p.id);
    const label = starting ? T('home.starting') : running ? T('profile.stop') : T('profile.play');
    const playBtn = el('button', {
      class: 'card-play' + (starting ? ' starting' : running ? ' stop' : ''),
      /* Liste görünümünde düğme hap biçiminde; çevresinde dönen halka elips olup
         yamuk dönüyordu. Orada simgenin yerine küçük, yuvarlak bir gösterge var. */
      html:
        (starting && viewMode === 'list'
          ? '<span class="spinner play-spin"></span>'
          : starting || running
          ? Icons.stop
          : Icons.play) + (viewMode === 'list' ? `<span>${window.UI.esc(label)}</span>` : ''),
      title: label,
      onClick: (e) => {
        e.stopPropagation();
        if (running || starting) stopProfile(p);
        else launchProfile(p);
      },
    });
    // Liste görünümünde düğme görselin içinde değil, satırın sonunda durur.
    if (viewMode !== 'list') art.appendChild(playBtn);

    // Rozet de liste modunda görselin içine sığmaz, satıra taşınır.
    const badge = running ? el('div', { class: 'running-badge' }, el('i'), T('common.play')) : null;
    if (badge && viewMode !== 'list') art.appendChild(badge);

    // Seç kipinde kartın köşesinde onay kutusu var; tıklama seçimi değiştirir.
    const isPicked = picked.has(p.id);
    const pickMark = selectMode
      ? el('span', { class: 'pick-mark' + (isPicked ? ' on' : ''), html: isPicked ? Icons.check : '' })
      : null;

    return el(
      'div',
      {
        class:
          'inst-card' + (running ? ' running' : '') + (starting ? ' starting' : '') + (selectMode && isPicked ? ' picked' : ''),
        'data-id': p.id,
        onClick: () => {
          if (!selectMode) return go('profile', p.id);
          if (picked.has(p.id)) picked.delete(p.id);
          else picked.add(p.id);
          refreshCard(p.id);
          paintSelBar();
        },
        onContextmenu: (e) => {
          e.preventDefault();
          if (!selectMode) openMenu(e, p);
        },
      },
      pickMark,
      art,
      viewMode === 'list' ? badge : null,
      viewMode === 'list' ? playBtn : null,
      el('button', {
        class: 'card-menu',
        html: Icons.dots,
        title: T('common.options'),
        onClick: (e) => {
          e.stopPropagation();
          openMenu(e, p);
        },
      }),
      el(
        'div',
        { class: 'card-body' },
        el('div', { class: 'ttl', text: p.name, title: p.name }),
        el('div', {
          class: 'meta',
          text: `${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}`,
        })
      ),
      prog
        ? el('div', { class: 'bar', style: { borderRadius: '0' } }, el('i', { style: { width: (prog.percent || 0) + '%' } }))
        : null
    );
  }

  /**
   * Hayalet kart: profil oluşturulurken / aktarılırken / silinirken görünür.
   * Gerçek kartın yerini tutar, grileşmiş görünür ve yüzdelik çubuk taşır.
   */
  function ghostCard(key, info) {
    const art = el('div', { class: 'card-art' });
    if (info.iconUrl) art.appendChild(el('img', { src: info.iconUrl, alt: '' }));
    else art.appendChild(el('div', { class: 'letter', text: (String(info.name || '?')[0] || '?').toUpperCase() }));

    return el(
      'div',
      { class: 'inst-card ghost', 'data-ghost': key },
      art,
      el(
        'div',
        { class: 'card-body' },
        el('div', { class: 'ttl', text: info.name || '...' }),
        el('div', { class: 'meta', text: info.sub || '' })
      ),
      el(
        'div',
        { class: 'ghost-overlay' },
        el('div', { class: 'prog-ring' }),
        el('div', { class: 'lbl', text: info.stage || T('home.state.' + info.kind) }),
        el('div', { class: 'bar' }, el('i', { style: { width: (info.percent || 0) + '%' } })),
        el('div', { class: 'pct', text: Math.round(info.percent || 0) + '%' })
      )
    );
  }

  function paintGhost(key) {
    if (!gridHost) return;
    const info = State.pending.get(key);
    const node = gridHost.querySelector(`.inst-card[data-ghost="${CSS.escape(key)}"]`);
    if (!node || !info) return;
    const ov = node.querySelector('.ghost-overlay');
    ov.querySelector('.lbl').textContent = info.stage || T('home.state.' + info.kind);
    ov.querySelector('.bar > i').style.width = (info.percent || 0) + '%';
    ov.querySelector('.pct').textContent = Math.round(info.percent || 0) + '%';
  }

  /**
   * Tek bir kartı yerinde yeniler. Oynat/başlatılıyor/durdur geçişlerinde
   * tüm listeyi yeniden çizmek gereksiz — hem pahalı hem kaydırma kaçıyor.
   */
  function refreshCard(profileId) {
    if (!gridHost) return;
    const node = gridHost.querySelector(`.inst-card[data-id="${CSS.escape(profileId)}"]`);
    const p = State.profiles.find((x) => x.id === profileId);
    if (!node || !p) return;
    node.replaceWith(card(p));
  }

  function updateCardProgress(profileId) {
    if (!gridHost) return;
    const node = gridHost.querySelector(`.inst-card[data-id="${CSS.escape(profileId)}"]`);
    if (!node) return;
    const p = State.progress.get(profileId);
    let bar = node.querySelector(':scope > .bar');
    if (!p) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = el('div', { class: 'bar', style: { borderRadius: '0' } }, el('i', { style: { width: '0%' } }));
      node.appendChild(bar);
    }
    bar.firstElementChild.style.width = (p.percent || 0) + '%';
  }

  /** Hayalet kart ekler ve kaldırır; iş bitince listeyi tazeler. */
  async function withGhost(kind, info, fn) {
    const key = kind + '-' + Math.random().toString(36).slice(2);
    State.pending.set(key, { kind, percent: 0, ...info });
    paint();
    try {
      return await fn(key, (percent, stage) => {
        const e = State.pending.get(key);
        if (!e) return;
        e.percent = percent;
        if (stage) e.stage = stage;
        paintGhost(key);
      });
    } finally {
      State.pending.delete(key);
      await window.UI.loadProfiles();
      paint();
    }
  }

  // ---------------------------------------------------------------- menü
  function openMenu(e, p) {
    const running = State.running.has(p.id);
    const pt = window.UI.pointerXY(e);
    contextMenu(pt.x, pt.y, [
      running
        ? { label: T('profile.stop'), icon: Icons.stop, onClick: () => stopProfile(p) }
        : { label: T('profile.play'), icon: Icons.play, onClick: () => launchProfile(p) },
      { label: T('common.details'), icon: Icons.edit, onClick: () => go('profile', p.id) },
      '-',
      { label: T('export.menu'), icon: Icons.upload, onClick: () => exportPack(p) },
      p.loader === 'horizon' ? null : { label: T('vc.menu'), icon: Icons.versions, onClick: () => changeVersionDialog(p) },
      { label: T('home.duplicate'), icon: Icons.copy, onClick: () => duplicate(p) },
      { label: T('common.openFolder'), icon: Icons.folder, onClick: () => api.profiles.openFolder(p.id) },
      '-',
      { label: T('common.rename'), icon: Icons.edit, onClick: () => rename(p) },
      { label: T('profile.changeIcon'), icon: Icons.imageEdit, onClick: () => changeIcon(p) },
      { label: T('common.delete'), icon: Icons.trash, danger: true, onClick: () => removeProfile(p) },
    ]);
  }

  // ---------------------------------------------------------------- eylemler
  async function launchProfile(p) {
    if (!State.account) {
      toast(T('profile.needAccount'), 'err');
      window.Views.accounts.open();
      return;
    }
    try {
      State.progress.set(p.id, { stage: '', percent: 1 });
      refreshCard(p.id); // anında dönen halka + karartma
      await api.game.launch(p.id);
    } catch (e) {
      State.progress.delete(p.id);
      refreshCard(p.id);
      // İptal kullanıcının kendi isteği; hata gibi gösterme.
      if (!/iptal|cancel/i.test(e.message || '')) toast(e.message, 'err', T('profile.launchFailed'), 8000);
    }
  }

  async function stopProfile(p) {
    await api.game.stop(p.id);
    // Açılış iptal edildiyse "exit" olayı gelmeyebilir; kartı hemen boşalt.
    if (!State.running.has(p.id)) {
      State.progress.delete(p.id);
      refreshCard(p.id);
    }
  }

  async function rename(p) {
    const name = await promptDialog({ title: T('common.rename'), label: T('common.name'), value: p.name });
    if (!name) return;
    await api.profiles.update(p.id, { name });
    await window.UI.loadProfiles();
    paint();
  }

  /** Profil simgesini değiştirir (kitaplık ve profil sayfası ortak kullanır). */
  function changeIcon(p, after) {
    const input = el('input', { type: 'file', accept: 'image/*' });
    input.addEventListener('change', () => {
      const f = input.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = async () => {
        const dataUrl = await cropToPng(r.result, 256);
        if (!dataUrl) return;
        await api.profiles.update(p.id, { iconData: dataUrl });
        await window.UI.loadProfiles();
        if (after) after();
        else paint();
      };
      r.readAsDataURL(f);
    });
    input.click();
  }

  async function duplicate(p) {
    const name = await promptDialog({
      title: T('home.duplicate'),
      label: T('common.name'),
      value: p.name + ' ' + T('home.copySuffix'),
    });
    if (!name) return;
    await withGhost('creating', { name, sub: `${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}` }, async (key, report) => {
      report(35);
      try {
        await api.profiles.duplicate(p.id, name);
        report(100);
      } catch (e) {
        toast(e.message, 'err');
      }
    });
  }

  async function removeProfile(p) {
    const ok = await confirmDialog({
      title: T('common.delete'),
      message: T('home.deleteConfirm', { name: p.name }),
      confirmText: T('common.delete'),
      danger: true,
    });
    if (!ok) return;
    /**
     * Kartı hemen hayalete çevir, silme bitince listeden düşsün. profileId
     * vermek şart: yoksa silme sürerken hem gerçek kart hem hayalet görünüp
     * profil iki kez listeleniyordu.
     */
    await withGhost(
      'deleting',
      {
        name: p.name,
        sub: `${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}`,
        iconUrl: p.iconUrl,
        profileId: p.id,
      },
      async (key, report) => {
        report(40);
        try {
          await api.profiles.remove(p.id, true);
          report(100);
        } catch (e) {
          toast(e.message, 'err');
        }
      }
    );
  }



  // ---------------------------------------------------------------- dışa aktarma
  /** Dışa aktarmada varsayılan olarak işaretli gelen klasörler. */
  const EXPORT_DEFAULTS = ['mods', 'resourcepacks', 'datapacks', 'config', 'shaderpacks'];

  async function exportPack(p) {
    /* Tek biçim: ParrotModL'ün kendi paketi. Seçici kaldırıldı. */
    const format = 'pmlpack';
    const verInput = el('input', { class: 'input', value: '1.0.0' });

    const subtitle = el('p', { text: p.name + ' → .pmlpack', style: { color: 'var(--text-2)' } });
    const formatHint = el('p', {
      style: { fontSize: '12px', color: 'var(--text-3)', lineHeight: '1.6' },
      text: T('export.hint.pmlpack'),
    });

    /**
     * Sabit iki onay kutusu yerine profilin kökündeki her şey listeleniyor;
     * kullanıcı neyi paketleyeceğini tek tek seçiyor. Mod ve ayar klasörleri
     * varsayılan olarak işaretli geliyor.
     */
    const picked = new Set();
    const listHost = el('div', { class: 'export-list' }, spinnerBlock());
    let entries = [];
    try {
      entries = await api.profiles.listFiles(p.id, '');
    } catch (e) {
      listHost.innerHTML = '';
      listHost.appendChild(el('div', { class: 'sub', text: e.message }));
    }
    entries.sort((x, y) => (x.dir === y.dir ? x.name.localeCompare(y.name) : x.dir ? -1 : 1));
    for (const en of entries) if (EXPORT_DEFAULTS.includes(en.name)) picked.add(en.rel);

    const paintExportList = () => {
      listHost.innerHTML = '';
      if (!entries.length) {
        listHost.appendChild(el('div', { class: 'sub', text: T('files.empty') }));
        return;
      }
      for (const en of entries) {
        const box = el('input', {
          type: 'checkbox',
          class: 'row-check',
          checked: picked.has(en.rel),
          onChange: (e) => {
            if (e.target.checked) picked.add(en.rel);
            else picked.delete(en.rel);
            count.textContent = T('export.picked', { n: picked.size });
          },
        });
        listHost.appendChild(
          el(
            'label',
            { class: 'export-row' },
            box,
            el('span', { class: 'ph', html: en.dir ? Icons.folder : Icons.file }),
            el('span', { class: 'nm', text: en.name }),
            el('span', { class: 'sub', text: en.dir ? T('files.folder') : window.UI.fmtBytes(en.size) })
          )
        );
      }
    };
    const count = el('div', { class: 'sub', text: T('export.picked', { n: picked.size }) });
    paintExportList();

    const m = modal({
      title: T('export.title'),
      width: 'md',
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        subtitle,
        formatHint,
        el('div', { class: 'field' }, el('label', { text: T('export.version') }), verInput),
        el(
          'div',
          { class: 'field' },
          el('label', { text: T('export.contents') }),
          el('div', { class: 'sub', text: T('export.contentsHint') }),
          listHost,
          count
        )
      ),
      footer: [
        el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }),
        el('button', {
          class: 'btn primary',
          text: T('export.run'),
          onClick: async () => {
            m.close();
            const kill = toast(T('export.working'), 'info', null, 120000);
            try {
              const res = await api.profiles.exportPack(p.id, {
                format,
                // Seçim tamamen listeden geliyor; sabit bayraklar kapalı.
                includeConfigs: false,
                includeSaves: false,
                extraOverrides: [...picked],
                version: verInput.value || '1.0.0',
              });
              kill();
              if (res) {
                toast(
                  `${res.files} ${T('export.linkedFiles')} + ${res.overrides} ${T('export.embeddedFiles')}`,
                  'ok',
                  T('export.done') + ' (.' + res.format + ')'
                );
              }
            } catch (e) {
              kill();
              toast(e.message, 'err');
            }
          },
        }),
      ],
    });
  }

  // ---------------------------------------------------------------- tip seçimi
  /** @param {boolean} brand marka logosu ise kendi rengini korusun */
  function optionCard(icon, title, desc, onClick, brand) {
    return el(
      'button',
      { class: 'option-card', onClick },
      el('span', { class: 'oc-ic' + (brand ? ' brand' : ''), html: icon }),
      el('span', { class: 'oc-body' }, el('b', { text: title }), el('span', { text: desc })),
      el('span', { class: 'oc-go', html: Icons.forward })
    );
  }

  function pickInstanceType() {
    const m = modal({
      title: T('create.pick'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '10px' } },
        optionCard(Icons.sparkle, T('create.new'), T('create.newHint'), () => {
          m.close();
          createProfileDialog();
        }),
        optionCard(Icons.importPack, T('create.import'), T('create.importHint'), () => {
          m.close();
          importPack();
        }),
        optionCard(Icons.cloud, T('create.pull'), T('create.pullHint'), () => {
          m.close();
          pullModpacks();
        }),
        optionCard(Icons.horizon, T('hz.option'), T('hz.optionHint'), () => {
          m.close();
          createHorizonDialog();
        })
      ),
    });
    return m;
  }

  /** Horizon: Rust ile yazılmış Minecraft 26.3. Sürüm seçilip profil olarak eklenir. */
  async function createHorizonDialog() {
    const list = el('div', { class: 'hz-builds' }, spinnerBlock(T('common.loading')));
    const nameInput = el('input', { class: 'input', value: 'Horizon' });
    let picked = null;
    const createBtn = el('button', {
      class: 'btn primary',
      text: T('hz.create'),
      disabled: true,
      onClick: async () => {
        if (!picked) return;
        createBtn.disabled = true;
        try {
          const p = await api.horizon.create({ name: nameInput.value.trim() || 'Horizon', tag: picked });
          m.close();
          await window.UI.loadProfiles();
          if (State.route === 'home') window.UI.refreshRoute();
          toast(T('hz.created'), 'ok', p.name);
        } catch (e) {
          createBtn.disabled = false;
          toast(e.message, 'err', T('hz.option'), 10000);
        }
      },
    });
    const acc = State.account;
    const m = modal({
      title: T('hz.title'),
      subtitle: T('hz.subtitle'),
      width: 'wide',
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        acc && acc.type === 'microsoft' ? null : el('div', { class: 'hz-warn', text: T('hz.needMicrosoft') }),
        el('div', { class: 'srv-hint', text: T('hz.about') }),
        el('div', { class: 'field' }, el('label', { text: T('common.name') }), nameInput),
        el('div', { class: 'field' }, el('label', { text: T('hz.pickBuild') }), list)
      ),
      footer: [el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }), createBtn],
    });
    try {
      const builds = await api.horizon.builds();
      list.innerHTML = '';
      if (!builds.length) list.appendChild(el('div', { class: 'srv-hint', text: T('hz.noBuilds') }));
      for (const b of builds) {
        const row = el(
          'button',
          {
            class: 'row-item hz-build',
            onClick: () => {
              picked = b.tag;
              [...list.children].forEach((c) => c.classList.toggle('sel', c === row));
              createBtn.disabled = false;
            },
          },
          el(
            'div',
            { class: 'info' },
            el('div', { class: 'nm', text: b.latest ? T('hz.latest') : b.tag }),
            el('div', { class: 'sub', text: [b.date ? window.UI.fmtDate(b.date) : '', window.UI.fmtBytes(b.size), b.outdated ? T('hz.outdated') : b.latest ? T('hz.latestHint') : T('hz.keptWeek')].filter(Boolean).join(' · ') })
          ),
          b.latest ? el('span', { class: 'chip', text: T('hz.recommended') }) : null
        );
        list.appendChild(row);
        if (b.latest && !picked) row.click();
      }
    } catch (e) {
      list.innerHTML = '';
      list.appendChild(emptyState(Icons.alert, T('common.error'), e.message));
    }
  }

  // ---------------------------------------------------------------- aktarma
  async function importPack() {
    let file = null;
    try {
      file = await api.profiles.pickPackFile();
    } catch (e) {
      toast(e.message, 'err');
      return;
    }
    return importPackFile(file);
  }

  /** Dosya yolu belli olan paketi aktarır (çift tıklama akışı da bunu kullanır). */
  async function importPackFile(file) {
    if (!file) return;
    const base = String(file).split(/[\\/]/).pop();
    await withGhost('importing', { name: base.replace(/\.[^.]+$/, ''), sub: base }, async (key, report) => {
      try {
        const p = await api.profiles.importPack(file, key);
        report(100);
        if (p) {
          toast(p.name, 'ok', T('home.state.importing'));
          setTimeout(() => go('profile', p.id), 200);
        }
      } catch (e) {
        toast(e.message, 'err', T('create.import'), 9000);
      }
    });
  }

  // ---------------------------------------------------------------- paket çekme
  function pullModpacks() {
    const m = modal({
      title: T('create.pullSource'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '10px' } },
        optionCard(
          Icons.curseforge,
          'CurseForge',
          'CurseForge App',
          () => {
            m.close();
            scanPacks('curseforge');
          },
          true
        ),
        optionCard(
          Icons.modrinth,
          'Modrinth',
          'Modrinth App',
          () => {
            m.close();
            scanPacks('modrinth');
          },
          true
        )
      ),
    });
  }

  async function scanPacks(source, manualDir) {
    const body = el('div', {}, window.UI.spinnerBlock(T('create.pullScanning')));
    const footer = el('div', { style: { display: 'flex', gap: '8px' } });
    const m = modal({
      title: T('create.pull'),
      subtitle: source === 'curseforge' ? 'CurseForge' : 'Modrinth',
      width: 'wide',
      body,
      footer: [footer],
    });

    let found = [];
    try {
      found = await api.profiles.scanExternalPacks(source, manualDir || null);
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(emptyState(Icons.alert, T('create.pullNone'), e.message));
      return;
    }

    if (!found.length) {
      body.innerHTML = '';
      body.appendChild(
        emptyState(
          Icons.package,
          T('create.pullNone'),
          T('create.pullNoneHint'),
          el('button', {
            class: 'btn',
            style: { marginTop: '8px' },
            html: Icons.folder + `<span>${T('create.pullPickFolder')}</span>`,
            onClick: async () => {
              const dir = await api.settings.pickFolder(T('create.pullPickFolder'));
              if (!dir) return;
              m.close();
              scanPacks(source, dir);
            },
          })
        )
      );
      return;
    }

    const selected = new Set();
    const list = el('div', { class: 'row-list' });
    const countLbl = el('div', {
      style: { fontSize: '12.5px', color: 'var(--text-3)', marginBottom: '10px' },
      text: T('create.pullFound', { n: found.length }),
    });

    const importBtn = el('button', {
      class: 'btn primary',
      text: T('create.pullImport'),
      disabled: true,
      onClick: async () => {
        const picked = found.filter((f) => selected.has(f.path));
        m.close();
        for (const pack of picked) {
          await withGhost('importing', { name: pack.name, sub: pack.mcVersion || '', iconUrl: pack.iconUrl }, async (key, report) => {
            try {
              const p = await api.profiles.importExternalPack(pack.path, key);
              report(100);
              if (p) toast(p.name, 'ok', T('home.state.importing'));
            } catch (e) {
              toast(pack.name + ': ' + e.message, 'err', T('create.pull'), 9000);
            }
          });
        }
      },
    });

    const updateCount = () => {
      countLbl.textContent = selected.size
        ? T('create.pullSelected', { n: selected.size })
        : T('create.pullFound', { n: found.length });
      importBtn.disabled = selected.size === 0;
    };

    for (const f of found) {
      const check = el('input', { type: 'checkbox' });
      const row = el(
        'label',
        {
          class: 'row-item clickable',
          style: { cursor: 'pointer' },
        },
        check,
        f.iconUrl ? el('img', { src: f.iconUrl, alt: '' }) : el('div', { class: 'ph', html: Icons.cube }),
        el(
          'div',
          { class: 'info' },
          el('div', { class: 'nm', text: f.name }),
          el('div', {
            class: 'sub',
            text: [f.mcVersion, f.loader, f.modCount ? f.modCount + ' mod' : null].filter(Boolean).join(' · '),
          })
        )
      );
      check.addEventListener('change', () => {
        if (check.checked) selected.add(f.path);
        else selected.delete(f.path);
        updateCount();
      });
      list.appendChild(row);
    }

    body.innerHTML = '';
    body.appendChild(countLbl);
    body.appendChild(list);
    footer.appendChild(el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }));
    footer.appendChild(importBtn);
  }

  // ---------------------------------------------------------------- oluşturma
  async function createProfileDialog(preset = {}) {
    const state = {
      name: preset.name || '',
      loader: preset.loader || 'fabric',
      mcVersion: preset.mcVersion || '',
      loaderVersion: '',
      iconData: '',
      showSnapshots: false,
    };

    const nameInput = el('input', { class: 'input', placeholder: T('create.namePlaceholder'), value: state.name });
    const loaderRow = el('div', { class: 'seg', style: { flexWrap: 'wrap' } });
    const mcSelect = el('select', { class: 'select' });
    const loaderSelect = el('select', { class: 'select' });
    const loaderField = el('div', { class: 'field' }, el('label', { text: T('create.loaderVersion') }), loaderSelect);
    const snapCheck = el('input', { type: 'checkbox' });
    const snapToggle = el(
      'label',
      { style: { display: 'flex', gap: '9px', alignItems: 'center', fontSize: '12.5px', color: 'var(--text-2)', cursor: 'pointer' } },
      snapCheck,
      el('span', { text: T('create.showSnapshots') })
    );

    const iconPreview = el('div', {
      style: {
        width: '72px',
        height: '72px',
        borderRadius: '16px',
        background: 'var(--surface-3)',
        display: 'grid',
        placeItems: 'center',
        color: 'var(--text-3)',
        fontWeight: 800,
        fontSize: '26px',
        backgroundSize: 'cover',
        flex: 'none',
        overflow: 'hidden',
      },
      text: '?',
    });
    const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () =>
        cropToPng(r.result, 256).then((dataUrl) => {
          state.iconData = dataUrl;
          iconPreview.textContent = '';
          iconPreview.style.backgroundImage = `url("${dataUrl}")`;
        });
      r.readAsDataURL(f);
    });

    nameInput.addEventListener('input', () => {
      state.name = nameInput.value;
      if (!state.iconData) iconPreview.textContent = (state.name[0] || '?').toUpperCase();
    });

    for (const l of ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt']) {
      loaderRow.appendChild(
        el('button', {
          class: state.loader === l ? 'active' : '',
          text: window.UI.LOADER_LABEL[l],
          onClick: (e) => {
            state.loader = l;
            /* Loader değişince eski sürüm HEMEN düşmeli: Fabric'in 0.19.5'i
               Forge profiline yazılıp indirme adresini 404 yapıyordu. */
            state.loaderVersion = '';
            loaderSelect.innerHTML = '<option value="">-</option>';
            [...loaderRow.children].forEach((c) => c.classList.toggle('active', c === e.currentTarget));
            loadVersions();
          },
        })
      );
    }

    const err = el('div', { style: { color: 'var(--red)', fontSize: '12.5px', display: 'none' } });
    let allVersions = [];
    /* Geç gelen bir yanıt yenisinin üzerine yazmasın. */
    let reqSeq = 0;
    let knownLoaderVersions = [];

    async function loadVersions() {
      mcSelect.innerHTML = `<option>${window.UI.esc(T('common.loading'))}</option>`;
      loaderSelect.innerHTML = '<option>-</option>';
      loaderField.style.display = state.loader === 'vanilla' ? 'none' : '';
      try {
        if (!allVersions.length || snapCheck.checked !== state.showSnapshots) {
          state.showSnapshots = snapCheck.checked;
          allVersions = await api.mc.versions(state.showSnapshots);
        }
        const supported = state.loader === 'vanilla' ? null : await api.mc.loaderGameVersions(state.loader);
        const list = supported ? allVersions.filter((v) => supported.includes(v.id)) : allVersions;
        mcSelect.innerHTML = '';
        if (!list.length) {
          mcSelect.innerHTML = `<option>${window.UI.esc(T('create.noLoader'))}</option>`;
          state.mcVersion = '';
          state.loaderVersion = '';
          return;
        }
        for (const v of list.slice(0, 400)) {
          mcSelect.appendChild(el('option', { value: v.id, text: v.id + (v.type !== 'release' ? ` (${v.type})` : '') }));
        }
        if (state.mcVersion && list.some((v) => v.id === state.mcVersion)) mcSelect.value = state.mcVersion;
        state.mcVersion = mcSelect.value;
        await loadLoaderVersions();
      } catch (e) {
        mcSelect.innerHTML = '<option>-</option>';
        state.loaderVersion = '';
        err.style.display = 'block';
        err.textContent = T('create.versionFailed') + ': ' + e.message;
      }
    }

    async function loadLoaderVersions() {
      if (state.loader === 'vanilla') {
        state.loaderVersion = '';
        return;
      }
      loaderSelect.innerHTML = `<option>${window.UI.esc(T('common.loading'))}</option>`;
      const myReq = ++reqSeq;
      const askedLoader = state.loader;
      state.loaderVersion = '';
      try {
        const list = await api.mc.loaderVersions(state.loader, state.mcVersion);
        // arada başka bir loader/sürüm seçildiyse bu yanıtı yok say
        if (myReq !== reqSeq || askedLoader !== state.loader) return;
        loaderSelect.innerHTML = '';
        if (!list.length) {
          loaderSelect.innerHTML = `<option value="">${window.UI.esc(T('create.noLoader'))}</option>`;
          return;
        }
        for (const l of list.slice(0, 200)) loaderSelect.appendChild(el('option', { value: l.version, text: l.label }));
        const stable = list.find((l) => l.stable);
        loaderSelect.value = (stable || list[0]).version;
        state.loaderVersion = loaderSelect.value;
        knownLoaderVersions = list.map((l) => l.version);
      } catch {
        if (myReq !== reqSeq) return;
        loaderSelect.innerHTML = '<option value="">-</option>';
      }
    }

    mcSelect.addEventListener('change', () => {
      state.mcVersion = mcSelect.value;
      loadLoaderVersions();
    });
    loaderSelect.addEventListener('change', () => (state.loaderVersion = loaderSelect.value));
    snapCheck.addEventListener('change', () => {
      allVersions = [];
      loadVersions();
    });

    const body = el(
      'div',
      { style: { display: 'grid', gap: '16px' } },
      el(
        'div',
        { style: { display: 'flex', gap: '16px', alignItems: 'center' } },
        el(
          'div',
          { style: { display: 'grid', gap: '6px', justifyItems: 'center' } },
          iconPreview,
          el('button', { class: 'btn sm ghost', text: T('create.pickImage'), onClick: () => fileInput.click() }),
          fileInput
        ),
        el('div', { class: 'field', style: { flex: 1 } }, el('label', { text: T('create.profileName') }), nameInput)
      ),
      el('div', { class: 'field' }, el('label', { text: T('common.loader') }), loaderRow),
      el(
        'div',
        { class: 'grid-2' },
        el('div', { class: 'field' }, el('label', { text: T('common.mcVersion') }), mcSelect, snapToggle),
        loaderField
      ),
      err
    );

    const m = modal({
      title: T('create.title'),
      subtitle: T('create.subtitle'),
      body,
      footer: [
        el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }),
        el('button', {
          class: 'btn primary',
          text: T('common.create'),
          onClick: async (e) => {
            if (!state.name.trim()) return fail(T('create.nameRequired'));
            if (!state.mcVersion) return fail(T('create.versionRequired'));
            if (state.loader !== 'vanilla' && !state.loaderVersion) return fail(T('create.loaderRequired'));
            /* Seçilen sürüm gerçekten bu loader'a mı ait? (Liste değişirken
               eski bir değer kalmış olabilir.) */
            if (
              state.loader !== 'vanilla' &&
              knownLoaderVersions.length &&
              !knownLoaderVersions.includes(state.loaderVersion)
            ) {
              return fail(T('create.loaderMismatch'));
            }
            m.close();
            await withGhost(
              'creating',
              {
                name: state.name.trim(),
                sub: `${window.UI.LOADER_LABEL[state.loader]} ${state.mcVersion}`,
                iconUrl: state.iconData,
              },
              async (key, report) => {
                report(30);
                try {
                  const p = await api.profiles.create({
                    name: state.name.trim(),
                    mcVersion: state.mcVersion,
                    loader: state.loader,
                    loaderVersion: state.loaderVersion,
                    iconData: state.iconData || undefined,
                  });
                  report(100);
                  setTimeout(() => go('profile', p.id), 150);
                } catch (ex) {
                  toast(ex.message, 'err');
                }
              }
            );
          },
        }),
      ],
    });

    function fail(msg) {
      err.style.display = 'block';
      err.textContent = msg;
    }

    setTimeout(() => nameInput.focus(), 60);
    loadVersions();
  }

  function cropToPng(dataUrl, size) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const ctx = c.getContext('2d');
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }

  /**
   * "Versiyon Değiştir": profilin seçilen Minecraft sürümünde bir kopyası
   * oluşturulur, modlar yeni sürüme uyan sürümleriyle yeniden indirilir.
   */
  async function changeVersionDialog(p) {
    const hasLoader = p.loader && p.loader !== 'vanilla';
    const mcSel = el('select', { class: 'select' });
    const lvSel = el('select', { class: 'select' });
    const nameInput = el('input', { class: 'input', value: p.name });
    let seq = 0;
    const loadLoader = async () => {
      if (!hasLoader) return;
      const my = ++seq;
      lvSel.innerHTML = `<option>${window.UI.esc(T('common.loading'))}</option>`;
      lvSel.disabled = true;
      try {
        const list = await api.mc.loaderVersions(p.loader, mcSel.value);
        if (my !== seq) return;
        lvSel.innerHTML = '';
        const best = list.find((l) => l.stable) || list[0];
        for (const l of list) lvSel.appendChild(el('option', { value: l.version, text: l.label || l.version, selected: best && l.version === best.version ? 'selected' : null }));
        if (!list.length) lvSel.appendChild(el('option', { value: '', text: T('vc.noLoader') }));
        lvSel.disabled = !list.length;
      } catch {
        if (my === seq) lvSel.innerHTML = `<option value="">${window.UI.esc(T('common.error'))}</option>`;
      }
    };
    mcSel.addEventListener('change', () => {
      nameInput.value = `${p.name} ${mcSel.value}`;
      loadLoader();
    });
    mcSel.innerHTML = `<option>${window.UI.esc(T('common.loading'))}</option>`;
    (async () => {
      try {
        let vers = (await api.mc.versions(false)).map((v) => v.id);
        if (hasLoader) {
          const ok = new Set(((await api.mc.loaderGameVersions(p.loader)) || []).map(String));
          if (ok.size) vers = vers.filter((v) => ok.has(v));
        }
        mcSel.innerHTML = '';
        for (const v of vers) {
          if (v === p.mcVersion) continue;
          mcSel.appendChild(el('option', { value: v, text: v }));
        }
        nameInput.value = `${p.name} ${mcSel.value}`;
        loadLoader();
      } catch (e) {
        toast(e.message, 'err');
      }
    })();

    const startBtn = el('button', {
      class: 'btn primary',
      text: T('vc.start'),
      onClick: async () => {
        if (!mcSel.value || (hasLoader && !lvSel.value)) return toast(T('vc.pick'), 'err');
        m.close();
        runChange(p, { mcVersion: mcSel.value, loaderVersion: hasLoader ? lvSel.value : '', name: nameInput.value.trim() });
      },
    });
    const m = modal({
      title: T('vc.title'),
      subtitle: T('vc.subtitle', { name: p.name, v: p.mcVersion }),
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el('div', { class: 'field' }, el('label', { text: T('vc.mcVersion') }), mcSel),
        hasLoader ? el('div', { class: 'field' }, el('label', { text: T('vc.loaderVersion', { loader: window.UI.LOADER_LABEL[p.loader] || p.loader }) }), lvSel) : null,
        el('div', { class: 'field' }, el('label', { text: T('vc.newName') }), nameInput),
        el('div', { class: 'srv-hint', text: T('vc.hint') })
      ),
      footer: [el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }), startBtn],
    });
  }

  async function runChange(p, opts) {
    const taskId = Math.random().toString(36).slice(2);
    const stage = el('div', { class: 'srv-hint', text: T('vc.preparing') });
    const bar = el('div', { class: 'bar' }, el('i', { style: { width: '0%' } }));
    const pm = modal({
      title: T('vc.working', { v: opts.mcVersion }),
      subtitle: p.name,
      body: el('div', { style: { display: 'grid', gap: '10px' } }, bar, stage),
      closeOnBackdrop: false,
    });
    const off = api.on('version:progress', (x) => {
      if (x.taskId !== taskId) return;
      if (x.stage) stage.textContent = x.stage;
      if (x.percent != null) bar.querySelector('i').style.width = Math.round(x.percent) + '%';
    });
    let r;
    try {
      r = await api.profiles.changeVersion(p.id, { ...opts, taskId });
    } catch (e) {
      off();
      pm.close();
      toast(e.message, 'err', T('vc.failed'), 10000);
      return;
    }
    off();
    pm.close();
    await window.UI.loadProfiles();
    if (State.route === 'home') window.UI.refreshRoute();
    // sonuç penceresi: kurulanlar ve kurulamayanlar
    const list = el('div', { class: 'vc-result' });
    list.appendChild(el('div', { class: 'vc-sum' }, el('span', { class: 'vc-ok', text: T('vc.okN', { n: r.ok.length }) }), el('span', { class: r.failed.length ? 'vc-bad' : 'vc-ok', text: T('vc.failedN', { n: r.failed.length }) })));
    if (r.failed.length) {
      list.appendChild(el('h4', { text: T('vc.failedTitle') }));
      for (const f of r.failed) list.appendChild(el('div', { class: 'vc-row bad' }, el('b', { text: f.name }), el('small', { text: f.reason })));
    }
    if (r.ok.length) {
      list.appendChild(el('h4', { text: T('vc.okTitle') }));
      for (const o of r.ok) list.appendChild(el('div', { class: 'vc-row' }, el('b', { text: o.name }), el('small', { text: [o.version, o.note].filter(Boolean).join(' · ') })));
    }
    const rm = modal({
      title: T('vc.doneTitle'),
      subtitle: r.profile.name,
      width: 'wide',
      body: list,
      footer: [
        el('button', { class: 'btn', html: Icons.file + `<span>${window.UI.esc(T('vc.openLog'))}</span>`, onClick: () => api.app.openPath(r.logFile) }),
        el('button', {
          class: 'btn primary',
          text: T('vc.openProfile'),
          onClick: () => {
            rm.close();
            go('profile', r.profile.id);
          },
        }),
      ],
    });
  }

  window.Views.home = {
    createHorizonDialog,
    changeVersionDialog,
    render,
    createProfileDialog,
    pickInstanceType,
    cropToPng,
    changeIcon,
    importPackFile,
    exportPackDialog: exportPack,
    setViewMode,
  };
})();
