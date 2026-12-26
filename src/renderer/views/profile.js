/* Profil sayfası: içerik, dosyalar, dünyalar, günlük */
(function () {
  const {
    el,
    T,
    toast,
    modal,
    confirmDialog,
    promptDialog,
    go,
    emptyState,
    spinnerBlock,
    fmtBytes,
    fmtAgo,
    fmtPlaytime,
    loaderChip,
    sourceChip,
    contextMenu,
    debounce,
    fmtDate,
    toggleRow,
  } = window.UI;
  const api = window.api;
  const State = window.State;

  let profile = null;
  let logLines = [];
  let activeTab = 'content';
  let filesPath = ''; // dosya gezgininde bulunulan göreli klasör
  let logPick = null; // seçili günlük: '@live' veya dosya adı (null = en yenisi)
  let contentSort = 'name-asc'; // içerik sıralaması
  const contentTypes = new Set(); // boş = Hepsi
  const contentStates = new Set(); // 'enabled' / 'disabled'
  const updates = new Map(); // uid -> { versionId, latest }
  const checking = new Set(); // sürüm sorgulanan / güncellenen içerikler
  let autoChecked = null; // güncellemesi kendiliğinden sorulan profil


  const TABS = [
    { id: 'content', key: 'profile.tab.content', icon: () => Icons.package },
    { id: 'files', key: 'profile.tab.files', icon: () => Icons.folder },
    { id: 'worlds', key: 'profile.tab.worlds', icon: () => Icons.world },
    { id: 'logs', key: 'profile.tab.logs', icon: () => Icons.terminal },
  ];

  async function render(host, profileId) {
    profile = await api.profiles.get(profileId);
    filesPath = '';
    const running = State.running.has(profile.id);

    // ---------- başlık ----------
    const art = el('div', { class: 'art' });
    if (profile.iconUrl) art.appendChild(el('img', { src: profile.iconUrl, alt: '' }));
    else art.textContent = (profile.name[0] || '?').toUpperCase();

    const playBtn = el('button', {
      id: 'launch-btn',
      class: 'btn ' + (running ? 'danger' : 'primary'),
      html: (running ? Icons.stop : Icons.play) + `<span>${running ? T('profile.stop') : T('profile.play')}</span>`,
      onClick: (e) =>
        State.running.has(profile.id) || e.currentTarget.querySelector('.spinner') ? stop() : launch(),
    });

    host.appendChild(
      el(
        'div',
        { class: 'inst-header' },
        art,
        el(
          'div',
          { class: 'info' },
          el('h1', { text: profile.name, title: profile.name }),
          el(
            'div',
            { class: 'inst-meta' },
            el('span', { html: loaderChip(profile.loader) }),
            el('span', { text: profile.mcVersion }),
            profile.loaderVersion ? el('i', { class: 'dot-sep' }) : null,
            profile.loaderVersion ? el('span', { text: profile.loaderVersion }) : null,
            el('i', { class: 'dot-sep' }),
            el('span', { text: fmtPlaytime(profile.playTime) }),
            el('i', { class: 'dot-sep' }),
            el('span', { text: profile.lastPlayed ? fmtAgo(profile.lastPlayed) : T('home.neverPlayed') })
          )
        ),
        el(
          'div',
          { class: 'inst-actions' },
          playBtn,
          el('button', {
            class: 'btn icon',
            html: Icons.settings,
            title: T('profile.settings'),
            onClick: openSettings,
          }),
          el('button', {
            class: 'btn icon',
            html: Icons.dots,
            title: T('common.options'),
            onClick: (e) => menu(e),
          })
        )
      )
    );

    // ---------- ilerleme ----------
    const progWrap = el('div', { style: { display: 'none', marginBottom: '16px' } });
    const progText = el('div', { style: { fontSize: '12.5px', color: 'var(--text-2)', marginBottom: '6px' } });
    const progBar = el('div', { class: 'bar' }, el('i', { style: { width: '0%' } }));
    progWrap.appendChild(progText);
    progWrap.appendChild(progBar);
    host.appendChild(progWrap);

    // ---------- sekmeler ----------
    const tabs = el('div', { class: 'tabs' });
    const pane = el('div', {});
    const tabButtons = {};
    for (const t of TABS) {
      const b = el('button', {
        class: 'tab' + (activeTab === t.id ? ' active' : ''),
        html: t.icon() + `<span>${window.UI.esc(T(t.key))}</span>`,
        onClick: () => selectTab(t.id),
      });
      tabButtons[t.id] = b;
      tabs.appendChild(b);
    }
    host.appendChild(tabs);
    host.appendChild(pane);

    async function selectTab(id) {
      activeTab = id;
      for (const [k, b] of Object.entries(tabButtons)) b.classList.toggle('active', k === id);
      pane.innerHTML = '';
      pane.appendChild(spinnerBlock());
      const fn = { content: tabContent, files: tabFiles, worlds: tabWorlds, logs: tabLog }[id];
      let node;
      try {
        node = await fn();
      } catch (e) {
        node = emptyState(Icons.alert, T('common.error'), e.message);
      }
      if (activeTab !== id) return; // hızlı sekme değişiminde eski sonucu basma
      pane.innerHTML = '';
      pane.appendChild(node);
    }
    window.Views.profile._refreshTab = () => selectTab(activeTab);
    selectTab(activeTab);

    // ---------- sürükle-bırak ----------
    /**
     * Dosya gezgininden sayfaya bırakılan dosyalar açık sekmeye göre yerleşir:
     * İçerik → mods / resourcepacks / shaderpacks (seçili süzgece ya da türe göre),
     * Dosyalar → o an açık klasör, Dünyalar → saves.
     */
    const dropZone = el('div', { class: 'drop-zone' }, el('div', { class: 'dz-card' }));
    host.appendChild(dropZone);
    let dragDepth = 0;
    const isFileDrag = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
    const dropPrefer = () => (contentTypes.size === 1 ? [...contentTypes][0] : '');
    const packLocked = () => !!(profile.modpack && profile.modpack.locked);
    const dropBlocked = () => activeTab === 'logs' || (activeTab === 'content' && packLocked());
    const dropLabel = () => {
      if (activeTab === 'content' && packLocked()) return T('pack.dropLocked');
      if (activeTab === 'files') return T('profile.dropFiles', { dir: filesPath || '/' });
      if (activeTab === 'worlds') return T('profile.dropWorlds');
      if (activeTab === 'logs') return T('profile.dropNotHere');
      const pref = dropPrefer();
      return pref ? T('profile.dropInto', { dir: { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' }[pref] }) : T('profile.dropContent');
    };
    const onEnter = (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      dropZone.querySelector('.dz-card').innerHTML = Icons.upload + `<b>${window.UI.esc(dropLabel())}</b>`;
      dropZone.classList.toggle('blocked', dropBlocked());
      dropZone.classList.add('on');
    };
    const onOver = (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dropBlocked() ? 'none' : 'copy';
    };
    const onLeave = (e) => {
      if (!isFileDrag(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) dropZone.classList.remove('on');
    };
    const onDrop = async (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth = 0;
      dropZone.classList.remove('on');
      if (dropBlocked()) return;
      const mode = activeTab === 'files' ? 'files' : activeTab === 'worlds' ? 'worlds' : 'content';
      try {
        // FileList köprüden kopyalanamıyor ("could not be cloned"); tek tek File olarak gönder
        const files = Array.from(e.dataTransfer.files || []);
        const r = await api.profiles.dropFiles(profile.id, { mode, rel: filesPath, prefer: dropPrefer() }, files);
        if (r.added) toast(T('profile.dropped', { n: r.added, dir: r.dirs.join(', ') }), 'ok');
        if (r.skipped.length) toast(T('profile.dropSkipped', { names: r.skipped.slice(0, 4).join(', ') }), 'err');
        if (r.added) selectTab(activeTab);
      } catch (err) {
        toast(err.message, 'err');
      }
    };
    host.addEventListener('dragenter', onEnter);
    host.addEventListener('dragover', onOver);
    host.addEventListener('dragleave', onLeave);
    host.addEventListener('drop', onDrop);
    const offDrop = () => {
      host.removeEventListener('dragenter', onEnter);
      host.removeEventListener('dragover', onOver);
      host.removeEventListener('dragleave', onLeave);
      host.removeEventListener('drop', onDrop);
    };

    // ---------- olaylar ----------
    const offProg = api.on('task:progress', (p) => {
      if (p.profileId && p.profileId !== profile.id) return;
      progWrap.style.display = 'block';
      progText.textContent = (p.stage || '') + (p.detail ? ' — ' + p.detail : '');
      progBar.firstElementChild.style.width = (p.percent || 0) + '%';
    });
    const offDone = api.on('task:done', () => setTimeout(() => (progWrap.style.display = 'none'), 700));
    const offGame = api.on('game:event', (evt) => {
      if (evt.profileId !== profile.id) return;
      if (evt.type === 'status') {
        progWrap.style.display = 'block';
        progText.textContent = evt.stage || '';
        progBar.firstElementChild.style.width = (evt.percent || 0) + '%';
        if (evt.state === 'running') {
          State.running.add(profile.id);
          setBtn(true);
          setTimeout(() => (progWrap.style.display = 'none'), 1200);
        }
      } else if (evt.type === 'log') {
        const incoming = evt.lines || [evt.line];
        logLines.push(...incoming);
        if (logLines.length > 3000) logLines.splice(0, logLines.length - 3000);
        // Kayıtlı bir dosyaya bakılıyorsa canlı satırları oraya karıştırma.
        const lv = logPick === '@live' || logPick === null ? document.getElementById('log-view') : null;
        if (lv) {
          const atBottom = lv.scrollTop + lv.clientHeight >= lv.scrollHeight - 30;
          const frag = document.createDocumentFragment();
          for (const l of incoming) frag.appendChild(logLine(l));
          lv.appendChild(frag);
          while (lv.childElementCount > 3000) lv.removeChild(lv.firstElementChild);
          if (atBottom) lv.scrollTop = lv.scrollHeight;
        }
      } else if (evt.type === 'exit') {
        State.running.delete(profile.id);
        setBtn(false);
        progWrap.style.display = 'none';
        if (evt.state === 'crashed') toast(T('profile.crashed', { code: evt.code }), 'err', T('profile.crashTitle'));
      }
    });

    const setBtn = (isRunning) => setLaunchBtn(isRunning ? 'running' : 'idle');

    return () => {
      offProg();
      offDone();
      offGame();
      offDrop();
    };
  }

  function logLine(line) {
    const cls = /ERROR|Exception|SEVERE|FATAL/i.test(line) ? 'e' : /WARN/i.test(line) ? 'w' : '';
    return el('div', { class: cls, text: line });
  }

  function refreshTab() {
    if (window.Views.profile._refreshTab) window.Views.profile._refreshTab();
  }

  // ---------------------------------------------------------------- İçerik
  /**
   * İçerikler tek listede duruyor; tür ve durum ayrımı arama çubuğunun
   * altındaki süzgeç düğmeleriyle yapılıyor.
   *
   * Önemli: aç/kapat, sil, sürüm değiştir gibi işlemlerden sonra sekme baştan
   * çizilmiyor. Eskiden her işlem refreshTab() çağırıyordu; sayfa en başa
   * atlıyor, giriş animasyonları yeniden oynuyordu. Artık yalnız ilgili satır
   * yenileniyor.
   */
  const CONTENT_SORTS = ['name-asc', 'name-desc', 'added-desc', 'added-asc', 'enabled-first', 'disabled-first'];
  const FILTER_TYPES = ['mod', 'resourcepack', 'shader'];
  const FILTER_STATES = ['enabled', 'disabled'];

  /** Sekme çizildiğinde doldurulur; satır içi güncellemeler bunu kullanır. */
  let contentCtx = null;

  /**
   * Modrinth / CurseForge paketleri kilitli gelir: içerik eklenip silinemez,
   * yalnız paketin sürümü değiştirilebilir. Düzenlemek için profil
   * ayarlarından kilit açılır.
   */
  function packBanner() {
    const mp = profile.modpack;
    if (!mp) return null;
    return el(
      'div',
      { class: 'pack-banner' + (mp.locked ? ' locked' : '') },
      el('span', { class: 'pb-ic', html: mp.locked ? Icons.lock : Icons.package }),
      el(
        'div',
        { class: 'pb-tx' },
        el('b', { text: T('pack.title', { name: mp.title || profile.name }) }),
        el('small', {
          text:
            (mp.versionNumber ? T('pack.version', { v: mp.versionNumber }) + ' · ' : '') +
            (mp.locked ? T('pack.lockedHint') : T('pack.unlockedHint')),
        })
      ),
      el('button', {
        class: 'btn sm primary',
        html: Icons.versions + `<span>${window.UI.esc(T('pack.changeVersion'))}</span>`,
        onClick: () => pickPackVersion(),
      }),
      el('button', {
        class: 'btn sm',
        html: Icons.settings + `<span>${window.UI.esc(T('profile.settings'))}</span>`,
        onClick: () => openSettings(),
      })
    );
  }

  async function pickPackVersion() {
    const listHost = el('div', { class: 'pack-versions' }, spinnerBlock());
    const m = modal({ title: T('pack.changeVersion'), subtitle: profile.modpack.title || profile.name, width: 'wide', body: listHost });
    let list = [];
    try {
      list = await api.profiles.modpackVersions(profile.id);
    } catch (e) {
      listHost.innerHTML = '';
      listHost.appendChild(emptyState(Icons.alert, T('common.error'), e.message));
      return;
    }
    listHost.innerHTML = '';
    for (const v of list) {
      listHost.appendChild(
        el(
          'div',
          { class: 'row-item pack-ver' + (v.current ? ' cur' : '') },
          el(
            'div',
            { class: 'info' },
            el('div', { class: 'nm', text: v.name }),
            el('div', {
              class: 'sub',
              text: [v.gameVersions.slice(0, 3).join(', '), v.loaders.join(', '), v.date ? fmtDate(v.date) : '']
                .filter(Boolean)
                .join(' · '),
            })
          ),
          v.current
            ? el('span', { class: 'chip', text: T('pack.current') })
            : el('button', {
                class: 'btn sm primary',
                text: T('pack.install'),
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: T('pack.changeVersion'),
                    message: T('pack.changeConfirm', { v: v.name }),
                    confirmText: T('pack.install'),
                  });
                  if (!ok) return;
                  m.close();
                  try {
                    profile = await api.profiles.changeModpackVersion(profile.id, v.id);
                    await window.UI.loadProfiles();
                    toast(T('pack.changed', { v: v.name }), 'ok');
                    window.UI.refreshRoute();
                  } catch (e) {
                    toast(e.message, 'err', T('pack.changeFailed'), 10000);
                  }
                },
              })
        )
      );
    }
  }

  async function tabContent() {
    const wrap = el('div', { class: profile.modpack && profile.modpack.locked ? 'pack-locked' : '' });
    const banner = packBanner();
    if (banner) wrap.appendChild(banner);
    let items = await api.profiles.content(profile.id);
    let filter = '';
    const selected = new Set();

    const listHost = el('div', {});

    const searchInput = el('input', {
      class: 'input',
      placeholder: T('profile.searchContent', { n: items.length }),
      onInput: debounce((e) => {
        filter = e.target.value.toLowerCase();
        paintList();
      }, 160),
    });

    const refreshBtn = el('button', {
      class: 'btn sm tb-edit',
      html: Icons.refresh + `<span>${window.UI.esc(T('profile.refreshAll'))}</span>`,
      onClick: () => refreshAll(),
    });

    wrap.appendChild(
      el(
        'div',
        { class: 'content-toolbar' },
        el('div', { class: 'search-box' }, el('span', { html: Icons.search }), searchInput),
        refreshBtn,
        el('button', {
          class: 'btn sm tb-edit',
          html: Icons.upload + `<span>${window.UI.esc(T('profile.uploadFiles'))}</span>`,
          onClick: () => addFilesTo('mods'),
        }),
        el('button', {
          class: 'btn primary sm tb-edit',
          html: Icons.compass + `<span>${window.UI.esc(T('profile.browseContent'))}</span>`,
          onClick: () => go('instanceContent', { profileId: profile.id }),
        })
      )
    );

    // ---- sıralama + süzgeçler
    const sortBtn = el('button', {
      class: 'btn sm',
      onClick: (e) => {
        const r = window.UI.rectOf(e.currentTarget);
        contextMenu(
          r.left,
          r.bottom + 6,
          CONTENT_SORTS.map((v) => ({
            label: T('profile.sort.' + v) + (contentSort === v ? '  ✓' : ''),
            icon: v.startsWith('name') ? Icons.sortAz : v.startsWith('added') ? Icons.clock : Icons.eye,
            onClick: () => {
              contentSort = v;
              paintSortBtn();
              paintList();
            },
          }))
        );
      },
    });
    function paintSortBtn() {
      sortBtn.innerHTML =
        Icons.sortAz + `<span>${window.UI.esc(T('profile.sort.' + contentSort))}</span>` + Icons.chevronDown;
    }
    paintSortBtn();

    const chipRow = el('div', { class: 'filter-chips' });
    function paintChips() {
      chipRow.innerHTML = '';
      /**
       * "Hepsi" hiçbir süzgeç seçili değilken etkin ve kapatılamaz. Bir süzgeç
       * seçilirse söner; son seçili de kaldırılırsa geri gelir.
       */
      const none = contentTypes.size === 0 && contentStates.size === 0;
      chipRow.appendChild(
        el('button', {
          class: 'fchip' + (none ? ' on' : ''),
          text: T('profile.filter.all'),
          onClick: () => {
            contentTypes.clear();
            contentStates.clear();
            paintChips();
            paintList();
          },
        })
      );
      const chip = (label, set, key) =>
        el('button', {
          class: 'fchip' + (set.has(key) ? ' on' : ''),
          text: label,
          onClick: () => {
            if (set.has(key)) set.delete(key);
            else set.add(key);
            paintChips();
            paintList();
          },
        });
      for (const t of FILTER_TYPES) chipRow.appendChild(chip(T('profile.group.' + t), contentTypes, t));
      chipRow.appendChild(el('i', { class: 'chip-sep' }));
      for (const st of FILTER_STATES) chipRow.appendChild(chip(T('profile.filter.' + st), contentStates, st));
    }
    paintChips();

    wrap.appendChild(el('div', { class: 'content-filters' }, sortBtn, chipRow));

    // ---- çoklu seçim çubuğu (dosyalar sekmesindeki ile aynı düzen)
    const selectAllBox = el('input', {
      type: 'checkbox',
      onChange: (e) => {
        const shown = visible();
        if (e.target.checked) for (const c of shown) selected.add(c.uid);
        else for (const c of shown) selected.delete(c.uid);
        paintList();
      },
    });
    const selBar = el(
      'div',
      { class: 'sel-bar' },
      el('label', { class: 'sel-all' }, selectAllBox, el('span', { text: T('files.selectAll') })),
      el('span', { class: 'sel-count' }),
      el('span', { style: { flex: '1' } }),
      el('button', {
        class: 'btn sm primary',
        html: Icons.download + `<span>${window.UI.esc(T('profile.update'))}</span>`,
        title: T('profile.updateSelectedHint'),
        onClick: (e) => bulkUpdate(e.currentTarget),
      }),
      el('button', {
        class: 'btn sm',
        html: Icons.eye + `<span>${window.UI.esc(T('common.enable'))}</span>`,
        onClick: () => bulkToggle(false),
      }),
      el('button', {
        class: 'btn sm',
        html: Icons.eyeOff + `<span>${window.UI.esc(T('common.disable'))}</span>`,
        onClick: () => bulkToggle(true),
      }),
      el('button', {
        class: 'btn sm danger',
        html: Icons.trash + `<span>${window.UI.esc(T('files.remove'))}</span>`,
        onClick: () => bulkRemove(),
      })
    );
    wrap.appendChild(selBar);
    wrap.appendChild(listHost);

    function visible() {
      let list = items;
      if (contentTypes.size) list = list.filter((c) => contentTypes.has(c.type));
      if (contentStates.size) {
        list = list.filter((c) => (c.disabled ? contentStates.has('disabled') : contentStates.has('enabled')));
      }
      if (filter) {
        list = list.filter(
          (c) =>
            String(c.name || '').toLowerCase().includes(filter) ||
            String(c.fileName || '').toLowerCase().includes(filter)
        );
      }
      const by = {
        'name-asc': (a, b) => String(a.name).localeCompare(String(b.name), window.I18N.locale()),
        'name-desc': (a, b) => String(b.name).localeCompare(String(a.name), window.I18N.locale()),
        'added-desc': (a, b) => (b.installedAt || 0) - (a.installedAt || 0),
        'added-asc': (a, b) => (a.installedAt || 0) - (b.installedAt || 0),
        'enabled-first': (a, b) => Number(!!a.disabled) - Number(!!b.disabled),
        'disabled-first': (a, b) => Number(!!b.disabled) - Number(!!a.disabled),
      };
      const cmp = by[contentSort] || by['name-asc'];
      /* Güncellemesi olanlar her zaman en üstte; sıralama onların içinde geçerli. */
      return [...list].sort((a, b) => {
        const ua = updates.has(a.uid) ? 0 : 1;
        const ub = updates.has(b.uid) ? 0 : 1;
        return ua - ub || cmp(a, b);
      });
    }

    function paintSelBar() {
      const shown = visible();
      for (const uid of [...selected]) if (!items.some((c) => c.uid === uid)) selected.delete(uid);
      selBar.querySelector('.sel-count').textContent = selected.size
        ? T('files.selected', { n: selected.size })
        : '';
      for (const b of selBar.querySelectorAll('.btn')) b.disabled = selected.size === 0;
      selectAllBox.checked = shown.length > 0 && shown.every((c) => selected.has(c.uid));
    }

    function paintList() {
      listHost.innerHTML = '';
      const shown = visible();
      paintSelBar();

      if (!shown.length) {
        listHost.appendChild(
          filter || contentTypes.size || contentStates.size
            ? emptyState(Icons.search, T('common.noResults'), '')
            : emptyState(
                Icons.cube,
                T('profile.noContent'),
                profile.loader === 'vanilla' ? T('profile.noContentVanilla') : T('profile.noContentHint')
              )
        );
        return;
      }

      const rows = el('div', { class: 'row-list' });
      for (const c of shown) rows.appendChild(contentRow(c, selected, onRowCheck));
      listHost.appendChild(rows);
    }

    function onRowCheck() {
      paintSelBar();
    }

    /** Listeyi tazeler ama DOM'u baştan kurmaz: yalnız bir satırı değiştirir. */
    function replaceRow(uid, fresh) {
      if (fresh) items = fresh;
      const node = listHost.querySelector(`.row-item[data-uid="${CSS.escape(uid)}"]`);
      const c = items.find((x) => x.uid === uid);
      if (!node) return;
      if (!c) {
        node.remove();
        paintSelBar();
        if (!listHost.querySelector('.row-item')) paintList();
        return;
      }
      node.replaceWith(contentRow(c, selected, onRowCheck));
      paintSelBar();
    }

    async function bulkToggle(disable) {
      const uids = [...selected];
      for (const uid of uids) {
        const c = items.find((x) => x.uid === uid);
        if (!c || !!c.disabled === disable) continue;
        try {
          items = await api.profiles.toggleContent(profile.id, uid);
        } catch (e) {
          toast(e.message, 'err');
        }
      }
      paintList();
    }

    /**
     * Seçili içeriklerin hepsini en yeni uyumlu sürüme günceller. Güncelleme
     * listesi henüz alınmadıysa önce sorulur; güncellemesi olmayanlar atlanır.
     */
    async function bulkUpdate(btn) {
      const uids = [...selected];
      if (!uids.length) return;
      const original = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" style="width:13px;height:13px"></span>';
      try {
        if (!uids.some((u) => updates.has(u))) {
          const ups = await api.profiles.checkUpdates(profile.id);
          updates.clear();
          for (const u of ups) updates.set(u.uid, u);
        }
        const todo = uids.filter((u) => updates.has(u));
        if (!todo.length) {
          toast(T('profile.selectedUpToDate'), 'ok');
          return;
        }
        for (const u of todo) checking.add(u);
        paintList();
        let done = 0;
        for (const u of todo) {
          try {
            await api.profiles.updateContent(profile.id, u, updates.get(u).versionId);
            updates.delete(u);
            done++;
          } catch (e) {
            toast(e.message, 'err');
          } finally {
            checking.delete(u);
          }
        }
        profile = await api.profiles.get(profile.id);
        items = await api.profiles.content(profile.id);
        selected.clear();
        toast(T('profile.updatedN', { n: done }), 'ok');
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        btn.disabled = false;
        btn.innerHTML = original;
        paintList();
      }
    }

    async function bulkRemove() {
      const uids = [...selected];
      if (!uids.length) return;
      const ok = await confirmDialog({
        title: T('files.remove'),
        message: T('files.removeConfirm', { n: uids.length }),
        confirmText: T('common.delete'),
        danger: true,
      });
      if (!ok) return;
      for (const uid of uids) {
        try {
          items = await api.profiles.removeContent(profile.id, uid);
        } catch (e) {
          toast(e.message, 'err');
        }
      }
      selected.clear();
      profile = await api.profiles.get(profile.id);
      paintList();
    }

    /**
     * "Hepsini yenile": her içeriğin en yeni uyumlu sürümünü sorar. Sorgu
     * sürerken ilgili satırın üstünde dönen bir gösterge durur; bitince
     * güncellemesi olanların yanında güncelle düğmesi belirir ve en üste çıkar.
     */
    async function refreshAll() {
      refreshBtn.disabled = true;
      refreshBtn.innerHTML =
        '<span class="spinner" style="width:14px;height:14px"></span><span>' +
        window.UI.esc(T('profile.refreshing')) +
        '</span>';
      for (const c of items) if (c.projectId) checking.add(c.uid);
      paintList();
      try {
        const ups = await api.profiles.checkUpdates(profile.id);
        updates.clear();
        for (const u of ups) updates.set(u.uid, u);
        toast(ups.length ? T('profile.updatesFound', { n: ups.length }) : T('profile.upToDate'), 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        checking.clear();
        refreshBtn.disabled = false;
        refreshBtn.innerHTML = Icons.refresh + `<span>${window.UI.esc(T('profile.refreshAll'))}</span>`;
        paintList();
      }
    }

    contentCtx = {
      get items() {
        return items;
      },
      set items(v) {
        items = v;
      },
      replaceRow,
      paintList,
    };
    paintList();

    /**
     * Liste klasörün aynası: dosya gezgininden silinen içerik kaybolur,
     * elle atılan .jar/.zip görünür. Arka planda tanınmayan dosyalar
     * Modrinth/CurseForge'dan tanınıp ad + simge alır. Launcher'a geri
     * dönüldüğünde (pencere odağı) liste yeniden eşitlenir.
     */
    const sig = (list) => list.map((c) => c.uid + (c.disabled ? '0' : '1') + (c.icon ? 'i' : '')).join('|');
    const resync = async () => {
      if (!wrap.isConnected) return;
      try {
        const fresh = await api.profiles.content(profile.id);
        if (!wrap.isConnected || sig(fresh) === sig(items)) return;
        const alive = new Set(fresh.map((c) => c.uid));
        for (const u of [...selected]) if (!alive.has(u)) selected.delete(u);
        items = fresh;
        paintList();
      } catch {}
    };
    (async () => {
      try {
        const named = await api.profiles.identifyContent(profile.id);
        if (named && wrap.isConnected) {
          items = named;
          paintList();
        }
      } catch {}
    })();
    const onFocus = () => {
      if (!wrap.isConnected) return window.removeEventListener('focus', onFocus);
      resync();
    };
    window.addEventListener('focus', onFocus);

    /**
     * Güncellemeleri kendiliğinden kontrol et. Aynı profil için tekrar tekrar
     * sormamak adına sonucu akılda tutuyoruz; kullanıcı "Hepsini yenile"
     * derse zaten yeniden sorulur.
     */
    // kilitli pakette tek tek güncelleme yok; paketin sürümü değiştirilir
    if (autoChecked !== profile.id && !(profile.modpack && profile.modpack.locked)) {
      autoChecked = profile.id;
      (async () => {
        try {
          const ups = await api.profiles.checkUpdates(profile.id);
          if (autoChecked !== profile.id) return; // başka profile geçildi
          updates.clear();
          for (const u of ups) updates.set(u.uid, u);
          if (ups.length) paintList();
        } catch {}
      })();
    }
    return wrap;
  }

  /** Bir içeriğin proje sayfasını launcher içinde açar. */
  function openContentPage(c) {
    if (!c.projectId || !c.source || c.source === 'unknown') {
      toast(T('profile.noProjectPage'), 'info');
      return;
    }
    go('project', { source: c.source, id: c.projectId, title: c.name, profileId: profile.id, type: c.type });
  }

  /** Sürüm seçici: profile uyan tüm sürümleri listeler. */
  async function pickVersion(c) {
    const m = modal({
      title: T('profile.changeVersion'),
      subtitle: c.name,
      body: spinnerBlock(T('common.loading')),
      width: 'md',
    });
    let list = [];
    try {
      list = await api.content.versions(
        c.source,
        c.projectId,
        c.type === 'mod' && profile.loader !== 'vanilla' ? profile.loader : null,
        profile.mcVersion
      );
    } catch (e) {
      m.setBody(emptyState(Icons.alert, T('common.error'), e.message));
      return;
    }
    if (!list.length) {
      m.setBody(emptyState(Icons.package, T('profile.noVersions'), ''));
      return;
    }
    const rows = el('div', { class: 'row-list' });
    for (const v of list) {
      const current = String(v.id) === String(c.versionId);
      rows.appendChild(
        el(
          'div',
          { class: 'row-item' },
          el('div', { class: 'ph', html: Icons.package }),
          el(
            'div',
            { class: 'info' },
            el(
              'div',
              { class: 'nm' },
              v.versionNumber || v.name || String(v.id),
              current ? el('span', { class: 'chip', text: T('profile.current'), style: { marginLeft: '6px' } }) : null
            ),
            el('div', {
              class: 'sub',
              text: [v.name, v.datePublished ? fmtAgo(v.datePublished) : null].filter(Boolean).join(' · '),
            })
          ),
          el('button', {
            class: 'btn sm' + (current ? '' : ' primary'),
            text: current ? T('profile.current') : T('profile.install'),
            disabled: current,
            onClick: async () => {
              m.close();
              await applyVersion(c, v.id);
            },
          })
        )
      );
    }
    m.setBody(rows);
  }

  /** Seçilen sürümü kurar; satırda dönen gösterge ile, sayfa yenilenmeden. */
  async function applyVersion(c, versionId) {
    checking.add(c.uid);
    if (contentCtx) contentCtx.replaceRow(c.uid);
    try {
      await api.profiles.updateContent(profile.id, c.uid, versionId);
      updates.delete(c.uid);
      profile = await api.profiles.get(profile.id);
      const fresh = await api.profiles.content(profile.id);
      checking.delete(c.uid);
      if (contentCtx) {
        contentCtx.items = fresh;
        contentCtx.paintList();
      }
      toast(T('profile.versionChanged', { name: c.name }), 'ok');
    } catch (e) {
      checking.delete(c.uid);
      if (contentCtx) contentCtx.replaceRow(c.uid);
      toast(e.message, 'err');
    }
  }

  function contentRow(c, selected, onCheck) {
    const busy = checking.has(c.uid);
    const up = updates.get(c.uid);
    const remote = c.projectId && c.source && c.source !== 'unknown' && c.source !== 'horizon';

    const box = el('input', {
      type: 'checkbox',
      class: 'row-check',
      checked: selected ? selected.has(c.uid) : false,
      onClick: (ev) => ev.stopPropagation(),
      onChange: (ev) => {
        if (!selected) return;
        if (ev.target.checked) selected.add(c.uid);
        else selected.delete(c.uid);
        if (onCheck) onCheck();
      },
    });

    return el(
      'div',
      { class: 'row-item content-row' + (c.disabled ? ' off' : '') + (busy ? ' busy' : ''), 'data-uid': c.uid },
      box,
      c.icon ? el('img', { src: c.icon, alt: '', loading: 'lazy' }) : el('div', { class: 'ph', html: Icons.package }),
      busy ? el('div', { class: 'row-spin' }, el('span', { class: 'spinner' })) : null,
      el(
        'div',
        { class: 'info' },
        el(
          'div',
          { class: 'nm' },
          remote
            ? el('button', { class: 'link-name', text: c.name, title: T('profile.openPage'), onClick: () => openContentPage(c) })
            : el('span', { text: c.name }),
          c.failed ? el('span', { class: 'chip red', text: T('profile.failed'), style: { marginLeft: '6px' } }) : null,
          c.isDependency
            ? el('span', { class: 'chip', text: T('profile.dependency'), style: { marginLeft: '6px' } })
            : null
        ),
        el('div', {
          class: 'sub',
          text: [c.fileName, c.versionNumber, c.size ? fmtBytes(c.size) : null].filter(Boolean).join(' · '),
        })
      ),
      c.source && c.source !== 'unknown' ? el('span', { html: sourceChip(c.source) }) : null,

      up
        ? el('button', {
            class: 'btn sm primary',
            html: Icons.download + `<span>${window.UI.esc(T('profile.update'))}</span>`,
            title: T('profile.updateTo', { v: up.latest }),
            onClick: () => applyVersion(c, up.versionId),
          })
        : null,

      remote
        ? el('button', {
            class: 'btn icon sm ghost',
            html: Icons.versions,
            title: T('profile.changeVersion'),
            onClick: () => pickVersion(c),
          })
        : null,

      el('div', {
        class: 'switch sm' + (c.disabled ? '' : ' on'),
        title: c.disabled ? T('common.enable') : T('common.disable'),
        onClick: async (ev) => {
          ev.stopPropagation();
          try {
            const fresh = await api.profiles.toggleContent(profile.id, c.uid);
            if (contentCtx) contentCtx.replaceRow(c.uid, fresh);
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      }),

      el('button', {
        class: 'btn icon sm ghost',
        html: Icons.trash,
        title: T('common.delete'),
        onClick: async () => {
          try {
            const fresh = await api.profiles.removeContent(profile.id, c.uid);
            profile = await api.profiles.get(profile.id);
            if (contentCtx) contentCtx.replaceRow(c.uid, fresh);
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      }),

      el('button', {
        class: 'btn icon sm ghost',
        html: Icons.dots,
        title: T('common.options'),
        onClick: (ev) => {
          ev.stopPropagation();
          const pt = window.UI.pointerXY(ev);
            contextMenu(pt.x, pt.y, [
            {
              label: T('common.openFolder'),
              icon: Icons.folder,
              onClick: () => api.profiles.revealFile(profile.id, c.file),
            },
            remote ? { label: T('profile.openPage'), icon: Icons.compass, onClick: () => openContentPage(c) } : null,
          ].filter(Boolean));
        },
      })
    );
  }

  async function tabFiles() {
    const wrap = el('div', {});
    let filter = '';
    let entries = [];
    const listHost = el('div', {});
    const crumbs = el('div', { class: 'crumbs' });

    const searchInput = el('input', {
      class: 'input',
      placeholder: T('files.search'),
      onInput: debounce((e) => {
        filter = e.target.value.toLowerCase();
        paintList();
      }, 160),
    });

    wrap.appendChild(
      el(
        'div',
        { class: 'content-toolbar' },
        el('div', { class: 'search-box' }, el('span', { html: Icons.search }), searchInput),
        el('button', {
          class: 'btn sm',
          html: Icons.refresh + `<span>${window.UI.esc(T('common.refresh'))}</span>`,
          onClick: () => load(),
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.file + `<span>${window.UI.esc(T('files.newFile'))}</span>`,
          onClick: () => createEntry('file'),
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.folder + `<span>${window.UI.esc(T('files.newFolder'))}</span>`,
          onClick: () => createEntry('folder'),
        }),
        el('button', {
          class: 'btn primary sm',
          html: Icons.plus + `<span>${window.UI.esc(T('files.add'))}</span>`,
          title: T('files.addHint'),
          onClick: () => addFilesTo(filesPath),
        })
      )
    );
    wrap.appendChild(crumbs);

    /* Kutucukla çoklu seçim: seçim varken üstte bir eylem çubuğu belirir. */
    const selected = new Set();
    const selectAllBox = el('input', {
      type: 'checkbox',
      onChange: (e) => {
        const shown = visibleEntries();
        if (e.target.checked) for (const en of shown) selected.add(en.rel);
        else for (const en of shown) selected.delete(en.rel);
        paintList();
      },
    });
    /* Seçim çubuğu baştan görünür: kullanıcı önce bir şey seçmeden de
     * "Tümünü seç" diyebilsin. */
    const selBar = el(
      'div',
      { class: 'sel-bar' },
      el('label', { class: 'sel-all' }, selectAllBox, el('span', { text: T('files.selectAll') })),
      el('span', { class: 'sel-count' }),
      el('span', { style: { flex: '1' } }),
      el('button', {
        class: 'btn sm danger',
        html: Icons.trash + `<span>${window.UI.esc(T('files.remove'))}</span>`,
        onClick: removeSelected,
      })
    );
    wrap.appendChild(selBar);
    wrap.appendChild(listHost);

    function visibleEntries() {
      return filter ? entries.filter((e) => e.name.toLowerCase().includes(filter)) : entries;
    }

    function paintSelBar() {
      const shown = visibleEntries();
      selBar.querySelector('.sel-count').textContent = selected.size
        ? T('files.selected', { n: selected.size })
        : '';
      // Kaldır düğmesi yalnız seçim varken etkin.
      selBar.querySelector('.btn.danger').disabled = selected.size === 0;
      selectAllBox.checked = shown.length > 0 && shown.every((e) => selected.has(e.rel));
    }

    async function removeSelected() {
      const rels = [...selected];
      if (!rels.length) return;
      const ok = await confirmDialog({
        title: T('files.remove'),
        message: T('files.removeConfirm', { n: rels.length }),
        confirmText: T('common.delete'),
        danger: true,
      });
      if (!ok) return;
      try {
        await api.profiles.deleteFiles(profile.id, rels);
        selected.clear();
        load();
      } catch (e) {
        toast(e.message, 'err');
      }
    }

    async function createEntry(kind) {
      const name = await promptDialog({
        title: T(kind === 'folder' ? 'files.newFolder' : 'files.newFile'),
        label: T('files.nameLabel'),
        value: '',
      });
      if (!name) return;
      try {
        await api.profiles.createEntry(profile.id, filesPath, name, kind);
        load();
      } catch (e) {
        toast(/EXISTS/.test(e.message) ? T('files.exists') : e.message, 'err');
      }
    }

    function paintCrumbs() {
      crumbs.innerHTML = '';
      const parts = filesPath ? filesPath.split('/').filter(Boolean) : [];
      crumbs.appendChild(
        el('button', {
          text: T('files.root'),
          onClick: () => {
            filesPath = '';
            load();
          },
        })
      );
      let acc = '';
      for (const part of parts) {
        acc = acc ? acc + '/' + part : part;
        const target = acc;
        crumbs.appendChild(el('span', { class: 'sep', text: '/' }));
        crumbs.appendChild(
          el('button', {
            text: part,
            onClick: () => {
              filesPath = target;
              load();
            },
          })
        );
      }
    }

    function paintList() {
      listHost.innerHTML = '';
      const shown = visibleEntries();
      // görünmeyen satırların seçimi kalmasın
      for (const rel of [...selected]) if (!entries.some((e) => e.rel === rel)) selected.delete(rel);
      paintSelBar();
      if (!shown.length) {
        listHost.appendChild(emptyState(Icons.folder, filter ? T('common.noResults') : T('files.empty'), ''));
        return;
      }
      const rows = el('div', { class: 'row-list' });
      // klasörler önce
      shown.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
      for (const e of shown) rows.appendChild(fileRow(e));
      listHost.appendChild(rows);
    }

    function fileRow(entry) {
      const box = el('input', {
        type: 'checkbox',
        class: 'row-check',
        checked: selected.has(entry.rel),
        onClick: (ev) => ev.stopPropagation(),
        onChange: (ev) => {
          if (ev.target.checked) selected.add(entry.rel);
          else selected.delete(entry.rel);
          paintSelBar();
        },
      });
      return el(
        'div',
        {
          class: 'row-item' + (entry.dir ? ' clickable' : ''),
          onClick: entry.dir
            ? () => {
                filesPath = entry.rel;
                load();
              }
            : null,
        },
        box,
        el('div', { class: 'ph', html: entry.dir ? Icons.folder : Icons.file }),
        el(
          'div',
          { class: 'info' },
          el('div', { class: 'nm', text: entry.name }),
          el('div', {
            class: 'sub',
            text: entry.dir ? T('files.folder') : `${fmtBytes(entry.size)} · ${fmtAgo(entry.mtime)}`,
          })
        ),
        el('button', {
          class: 'btn icon sm ghost',
          html: Icons.dots,
          title: T('common.options'),
          onClick: (ev) => {
            ev.stopPropagation();
            const pt = window.UI.pointerXY(ev);
            contextMenu(pt.x, pt.y, [
              { label: T('common.openFolder'), icon: Icons.folder, onClick: () => api.profiles.revealFile(profile.id, entry.rel) },
              '-',
              {
                label: T('common.delete'),
                icon: Icons.trash,
                danger: true,
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: T('common.delete'),
                    message: T('files.deleteConfirm', { name: entry.name }),
                    confirmText: T('common.delete'),
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await api.profiles.deleteFile(profile.id, entry.rel);
                    load();
                  } catch (e) {
                    toast(e.message, 'err');
                  }
                },
              },
            ]);
          },
        })
      );
    }

    async function load() {
      listHost.innerHTML = '';
      listHost.appendChild(spinnerBlock());
      try {
        entries = await api.profiles.listFiles(profile.id, filesPath);
      } catch (e) {
        entries = [];
        toast(e.message, 'err');
      }
      paintCrumbs();
      paintList();
    }

    await load();
    return wrap;
  }

  /** Dosya seçtirip verilen göreli klasöre kopyalar. */
  async function addFilesTo(rel) {
    try {
      const n = await api.profiles.addFiles(profile.id, rel || '');
      if (n) {
        toast(T('files.added', { n }), 'ok');
        refreshTab();
      }
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  // ---------------------------------------------------------------- Dünyalar
  async function tabWorlds() {
    const wrap = el('div', {});
    let filter = '';
    let worlds = [];
    const listHost = el('div', {});

    const searchInput = el('input', {
      class: 'input',
      placeholder: T('worlds.search'),
      onInput: debounce((e) => {
        filter = e.target.value.toLowerCase();
        paintList();
      }, 160),
    });

    wrap.appendChild(
      el(
        'div',
        { class: 'content-toolbar' },
        el('div', { class: 'search-box' }, el('span', { html: Icons.search }), searchInput),
        el('button', {
          class: 'btn sm',
          html: Icons.refresh + `<span>${window.UI.esc(T('common.refresh'))}</span>`,
          onClick: () => load(),
        })
      )
    );
    wrap.appendChild(listHost);

    function paintList() {
      listHost.innerHTML = '';
      const shown = filter ? worlds.filter((w) => w.name.toLowerCase().includes(filter)) : worlds;
      if (!shown.length) {
        listHost.appendChild(
          filter
            ? emptyState(Icons.search, T('common.noResults'), '')
            : emptyState(Icons.world, T('worlds.empty'), T('worlds.emptyHint'))
        );
        return;
      }
      const rows = el('div', { class: 'row-list' });
      for (const w of shown) rows.appendChild(worldRow(w));
      listHost.appendChild(rows);
    }

    function worldRow(w) {
      const meta = [];
      if (w.gameMode) meta.push(T('worlds.mode.' + w.gameMode, w.gameMode));
      if (w.hardcore) meta.push(T('worlds.hardcore'));
      if (w.lastPlayed) meta.push(fmtAgo(w.lastPlayed));
      if (w.size) meta.push(fmtBytes(w.size));

      return el(
        'div',
        { class: 'row-item' },
        w.iconUrl
          ? el('img', { src: w.iconUrl, alt: '' })
          : el('div', { class: 'ph', html: Icons.world }),
        el(
          'div',
          { class: 'info' },
          el('div', { class: 'nm', text: w.name }),
          el('div', { class: 'sub', text: meta.join(' · ') })
        ),
        el('button', {
          class: 'btn primary sm',
          html: Icons.play + `<span>${window.UI.esc(T('common.play'))}</span>`,
          onClick: () => launch({ world: w.folder }),
        }),
        el('button', {
          class: 'btn icon sm ghost',
          html: Icons.dots,
          title: T('common.options'),
          onClick: (ev) => {
            const pt = window.UI.pointerXY(ev);
            contextMenu(pt.x, pt.y, [
              {
                label: T('common.openFolder'),
                icon: Icons.folder,
                onClick: () => api.profiles.revealFile(profile.id, 'saves/' + w.folder),
              },
              '-',
              {
                label: T('common.delete'),
                icon: Icons.trash,
                danger: true,
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: T('common.delete'),
                    message: T('worlds.deleteConfirm', { name: w.name }),
                    confirmText: T('common.delete'),
                    danger: true,
                  });
                  if (!ok) return;
                  try {
                    await api.profiles.deleteWorld(profile.id, w.folder);
                    toast(T('worlds.deleted'), 'ok');
                    load();
                  } catch (e) {
                    toast(e.message, 'err');
                  }
                },
              },
            ]);
          },
        })
      );
    }

    async function load() {
      listHost.innerHTML = '';
      listHost.appendChild(spinnerBlock());
      try {
        worlds = await api.profiles.listWorlds(profile.id);
      } catch (e) {
        worlds = [];
        toast(e.message, 'err');
      }
      paintList();
    }

    await load();
    return wrap;
  }

  // ---------------------------------------------------------------- Günlük
  /**
   * Loglar sekmesi. Kayıtlı günlük dosyaları bir listeden seçiliyor; açılışta
   * daima en yenisi gelir. Oyun o an çalışıyorsa "Canlı oturum" seçeneği
   * akan satırları gösterir.
   */
  async function tabLog() {
    let files = [];
    try {
      files = await api.profiles.listLogs(profile.id);
    } catch {}

    // Canlı satır varsa varsayılan o; yoksa en yeni dosya.
    const live = logLines.length > 0;
    if (logPick === null) logPick = live ? '@live' : files.length ? files[0].file : '';

    const view = el('div', { class: 'log-view', id: 'log-view' });

    const select = el(
      'select',
      {
        class: 'select',
        style: { width: 'auto', minWidth: '230px' },
        onChange: (e) => {
          logPick = e.target.value;
          refreshTab();
        },
      },
      live ? el('option', { value: '@live', text: T('logs.live'), selected: logPick === '@live' }) : null,
      ...files.map((f) =>
        el('option', {
          value: f.file,
          text: `${window.UI.fmtDate(f.started)} ${new Date(f.started).toLocaleTimeString(window.I18N.locale())} · ${fmtBytes(f.size)}`,
          selected: logPick === f.file,
        })
      )
    );

    let lines = [];
    if (logPick === '@live') lines = logLines;
    else if (logPick) {
      try {
        lines = (await api.profiles.readLog(profile.id, logPick)).lines;
      } catch (e) {
        lines = [e.message];
      }
    }

    for (const l of lines) view.appendChild(logLine(l));
    if (!lines.length) {
      view.appendChild(el('div', { text: files.length ? T('logs.empty') : T('logs.noFiles'), style: { color: 'var(--text-3)' } }));
    }
    setTimeout(() => (view.scrollTop = view.scrollHeight), 20);

    return el(
      'div',
      { style: { display: 'grid', gap: '10px' } },
      el(
        'div',
        { class: 'content-toolbar', style: { marginBottom: 0 } },
        el('span', { class: 'sub', text: T('logs.file'), style: { marginRight: '2px' } }),
        select,
        el('button', {
          class: 'btn sm ghost icon',
          html: Icons.refresh,
          title: T('logs.refresh'),
          onClick: () => refreshTab(),
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.copy + `<span>${window.UI.esc(T('logs.copy'))}</span>`,
          onClick: () => {
            api.app.copy(lines.join('\n'));
            toast(T('logs.copied'), 'ok');
          },
        }),
        logPick === '@live'
          ? el('button', {
              class: 'btn sm ghost',
              html: Icons.trash + `<span>${window.UI.esc(T('logs.clear'))}</span>`,
              onClick: () => {
                logLines = [];
                logPick = null;
                refreshTab();
              },
            })
          : null,
        el('button', {
          class: 'btn sm ghost',
          html: Icons.folder + `<span>${window.UI.esc(T('settings.logFolder'))}</span>`,
          onClick: () => api.app.openPath(State.appInfo.logsDir || ''),
        })
      ),
      view
    );
  }

  // ---------------------------------------------------------------- ayarlar
  async function openSettings() {
    const info = State.appInfo;
    const maxMem = Math.max(4096, Math.min((info.totalMemoryMb || 8192) - 1024, 32768));
    const memValue = profile.memoryMb || State.settings.memoryMb || 4096;

    let mem = memValue;
    const memRow = window.UI.sliderRow({
      min: 1024,
      max: maxMem,
      step: 512,
      value: memValue,
      format: (v) => (v / 1024).toFixed(1) + ' GB',
      onInput: (v) => (mem = v),
      onChange: (v) => (mem = v),
    });

    const jvm = el('textarea', { class: 'input', rows: 3, placeholder: T('pset.jvmPlaceholder'), value: profile.jvmArgs || '' });
    const w = el('input', { class: 'input', type: 'number', value: profile.width || State.settings.width || 1280 });
    const h = el('input', { class: 'input', type: 'number', value: profile.height || State.settings.height || 720 });
    const server = el('input', { class: 'input', placeholder: 'mc.example.net', value: profile.quickPlayServer || '' });
    const group = el('input', { class: 'input', value: profile.group || '' });

    /**
     * Mod loader sürümü. Liste, bu profilin Minecraft sürümüne uyanlarla
     * sınırlı; yanlış loader'a ait bir sürüm seçilemiyor.
     */
    const hasLoader = profile.loader && profile.loader !== 'vanilla' && profile.loader !== 'horizon';
    const loaderSel = el('select', { class: 'select' }, el('option', { text: T('common.loading') }));
    let loaderChoices = [];
    if (hasLoader) {
      api.mc
        .loaderVersions(profile.loader, profile.mcVersion)
        .then((list) => {
          loaderChoices = list.map((l) => l.version);
          loaderSel.innerHTML = '';
          if (!list.length) {
            loaderSel.appendChild(el('option', { value: '', text: T('create.noLoader') }));
            return;
          }
          // Kayıtlı sürüm listede yoksa (eski/bozuk kayıt) onu da göster ki fark edilsin.
          if (profile.loaderVersion && !loaderChoices.includes(profile.loaderVersion)) {
            loaderSel.appendChild(
              el('option', { value: profile.loaderVersion, text: profile.loaderVersion + ' ' + T('pset.loaderInvalid') })
            );
          }
          for (const l of list.slice(0, 200)) loaderSel.appendChild(el('option', { value: l.version, text: l.label }));
          loaderSel.value = profile.loaderVersion || list[0].version;
        })
        .catch(() => {
          loaderSel.innerHTML = '';
          loaderSel.appendChild(el('option', { value: profile.loaderVersion || '', text: profile.loaderVersion || '-' }));
        });
    }

    const m = modal({
      title: T('profile.settings'),
      subtitle: profile.name,
      width: 'wide',
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        profile.modpack
          ? el(
              'div',
              { class: 'card' },
              el('h3', { text: T('pack.settingsTitle') }),
              el('div', { class: 'sub', text: T('pack.settingsHint') }),
              toggleRow(T('pack.lockToggle'), T('pack.lockToggleHint'), !!profile.modpack.locked, async (v) => {
                try {
                  profile = await api.profiles.setModpackLock(profile.id, v);
                  toast(v ? T('pack.lockedNow') : T('pack.unlockedNow'), 'ok');
                  if (activeTab === 'content' && window.Views.profile._refreshTab) window.Views.profile._refreshTab();
                } catch (e) {
                  toast(e.message, 'err');
                }
              })
            )
          : null,
        hasLoader
          ? el(
              'div',
              { class: 'card' },
              el('h3', { text: T('pset.loaderVersion', { loader: window.UI.LOADER_LABEL[profile.loader] || profile.loader }) }),
              el('div', { class: 'sub', text: T('pset.loaderVersionHint', { mc: profile.mcVersion }) }),
              loaderSel
            )
          : null,
        el(
          'div',
          { class: 'card' },
          el('h3', { text: T('pset.memory') }),
          el('div', { class: 'sub', text: T('pset.memoryHint', { total: ((info.totalMemoryMb || 8192) / 1024).toFixed(1) }) }),
          memRow
        ),
        el(
          'div',
          { class: 'card' },
          el('h3', { text: T('pset.window') }),
          el('div', { class: 'sub', text: T('pset.windowHint') }),
          el(
            'div',
            { class: 'grid-2' },
            el('div', { class: 'field' }, el('label', { text: T('common.width') }), w),
            el('div', { class: 'field' }, el('label', { text: T('common.height') }), h)
          )
        ),
        el('div', { class: 'card' }, el('h3', { text: T('pset.jvm') }), el('div', { class: 'sub', text: T('pset.jvmHint') }), jvm),
        el(
          'div',
          { class: 'card' },
          el('h3', { text: T('pset.quickPlay') }),
          el('div', { class: 'sub', text: T('pset.quickPlayHint') }),
          server
        ),
        el('div', { class: 'card' }, el('h3', { text: T('home.newGroup') }), group)
      ),
      footer: [
        el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }),
        el('button', {
          class: 'btn primary',
          html: Icons.save + `<span>${window.UI.esc(T('common.save'))}</span>`,
          onClick: async () => {
            const patch = {
              memoryMb: Number(mem),
              jvmArgs: jvm.value,
              width: Number(w.value) || null,
              height: Number(h.value) || null,
              quickPlayServer: server.value.trim(),
              group: group.value.trim(),
            };
            // Yalnız listede olan bir sürüm kaydedilir.
            if (hasLoader && loaderSel.value && loaderChoices.includes(loaderSel.value) && loaderSel.value !== profile.loaderVersion) {
              patch.loaderVersion = loaderSel.value;
            }
            await api.profiles.update(profile.id, patch);
            profile = await api.profiles.get(profile.id);
            await window.UI.loadProfiles();
            m.close();
            toast(T('pset.saved'), 'ok');
          },
        }),
      ],
    });
  }

  // ---------------------------------------------------------------- eylemler
  /**
   * Oyunu başlatır. Butona basıldığı an dönen gösterge çıkar ve düğme
   * durdur'a döner; hazırlık dakikalar sürebiliyor.
   */
  async function launch(opts) {
    if (!State.account) {
      toast(T('profile.needAccount'), 'err');
      window.Views.accounts.open();
      return;
    }
    /**
     * Başlatma sırasında düğme kapanmaz: dönen gösterge gösterir ama hâlâ
     * tıklanabilir, basılırsa açılış iptal edilir.
     */
    setLaunchBtn('starting');
    try {
      await api.game.launch(profile.id, opts || {});
      setLaunchBtn(State.running.has(profile.id) ? 'running' : 'running');
    } catch (e) {
      setLaunchBtn('idle');
      if (!/iptal|cancel/i.test(e.message || '')) toast(e.message, 'err', T('profile.launchFailed'), 9000);
    }
  }

  /** idle | starting | running */
  function setLaunchBtn(state) {
    const b = document.getElementById('launch-btn');
    if (!b) return;
    b.disabled = false;
    b.classList.toggle('danger', state === 'running');
    b.classList.toggle('primary', state !== 'running');
    b.classList.toggle('starting', state === 'starting');
    if (state === 'starting') {
      b.innerHTML =
        '<span class="spinner" style="width:15px;height:15px"></span><span>' +
        window.UI.esc(T('home.starting')) +
        '</span>';
      b.title = T('home.cancelStart');
    } else if (state === 'running') {
      b.innerHTML = Icons.stop + '<span>' + window.UI.esc(T('profile.stop')) + '</span>';
      b.title = '';
    } else {
      b.innerHTML = Icons.play + '<span>' + window.UI.esc(T('profile.play')) + '</span>';
      b.title = '';
    }
  }

  async function stop() {
    await api.game.stop(profile.id);
    if (!State.running.has(profile.id)) setLaunchBtn('idle');
  }

  /**
   * Ayarlardaki senkronize seçimlerini bu profile uygular. Otomatik değil,
   * kullanıcı menüden istediği an çalıştırır.
   */
  async function runSync() {
    const cfg = State.settings.sync || {};
    const keys = ['gameOptions', 'servers', 'resourcePacks', 'commandHistory', 'hotbars'].filter((k) => cfg[k]);
    if (!cfg.source) {
      toast(T('sync.noSource'), 'err');
      window.Views.settings.open('sync');
      return;
    }
    if (cfg.source === profile.id) {
      toast(T('sync.sameProfile'), 'info');
      return;
    }
    if (!keys.length) {
      toast(T('sync.nothingPicked'), 'err');
      window.Views.settings.open('sync');
      return;
    }
    if (State.running.has(profile.id)) {
      toast(T('sync.gameRunning'), 'err');
      return;
    }
    const src = State.profiles.find((p) => p.id === cfg.source);
    const ok = await confirmDialog({
      title: T('sync.run'),
      message: T('sync.confirm', { source: src ? src.name : cfg.source, target: profile.name }),
      confirmText: T('sync.run'),
    });
    if (!ok) return;
    try {
      const done = await api.profiles.syncFrom(cfg.source, profile.id, Object.fromEntries(keys.map((k) => [k, true])));
      toast(done.length ? T('sync.done', { n: done.length }) : T('sync.nothingCopied'), done.length ? 'ok' : 'info');
      refreshTab();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function menu(e) {
    const r = window.UI.rectOf(e.currentTarget);
    contextMenu(r.left, r.bottom + 6, [
      { label: T('profile.openInstance'), icon: Icons.folder, onClick: () => api.profiles.openFolder(profile.id) },
      { label: T('profile.openProfileFile'), icon: Icons.file, onClick: () => api.profiles.openProfileFile(profile.id) },
      '-',
      { label: T('sync.run'), icon: Icons.refresh, onClick: () => runSync() },
      '-',
      { label: T('export.menu'), icon: Icons.upload, onClick: () => window.Views.home.exportPackDialog(profile) },
      profile.loader === 'horizon' ? null : { label: T('vc.menu'), icon: Icons.versions, onClick: () => window.Views.home.changeVersionDialog(profile) },
      {
        label: T('home.duplicate'),
        icon: Icons.copy,
        onClick: async () => {
          const name = await promptDialog({
            title: T('home.duplicate'),
            label: T('common.name'),
            value: profile.name + ' ' + T('home.copySuffix'),
          });
          if (!name) return;
          const p = await api.profiles.duplicate(profile.id, name);
          await window.UI.loadProfiles();
          go('profile', p.id);
        },
      },
      {
        label: T('common.rename'),
        icon: Icons.edit,
        onClick: async () => {
          const name = await promptDialog({ title: T('common.rename'), label: T('common.name'), value: profile.name });
          if (!name) return;
          await api.profiles.update(profile.id, { name });
          await window.UI.loadProfiles();
          window.UI.refreshRoute();
        },
      },
      { label: T('profile.changeIcon'), icon: Icons.imageEdit, onClick: changeIcon },
      '-',
      {
        label: T('common.delete'),
        icon: Icons.trash,
        danger: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: T('common.delete'),
            message: T('home.deleteConfirm', { name: profile.name }),
            confirmText: T('common.delete'),
            danger: true,
          });
          if (!ok) return;
          await api.profiles.remove(profile.id, true);
          await window.UI.loadProfiles();
          go('home');
        },
      },
    ]);
  }

  /** Simge değiştirme kitaplıkla ortak; orada tek yerde duruyor. */
  function changeIcon() {
    window.Views.home.changeIcon(profile, () => window.UI.refreshRoute());
  }

  window.Views.profile = { render };
})();
