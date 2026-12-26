/* Keşfet — Modrinth + CurseForge içerik tarayıcısı.
   param.profileId verilirse "profil içi içerik keşfi" kipinde çalışır. */
(function () {
  const { el, T, toast, modal, go, emptyState, iconImg } = window.UI;
  const api = window.api;
  const State = window.State;

  async function render(host, param) {
    await window.UI.loadProfiles();
    const profile = param && param.profileId ? State.profiles.find((p) => p.id === param.profileId) : null;
    /**
     * Profil içi içerik keşfi ayrı bir rota (instanceContent) üzerinden açılıyor;
     * böylece kenar çubuğundaki Keşfet sekmesi etkin görünmüyor. Tek farkı:
     * bir profile mod paketi kurulamayacağı için "Mod paketleri" türü yok.
     */
    // Horizon profillerinde kaynaklara "Horizon" eklenir: modlar ve shader'lar
    // oradan gelir (Horizon Java modlarını ve Iris/OptiFine shader'larını çalıştırmıyor)
    const isHorizon = profile && profile.loader === 'horizon';
    const types = profile ? window.ContentBrowser.TYPES.filter((t) => t !== 'modpack') : window.ContentBrowser.TYPES;

    // profil kipinde kurulu içeriği bilelim ki "İndirildi" yazabilelim
    let installedKeys = new Set();
    if (profile) {
      try {
        const items = await api.profiles.content(profile.id);
        installedKeys = new Set(items.filter((c) => c.projectId).map((c) => c.source + ':' + c.projectId));
      } catch {}
    }

    // ana Keşfet sekmesinde başlık kartı yok; profil içinden açılınca profil adı ve geri düğmesi kalır
    if (profile) host.appendChild(
      el(
        'div',
        { class: 'page-head' },
        el(
          'div',
          {},
          el('h1', { text: profile ? profile.name : T('discover.title') }),
          el('p', { text: profile ? T('profile.browseContent') : T('discover.subtitle') })
        ),
        profile
          ? el(
              'div',
              { class: 'head-actions' },
              el('button', {
                class: 'btn',
                html: Icons.back + `<span>${window.UI.esc(T('common.back'))}</span>`,
                onClick: () => go('profile', profile.id),
              })
            )
          : null
      )
    );

    const browser = window.ContentBrowser.create({
      profile,
      types,
      defaultType: profile && profile.loader === 'vanilla' ? 'resourcepack' : 'mod',
      horizon: isHorizon,
      isInstalled: (hit) => installedKeys.has(hit.source + ':' + hit.id),
      onInstall: profile
        ? (hit, btn) => installInto(profile, hit, btn, installedKeys)
        : (hit) => chooseTarget(hit, null),
    });
    host.appendChild(browser.node);
  }

  async function installInto(profile, hit, btn, installedKeys) {
    const original = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>';
    }
    try {
      if (hit.source === 'horizon') {
        await api.horizon.install(profile.id, hit.id);
        toast(T('hz.installed', { name: hit.title }), 'ok');
        if (installedKeys) installedKeys.add(hit.source + ':' + hit.id);
        if (btn) btn.replaceWith(el('div', { class: 'installed-tag', html: Icons.check + `<span>${window.UI.esc(T('common.installed'))}</span>` }));
        return;
      }
      const type = hit.projectType === 'modpack' ? 'mod' : hit.projectType || 'mod';
      const res = await api.profiles.install(profile.id, {
        source: hit.source,
        projectId: hit.id,
        versionId: null,
        type,
        withDependencies: true,
      });
      const deps = res.installed.length - 1;
      toast(
        deps > 0 ? T('profile.installedDeps', { name: hit.title, n: deps }) : T('profile.installed', { name: hit.title }),
        'ok'
      );
      if (res.missing && res.missing.length) toast(T('profile.missingDeps', { n: res.missing.length }), 'err');
      if (installedKeys) installedKeys.add(hit.source + ':' + hit.id);
      if (btn) {
        const tag = el('div', {
          class: 'installed-tag',
          html: Icons.check + `<span>${window.UI.esc(T('common.installed'))}</span>`,
        });
        btn.replaceWith(tag);
      }
    } catch (e) {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = original;
      }
      toast(e.message, 'err', T('profile.installFailed'), 9000);
    }
  }

  // ---------------------------------------------------------------- hedef seçimi
  function optionCard(icon, title, desc, onClick) {
    return el(
      'button',
      { class: 'option-card', onClick },
      el('span', { class: 'oc-ic', html: icon }),
      el('span', { class: 'oc-body' }, el('b', { text: title }), el('span', { text: desc })),
      el('span', { class: 'oc-go', html: Icons.forward })
    );
  }

  /** "İndir"e basınca: profile mi, yeni profil olarak mı, dosya olarak mı? */
  function chooseTarget(hit, version) {
    const isModpack = hit.projectType === 'modpack';
    const m = modal({
      title: T('discover.howToInstall'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el(
          'div',
          { style: { display: 'flex', gap: '12px', alignItems: 'center' } },
          iconImg(hit.icon, hit.title),
          el(
            'div',
            { style: { minWidth: 0 } },
            el('div', { style: { fontWeight: 700 }, text: hit.title }),
            el('div', { style: { fontSize: '12px', color: 'var(--text-3)' }, text: hit.description || '' })
          )
        ),
        el('div', { style: { height: '1px', background: 'var(--border)' } }),
        optionCard(
          Icons.cube,
          isModpack ? T('discover.asNewProfile') : T('discover.toProfile'),
          isModpack ? T('discover.asNewProfileHint') : T('discover.toProfileHint'),
          () => {
            m.close();
            isModpack ? installModpack(hit, version) : pickProfile(hit, version);
          }
        ),
        optionCard(Icons.folder, T('discover.toFolder'), T('discover.toFolderHint'), async () => {
          m.close();
          try {
            const r = await api.content.downloadToFolder({
              source: hit.source,
              projectId: hit.id,
              versionId: version ? version.id : null,
              gameVersion: filterValue('.js-filter-version'),
              loader: filterValue('.js-filter-loader'),
            });
            if (r) toast(r.name, 'ok');
          } catch (e) {
            toast(e.message, 'err', null, 8000);
          }
        })
      ),
    });
  }

  function filterValue(sel) {
    const s = document.querySelector(sel);
    return s && !s.disabled ? s.value : '';
  }

  async function pickProfile(hit, version) {
    if (!State.profiles.length) {
      const m0 = modal({
        title: T('discover.noProfiles'),
        body: el('p', { text: T('discover.noProfilesHint'), style: { color: 'var(--text-2)' } }),
        footer: el('button', {
          class: 'btn primary',
          text: T('home.newInstance'),
          onClick: () => {
            m0.close();
            go('home');
            setTimeout(() => window.Views.home.pickInstanceType(), 250);
          },
        }),
      });
      return;
    }

    const list = el('div', { class: 'row-list' });
    const m = modal({ title: T('discover.pickProfile'), subtitle: hit.title, width: 'wide', body: list });
    const type = hit.projectType === 'modpack' ? 'mod' : hit.projectType || 'mod';

    for (const p of State.profiles) {
      const slot = el('span', { html: '<span class="spinner" style="width:15px;height:15px"></span>' });
      const row = el(
        'div',
        { class: 'row-item' },
        p.iconUrl ? el('img', { src: p.iconUrl, alt: '' }) : el('div', { class: 'ph', html: Icons.cube }),
        el(
          'div',
          { class: 'info' },
          el('div', { class: 'nm', text: p.name }),
          el('div', { class: 'sub', text: `${window.UI.LOADER_LABEL[p.loader] || p.loader} ${p.mcVersion}` })
        ),
        slot
      );
      list.appendChild(row);

      (async () => {
        try {
          const c = await api.profiles.compatibility(p.id, hit.source, hit.id, type);
          slot.innerHTML = '';
          if (!c.ok) {
            slot.appendChild(el('span', { class: 'chip red', text: T('discover.incompatible'), title: c.reason }));
            row.style.opacity = '0.6';
            row.title = c.reason;
            return;
          }
          slot.appendChild(
            el('button', {
              class: 'btn primary sm',
              text: T('discover.installTo'),
              onClick: (e) => installInto(p, hit, e.currentTarget, null),
            })
          );
        } catch (e) {
          slot.innerHTML = '';
          slot.appendChild(el('span', { class: 'chip red', text: T('discover.incompatible'), title: e.message }));
          row.style.opacity = '0.6';
          row.title = e.message;
        }
      })();
    }
  }

  async function installModpack(hit, version) {
    const kill = toast(T('discover.modpackInstalling'), 'info', hit.title, 600000);
    try {
      const p = await api.profiles.installModpack({
        source: hit.source,
        projectId: hit.id,
        versionId: version ? version.id : null,
        name: hit.title,
      });
      kill();
      await window.UI.loadProfiles();
      toast(p.name, 'ok');
      go('profile', p.id);
    } catch (e) {
      kill();
      toast(e.message, 'err', T('profile.installFailed'), 10000);
    }
  }

  window.Views.discover = { render, chooseTarget };
  /* Aynı görünüm, ayrı rota: profil içinden açılan içerik keşfi. */
  window.Views.instanceContent = { render, chooseTarget };
})();
