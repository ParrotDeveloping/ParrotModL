/* Ekran Görüntüleri — tüm profillerden */
(function () {
  const { el, T, toast, confirmDialog, emptyState, fmtAgo, fmtBytes, contextMenu, go } = window.UI;
  const api = window.api;

  let all = [];
  let filterProfile = '';
  let grid = null;

  async function render(host) {
    all = await api.shots.list();

    const profiles = [...new Set(all.map((s) => s.profileId))];
    const nameOf = {};
    for (const s of all) nameOf[s.profileId] = s.profileName;

    host.appendChild(
      el(
        'div',
        { class: 'page-head bare' },
        el(
          'div',
          { class: 'head-actions' },
          el('button', {
            class: 'btn',
            html: Icons.refresh + `<span>${window.UI.esc(T('shots.refresh'))}</span>`,
            onClick: () => window.UI.refreshRoute(),
          })
        )
      )
    );

    if (!all.length) {
      host.appendChild(emptyState(Icons.image, T('shots.empty'), T('shots.emptyHint')));
      return;
    }

    const select = el(
      'select',
      {
        class: 'select',
        style: { width: 'auto', minWidth: '200px' },
        onChange: (e) => {
          filterProfile = e.target.value;
          paint();
        },
      },
      el('option', { value: '', text: `${T('shots.all')} (${all.length})` }),
      ...profiles.map((id) =>
        el('option', {
          value: id,
          text: `${nameOf[id]} (${all.filter((s) => s.profileId === id).length})`,
          selected: filterProfile === id,
        })
      )
    );

    host.appendChild(el('div', { class: 'toolbar' }, select));
    grid = el('div', { class: 'shot-grid' });
    host.appendChild(grid);
    paint();

    return () => {
      grid = null;
    };
  }

  function paint() {
    if (!grid) return;
    grid.innerHTML = '';
    const list = filterProfile ? all.filter((s) => s.profileId === filterProfile) : all;
    for (const s of list) grid.appendChild(tile(s, list));
  }

  function tile(s, list) {
    const img = el('img', { loading: 'lazy', alt: s.file, src: s.url });
    return el(
      'div',
      {
        class: 'shot',
        onClick: () => lightbox(s, list),
        onContextmenu: (e) => {
          e.preventDefault();
          const pt = window.UI.pointerXY(e);
          contextMenu(pt.x, pt.y, [
            { label: T('shots.viewLarge'), icon: Icons.eye, onClick: () => lightbox(s, list) },
            { label: T('shots.copy'), icon: Icons.copy, onClick: () => copy(s) },
            { label: T('shots.saveAs'), icon: Icons.download, onClick: () => saveAs(s) },
            { label: T('shots.showInFolder'), icon: Icons.folder, onClick: () => api.app.showItem(s.path) },
            { label: T('shots.openProfile'), icon: Icons.cube, onClick: () => go('profile', s.profileId) },
            '-',
            { label: T('common.delete'), icon: Icons.trash, danger: true, onClick: () => remove(s) },
          ]);
        },
      },
      img,
      el('div', { class: 'meta' }, el('b', { text: s.profileName, title: s.file }), el('span', { text: fmtAgo(s.time) }))
    );
  }

  function lightbox(s, list) {
    let index = list.indexOf(s);
    const img = el('img', { alt: '' });
    const caption = el('div', {
      style: { position: 'absolute', top: '20px', left: '24px', fontSize: '13px', color: 'var(--text-2)' },
    });

    const box = el(
      'div',
      { class: 'lightbox' },
      img,
      caption,
      el('button', { class: 'btn icon lb-close', html: Icons.x, onClick: () => close() }),
      el(
        'div',
        { class: 'lb-bar' },
        el('button', { class: 'btn sm', html: Icons.back, onClick: (e) => (e.stopPropagation(), step(-1)) }),
        el('button', {
          class: 'btn sm',
          html: Icons.copy + `<span>${window.UI.esc(T('shots.copy'))}</span>`,
          onClick: (e) => (e.stopPropagation(), copy(list[index])),
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.download + `<span>${window.UI.esc(T('shots.saveAs'))}</span>`,
          onClick: (e) => (e.stopPropagation(), saveAs(list[index])),
        }),
        el('button', {
          class: 'btn sm',
          html: Icons.folder,
          title: T('shots.showInFolder'),
          onClick: (e) => (e.stopPropagation(), api.app.showItem(list[index].path)),
        }),
        el('button', {
          class: 'btn sm danger',
          html: Icons.trash,
          onClick: async (e) => {
            e.stopPropagation();
            const removed = list[index];
            if (await remove(removed)) {
              list.splice(index, 1);
              if (!list.length) return close();
              index = Math.min(index, list.length - 1);
              show();
            }
          },
        }),
        el('button', { class: 'btn sm', html: Icons.forward, onClick: (e) => (e.stopPropagation(), step(1)) })
      )
    );

    function show() {
      const cur = list[index];
      caption.textContent = `${cur.profileName} · ${cur.file} · ${fmtBytes(cur.size)}`;
      img.src = cur.url;
    }
    function step(d) {
      index = (index + d + list.length) % list.length;
      show();
    }
    function close() {
      box.remove();
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    }
    box.addEventListener('click', (e) => {
      if (e.target === box || e.target === img) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box);
    show();
  }

  async function copy(s) {
    await api.shots.copy(s.path);
    toast(T('shots.copied'), 'ok');
  }

  async function saveAs(s) {
    const p = await api.shots.saveAs(s.path);
    if (p) toast(T('shots.saved'), 'ok');
  }

  async function remove(s) {
    const ok = await confirmDialog({
      title: T('common.delete'),
      message: T('shots.deleteConfirm', { name: s.file }),
      confirmText: T('common.delete'),
      danger: true,
    });
    if (!ok) return false;
    try {
      await api.shots.remove(s.id);
      all = all.filter((x) => x.id !== s.id);
      paint();
      toast(T('shots.deleted'), 'ok');
      return true;
    } catch (e) {
      toast(e.message, 'err');
      return false;
    }
  }

  window.Views.screenshots = { render };
})();
