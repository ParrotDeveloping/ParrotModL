/* Proje sayfası — keşiften bir içeriğe tıklanınca açılan TAM SAYFA görünüm. */
(function () {
  const { el, T, toast, modal, go, emptyState, spinnerBlock, fmtNum, fmtAgo, fmtBytes, iconImg, sourceChip } = window.UI;
  const api = window.api;
  const State = window.State;

  /**
   * @param {{source, id, title, type, profileId}} param
   */
  async function render(host, param) {
    if (!param || !param.id) {
      host.appendChild(emptyState(Icons.alert, T('common.notFound'), ''));
      return;
    }

    const profile = param.profileId ? State.profiles.find((p) => p.id === param.profileId) : null;

    const loading = spinnerBlock(T('common.loading'));
    host.appendChild(loading);

    /**
     * Bu içerik profilde kurulu mu? Kuruluysa "Buraya kur" yerine "Sürüm
     * değiştir" gösteriyoruz ve Sürümler sekmesinde kullanılan sürümü
     * işaretliyoruz.
     */
    let installed = null;
    if (profile) {
      try {
        const list = await api.profiles.content(profile.id);
        installed = list.find((c) => String(c.projectId) === String(param.id) && c.source === param.source) || null;
      } catch {}
    }

    let proj;
    let versions = [];
    try {
      proj = await api.content.project(param.source, param.id);
      versions = await api.content.versions(
        param.source,
        param.id,
        profile && profile.loader !== 'vanilla' ? profile.loader : '',
        profile ? profile.mcVersion : ''
      );
    } catch (e) {
      loading.remove();
      host.appendChild(emptyState(Icons.alert, T('project.loadFailed'), e.message));
      return;
    }
    loading.remove();

    // ---------- üst blok ----------
    const installArea = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '14px' } });

    host.appendChild(
      el(
        'div',
        { class: 'project-hero' },
        iconImg(proj.icon, proj.title),
        el(
          'div',
          { class: 'body' },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
            el('h1', { text: proj.title }),
            el('span', { html: sourceChip(param.source) })
          ),
          el('div', { class: 'ds', text: proj.description || '' }),
          el(
            'div',
            { class: 'project-stats' },
            el('span', { class: 'stat', html: Icons.download + `<span>${fmtNum(proj.downloads)}</span>` }),
            proj.follows ? el('span', { class: 'stat', html: Icons.star + `<span>${fmtNum(proj.follows)}</span>` }) : null,
            proj.license ? el('span', { class: 'stat', html: Icons.shield + `<span>${window.UI.esc(proj.license)}</span>` }) : null,
            ...(proj.loaders || []).slice(0, 4).map((l) => el('span', { html: window.UI.loaderChip(l) }))
          ),
          installArea
        )
      )
    );

    // kurulum düğmeleri
    if (profile) {
      installArea.appendChild(
        installed
          ? el('button', {
              class: 'btn primary',
              html: Icons.versions + `<span>${window.UI.esc(T('profile.changeVersion'))}</span>`,
              onClick: () => openVersionsTab(),
            })
          : el('button', {
              class: 'btn primary',
              html: Icons.download + `<span>${window.UI.esc(T('discover.installTo'))}</span>`,
              onClick: (e) => installInto(profile, proj, param, null, e.currentTarget),
            })
      );
    } else {
      installArea.appendChild(
        el('button', {
          class: 'btn primary',
          html: Icons.download + `<span>${window.UI.esc(T('common.install'))}</span>`,
          onClick: () => window.Views.discover.chooseTarget(toHit(proj, param), null),
        })
      );
    }
    installArea.appendChild(
      el('button', {
        class: 'btn',
        html: Icons.external + `<span>${window.UI.esc(T('project.page'))}</span>`,
        onClick: () => api.app.openExternal(proj.url),
      })
    );
    if (proj.source_url) {
      installArea.appendChild(
        el('button', {
          class: 'btn',
          html: Icons.link + `<span>${window.UI.esc(T('project.sourceCode'))}</span>`,
          onClick: () => api.app.openExternal(proj.source_url),
        })
      );
    }
    if (proj.issues) {
      installArea.appendChild(
        el('button', {
          class: 'btn',
          html: Icons.alert + `<span>${window.UI.esc(T('project.issues'))}</span>`,
          onClick: () => api.app.openExternal(proj.issues),
        })
      );
    }

    // ---------- sekmeler ----------
    const tabs = el('div', { class: 'tabs' });
    const pane = el('div', {});
    const defs = [
      { id: 'desc', label: T('project.description'), icon: () => Icons.list, build: buildDescription },
      { id: 'versions', label: `${T('project.versions')} (${versions.length})`, icon: () => Icons.package, build: buildVersions },
      { id: 'info', label: T('project.info'), icon: () => Icons.info, build: buildInfo },
    ];
    for (const d of defs) {
      const b = el('button', {
        class: 'tab',
        html: d.icon() + `<span>${window.UI.esc(d.label)}</span>`,
        onClick: () => {
          [...tabs.children].forEach((c) => c.classList.remove('active'));
          b.classList.add('active');
          pane.innerHTML = '';
          pane.appendChild(d.build());
        },
      });
      tabs.appendChild(b);
      d._btn = b;
    }
    host.appendChild(tabs);
    host.appendChild(pane);
    defs[0]._btn.click();

    /** "Sürüm değiştir" düğmesi Sürümler sekmesine götürür. */
    function openVersionsTab() {
      const d = defs.find((x) => x.id === 'versions');
      if (d && d._btn) {
        d._btn.click();
        d._btn.scrollIntoView({ block: 'nearest' });
      }
    }

    // ---------- sekme içerikleri ----------
    function buildDescription() {
      const wrap = el('div', {});
      if (proj.gallery && proj.gallery.length) {
        const strip = el('div', { class: 'gallery-strip' });
        for (const g of proj.gallery.slice(0, 14)) {
          strip.appendChild(el('img', { src: g.url, loading: 'lazy', alt: '', onClick: () => lightbox(g.url) }));
        }
        wrap.appendChild(strip);
      }
      const md = el('div', {
        class: 'markdown',
        html: window.ContentBrowser.renderMarkdown(proj.body || proj.description || ''),
      });
      // açıklamadaki görseller/GIF'ler küçük duruyor; tıklayınca tam boy açılsın
      md.addEventListener('click', (e) => {
        const img = e.target.closest && e.target.closest('img');
        if (img && img.src) lightbox(img.src);
      });
      wrap.appendChild(md);
      return wrap;
    }

    function buildVersions() {
      if (!versions.length) return emptyState(Icons.alert, T('project.noVersions'), T('project.noVersionsHint'));
      const list = el('div', { class: 'row-list' });
      for (const v of versions.slice(0, 80)) {
        list.appendChild(
          el(
            'div',
            { class: 'row-item' },
            el('div', { class: 'ph', html: Icons.package }),
            el(
              'div',
              { class: 'info' },
              el('div', { class: 'nm', text: v.name || v.versionNumber }),
              el('div', {
                class: 'sub',
                text: [
                  (v.gameVersions || []).slice(0, 5).join(', '),
                  (v.loaders || []).join(', '),
                  v.file && v.file.size ? fmtBytes(v.file.size) : null,
                  fmtAgo(v.date),
                ]
                  .filter(Boolean)
                  .join(' · '),
              })
            ),
            el('span', {
              class: 'chip ' + (v.type === 'release' ? 'green' : v.type === 'beta' ? 'amber' : 'red'),
              text: v.type,
            }),
            profile
              ? installed && String(installed.versionId) === String(v.id)
                ? el('span', { class: 'chip green', text: T('profile.installedChip') })
                : el('button', {
                    class: 'btn primary sm',
                    text: installed ? T('profile.useThis') : T('common.install'),
                    onClick: (e) => installInto(profile, proj, param, v, e.currentTarget),
                  })
              : null,
            el('button', {
              class: 'btn icon sm ghost',
              html: Icons.download,
              title: T('discover.downloadToFolder'),
              onClick: async () => {
                try {
                  const r = await api.content.downloadToFolder({
                    source: param.source,
                    projectId: param.id,
                    versionId: v.id,
                  });
                  if (r) toast(r.name, 'ok');
                } catch (e) {
                  toast(e.message, 'err');
                }
              },
            })
          )
        );
      }
      return list;
    }

    function buildInfo() {
      const dl = el('dl', { class: 'kv' });
      const add = (k, v) => {
        if (!v) return;
        dl.appendChild(el('dt', { text: k }));
        dl.appendChild(el('dd', { text: String(v) }));
      };
      add(T('project.type'), T('type.' + proj.projectType, proj.projectType));
      add(T('project.downloads'), fmtNum(proj.downloads));
      add(T('project.followers'), fmtNum(proj.follows));
      add(T('project.categories'), (proj.categories || []).join(', '));
      add(T('common.loader'), (proj.loaders || []).join(', '));
      add(T('project.license'), proj.license);
      add(T('project.gameVersions'), (proj.gameVersions || []).slice(-16).join(', '));
      return el('div', {}, dl);
    }
  }

  function toHit(proj, param) {
    return {
      source: param.source,
      id: param.id,
      title: proj.title,
      icon: proj.icon,
      description: proj.description,
      projectType: proj.projectType || param.type || 'mod',
    };
  }

  async function installInto(profile, proj, param, version, btn) {
    const original = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>';
    }
    try {
      const type = proj.projectType === 'modpack' ? 'mod' : proj.projectType || param.type || 'mod';
      const res = await api.profiles.install(profile.id, {
        source: param.source,
        projectId: param.id,
        versionId: version ? version.id : null,
        type,
        withDependencies: true,
      });
      const deps = res.installed.length - 1;
      toast(
        deps > 0 ? T('profile.installedDeps', { name: proj.title, n: deps }) : T('profile.installed', { name: proj.title }),
        'ok'
      );
      if (res.missing && res.missing.length) toast(T('profile.missingDeps', { n: res.missing.length }), 'err');
      if (btn) {
        btn.innerHTML = Icons.check + `<span>${window.UI.esc(T('common.installed'))}</span>`;
        btn.classList.remove('primary');
      }
    } catch (e) {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = original;
      }
      toast(e.message, 'err', T('profile.installFailed'), 9000);
    }
  }

  function lightbox(url) {
    const box = el(
      'div',
      { class: 'lightbox', onClick: (e) => e.target === box && box.remove() },
      el('img', { src: url, alt: '' }),
      el('button', { class: 'btn icon lb-close', html: Icons.x, onClick: () => box.remove() })
    );
    document.body.appendChild(box);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        box.remove();
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);
  }

  window.Views.project = { render };
})();
