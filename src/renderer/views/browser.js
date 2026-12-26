/* Yeniden kullanılabilir içerik tarayıcı (Keşfet + profil içi içerik keşfi) */
(function () {
  const { el, T, toast, emptyState, spinnerBlock, debounce, iconImg, sourceChip, fmtNum, fmtAgo, go } = window.UI;
  const api = window.api;

  const TYPES = ['mod', 'resourcepack', 'shader', 'modpack', 'datapack'];
  const TYPE_ICON = {
    mod: () => Icons.cube,
    resourcepack: () => Icons.image,
    shader: () => Icons.zap,
    modpack: () => Icons.package,
    datapack: () => Icons.box,
  };
  const SORT_IDS = ['relevance', 'downloads', 'follows', 'updated', 'newest'];

  /**
   * Arama durumu önbelleği. Kullanıcı bir projeye girip geri döndüğünde
   * aynı sonuçları ve aynı kaydırma konumunu görsün diye tutuluyor;
   * router zaten kaydırmayı geri yüklüyor, biz de listeyi geri yüklüyoruz.
   */
  const cache = new Map();
  function cacheKey(opts) {
    return opts.profile ? 'profile:' + opts.profile.id : 'discover';
  }
  function clearCache(key) {
    if (key) cache.delete(key);
    else cache.clear();
  }

  /**
   * @param {object} opts
   *   profile  — verilirse sürüm/loader kilitlenir ve kurulum o profile yapılır
   *   defaultType, types — gösterilecek içerik türleri
   */
  function create(opts = {}) {
    const key = cacheKey(opts);
    const saved = cache.get(key);

    const st = saved
      ? { ...saved, loading: false }
      : {
          query: '',
          type: opts.defaultType || 'mod',
          provider: opts.horizon ? 'horizon' : 'both',
          sort: 'relevance',
          gameVersion: opts.profile ? opts.profile.mcVersion : '',
          loader: opts.profile ? (opts.profile.loader === 'vanilla' ? '' : opts.profile.loader) : '',
          offset: 0,
          limit: 20,
          loading: false,
          exhausted: false,
          hits: [],
          tags: { modrinth: [], curseforge: [] },
        };
    // izin verilmeyen bir tür seçili kalmasın (ör. Horizon profilinde "mod")
    if (opts.types && !opts.types.includes(st.type)) st.type = opts.types[0];
    // Horizon'un loader'ı Modrinth'te yok: kaynak/veri paketlerinde süzgeç olmasın
    if (st.loader === 'horizon') st.loader = '';

    const results = el('div', { class: 'result-list' });
    const more = el('div', { style: { display: 'grid', placeItems: 'center', padding: '18px' } });
    const statusLine = el('div', {
      style: { fontSize: '12px', color: 'var(--amber)', marginBottom: '10px', lineHeight: '1.5' },
    });

    const searchInput = el('input', {
      class: 'input',
      placeholder: T('common.search'),
      value: st.query,
      onInput: debounce((e) => {
        st.query = e.target.value;
        reset();
      }, 360),
    });

    // ---- kaynak
    const providerSeg = el(
      'div',
      { class: 'seg vertical' },
      ...[
        ...(opts.horizon ? [['horizon', 'Horizon']] : []),
        ['both', T('common.all')],
        ['modrinth', 'Modrinth'],
        ['curseforge', 'CurseForge'],
      ].map(([v, label]) =>
        el('button', {
          class: st.provider === v ? 'active' : '',
          text: label,
          'data-v': v,
          onClick: () => {
            st.provider = v;
            [...providerSeg.children].forEach((c) => c.classList.toggle('active', c.dataset.v === v));
            renderTags();
            reset();
          },
        })
      )
    );

    // ---- tür sekmeleri
    const typeSeg = el('div', { class: 'tabs', style: { marginBottom: '14px' } });
    for (const id of opts.types || TYPES) {
      typeSeg.appendChild(
        el('button', {
          class: 'tab' + (st.type === id ? ' active' : ''),
          html: TYPE_ICON[id]() + `<span>${window.UI.esc(T('type.' + id))}</span>`,
          'data-t': id,
          onClick: () => {
            st.type = id;
            st.tags = { modrinth: [], curseforge: [] };
            [...typeSeg.children].forEach((c) => c.classList.toggle('active', c.dataset.t === id));
            loadTags();
            reset();
          },
        })
      );
    }

    const sortSelect = el(
      'select',
      {
        class: 'select',
        onChange: (e) => {
          st.sort = e.target.value;
          reset();
        },
      },
      ...SORT_IDS.map((v) => el('option', { value: v, text: T('sort.' + v), selected: st.sort === v }))
    );

    const versionSelect = el('select', { class: 'select js-filter-version' });
    const loaderSelect = el('select', { class: 'select js-filter-loader' });

    const tagHost = el('div', { class: 'tag-cloud' });
    const tagCard = el(
      'div',
      { class: 'card', style: { padding: '13px' } },
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '9px' } },
        el('div', { style: { fontSize: '12px', fontWeight: 700, color: 'var(--text-2)' }, text: T('common.tags') }),
        el('button', {
          class: 'btn sm ghost',
          text: T('common.clear'),
          style: { padding: '2px 8px', fontSize: '11px', height: 'auto' },
          onClick: () => {
            st.tags = { modrinth: [], curseforge: [] };
            renderTags();
            reset();
          },
        })
      ),
      tagHost
    );

    const filters = el(
      'div',
      { class: 'filters' },
      el(
        'div',
        { class: 'card', style: { padding: '13px' } },
        el('div', { style: { fontSize: '12px', fontWeight: 700, color: 'var(--text-2)', marginBottom: '9px' }, text: T('common.source') }),
        providerSeg
      ),
      el(
        'div',
        { class: 'card', style: { padding: '13px', display: 'grid', gap: '11px' } },
        el('div', { style: { fontSize: '12px', fontWeight: 700, color: 'var(--text-2)' }, text: T('common.filters') }),
        el('div', { class: 'field' }, el('label', { text: T('common.sort') }), sortSelect),
        el('div', { class: 'field' }, el('label', { text: T('common.mcVersion') }), versionSelect),
        el('div', { class: 'field' }, el('label', { text: T('common.loader') }), loaderSelect)
      ),
      tagCard
    );

    // ---- etiketler
    let tagCache = (saved && saved._tagCache) || {};
    async function loadTags() {
      const type = st.type;
      tagHost.innerHTML = '<div class="spinner" style="width:15px;height:15px"></div>';
      try {
        if (!tagCache[type]) tagCache[type] = await api.content.categories(type);
        if (type === st.type) renderTags(); // hızlı geçişte eski türün etiketleri basılmasın
      } catch {
        if (type !== st.type) return;
        tagHost.innerHTML = '';
        tagHost.appendChild(el('div', { style: { fontSize: '11.5px', color: 'var(--text-3)' }, text: T('tags.failed') }));
      }
    }

    function renderTags() {
      const data = tagCache[st.type] || { modrinth: [], curseforge: [] };
      tagHost.innerHTML = '';
      const show = (list, k, label) => {
        if (!list.length) return;
        if (st.provider !== 'both' && st.provider !== k) return;
        tagHost.appendChild(
          el('div', {
            style: {
              fontSize: '10.5px',
              fontWeight: 700,
              color: 'var(--text-3)',
              textTransform: 'uppercase',
              letterSpacing: '.6px',
            },
            text: label,
          })
        );
        const wrap = el('div', { class: 'tag-wrap' });
        for (const c of list.slice(0, 40)) {
          const on = st.tags[k].includes(c.id);
          wrap.appendChild(
            el('button', {
              class: 'tag' + (on ? ' on' : ''),
              text: c.name,
              onClick: () => {
                const arr = st.tags[k];
                const i = arr.indexOf(c.id);
                if (i >= 0) arr.splice(i, 1);
                else if (k === 'curseforge') st.tags.curseforge = [c.id];
                else arr.push(c.id);
                renderTags();
                reset();
              },
            })
          );
        }
        tagHost.appendChild(wrap);
      };
      show(data.modrinth || [], 'modrinth', 'Modrinth');
      show(data.curseforge || [], 'curseforge', 'CurseForge');
      if (!tagHost.children.length) {
        tagHost.appendChild(el('div', { style: { fontSize: '11.5px', color: 'var(--text-3)' }, text: T('tags.none') }));
      }
    }

    // ---- sürüm / loader filtresi
    if (opts.profile) {
      versionSelect.disabled = true;
      loaderSelect.disabled = true;
      versionSelect.innerHTML = `<option>${window.UI.esc(opts.profile.mcVersion)}</option>`;
      loaderSelect.innerHTML = `<option>${window.UI.esc(
        window.UI.LOADER_LABEL[opts.profile.loader] || opts.profile.loader
      )}</option>`;
    } else {
      loaderSelect.innerHTML =
        `<option value="">${window.UI.esc(T('common.all'))}</option>` +
        ['fabric', 'forge', 'neoforge', 'quilt']
          .map((l) => `<option value="${l}"${st.loader === l ? ' selected' : ''}>${window.UI.LOADER_LABEL[l]}</option>`)
          .join('');
      loaderSelect.addEventListener('change', () => {
        st.loader = loaderSelect.value;
        reset();
      });
      versionSelect.innerHTML = `<option value="">${window.UI.esc(T('common.all'))}</option>`;
      api.mc
        .versions(false)
        .then((list) => {
          versionSelect.innerHTML =
            `<option value="">${window.UI.esc(T('common.all'))}</option>` +
            list.map((v) => `<option value="${v.id}"${st.gameVersion === v.id ? ' selected' : ''}>${v.id}</option>`).join('');
        })
        .catch(() => {});
      versionSelect.addEventListener('change', () => {
        st.gameVersion = versionSelect.value;
        reset();
      });
    }

    const searchBar = el(
      'div',
      { class: 'toolbar', style: { marginBottom: '0' } },
      el('div', { class: 'search-box' }, el('span', { html: Icons.search }), searchInput)
    );

    const rightCol = el('div', {}, searchBar, typeSeg, statusLine, results, more);
    const layout = el('div', { class: 'discover-layout' }, filters, rightCol);

    function persist() {
      cache.set(key, { ...st, _tagCache: tagCache, loading: false });
    }

    function reset() {
      st.offset = 0;
      st.page = 0;
      st.pages = 1;
      st.exhausted = false;
      st.hits = [];
      results.innerHTML = '';
      load();
    }

    /** Belirli bir sayfaya gider; sonuçları değiştirip listenin başına kaydırır. */
    function goPage(n) {
      if (st.loading) return;
      const target = Math.max(0, Math.min(n, (st.pages || 1) - 1));
      st.page = target;
      st.offset = target * st.limit;
      st.hits = [];
      results.innerHTML = '';
      load().then(() => {
        const top = results.getBoundingClientRect().top;
        const main = document.getElementById('main');
        if (main && top < 0) main.scrollTop += top - 80;
      });
    }

    /**
     * Sayfa gezgini: « ‹ 1 … 4 5 6 … 20 › »
     * Sonsuz kaydırma yerine istendi; hangi sayfada olunduğu ve kaç sayfa
     * olduğu görünüyor, istenen sayfaya doğrudan gidilebiliyor.
     */
    function paintPager() {
      more.innerHTML = '';
      const total = st.pages || 1;
      if (total <= 1) return;
      const cur = st.page || 0;
      const bar = el('div', { class: 'pager' });
      const btn = (label, page, { active = false, disabled = false, title } = {}) =>
        el('button', {
          class: 'pg' + (active ? ' on' : ''),
          html: label,
          title: title || '',
          disabled: disabled || active,
          onClick: () => goPage(page),
        });
      bar.appendChild(btn(Icons.back, cur - 1, { disabled: cur === 0, title: T('discover.prevPage') }));
      const shown = new Set([0, total - 1, cur - 2, cur - 1, cur, cur + 1, cur + 2].filter((n) => n >= 0 && n < total));
      let prev = -1;
      for (const n of [...shown].sort((a, b) => a - b)) {
        if (prev >= 0 && n - prev > 1) bar.appendChild(el('span', { class: 'pg-gap', text: '…' }));
        bar.appendChild(btn(String(n + 1), n, { active: n === cur }));
        prev = n;
      }
      bar.appendChild(btn(Icons.forward, cur + 1, { disabled: cur >= total - 1, title: T('discover.nextPage') }));
      more.appendChild(bar);
    }

    /**
     * Her aramanın sıra numarası var. Eskiden bir arama sürerken sekme
     * değiştirilirse yeni arama hiç başlamıyor, eski sekmenin sonucu gelince
     * ekrana basılıyordu (Modlar'dan Shaderlar'a hızlı geçince modlar
     * görünüyordu). Artık yalnız EN SON başlatılan aramanın sonucu çiziliyor.
     */
    let loadSeq = 0;
    /**
     * Horizon kaynağı: Horizon'un kendi mod dizini. Dizin küçük ve tek dosya;
     * sayfalama burada yapılıyor. Horizon Java modlarını ve Iris shader'larını
     * çalıştırmadığı için Horizon profilinde Modrinth/CurseForge'da bu iki tür
     * gösterilmiyor, Horizon'a yönlendiriliyor.
     */
    const HZ_KIND = { mod: 'mod', shader: 'shader', resourcepack: 'resourcepack', datapack: 'datapack' };
    async function loadHorizon(my) {
      const all = await api.horizon.search(st.query, HZ_KIND[st.type] || st.type);
      if (my !== loadSeq) return;
      more.innerHTML = '';
      statusLine.textContent = '';
      const per = st.limit || 20;
      st.pages = Math.max(1, Math.ceil(all.length / per));
      const page = all.slice((st.page || 0) * per, (st.page || 0) * per + per);
      results.innerHTML = '';
      if (!page.length) {
        results.appendChild(emptyState(Icons.search, T('common.noResults'), ''));
        paintPager();
        return;
      }
      for (const h of page) {
        const hit = {
          source: 'horizon',
          id: h.id,
          title: h.title,
          author: h.authors.join(', '),
          description: h.description,
          icon: h.icon,
          downloads: h.downloads,
          projectType: st.type,
          horizon: h,
        };
        st.hits.push(hit);
        results.appendChild(card(hit));
      }
      paintPager();
    }
    async function load() {
      const my = ++loadSeq;
      st.loading = true;
      more.innerHTML = '';
      more.appendChild(spinnerBlock(T('discover.searching')));
      if (st.provider === 'horizon') {
        try {
          await loadHorizon(my);
        } catch (e) {
          if (my !== loadSeq) return;
          more.innerHTML = '';
          results.appendChild(emptyState(Icons.alert, T('discover.searchFailed'), e.message));
        } finally {
          if (my === loadSeq) st.loading = false;
        }
        return;
      }
      if (opts.horizon && (st.type === 'mod' || st.type === 'shader')) {
        more.innerHTML = '';
        statusLine.textContent = '';
        results.innerHTML = '';
        results.appendChild(emptyState(Icons.horizon, T('hz.useHorizonTitle'), T('hz.useHorizonHint')));
        st.pages = 1;
        paintPager();
        st.loading = false;
        return;
      }
      try {
        const res = await api.content.search({
          query: st.query,
          type: st.type,
          provider: st.provider,
          sort: st.sort,
          gameVersion: st.gameVersion || '',
          loader: st.type === 'mod' || st.type === 'modpack' ? st.loader || '' : '',
          tags: st.tags,
          offset: st.offset,
          limit: st.limit,
        });
        if (my !== loadSeq) return; // bu arada başka bir arama başladı
        more.innerHTML = '';
        statusLine.textContent =
          res.errors && res.errors.length
            ? res.errors.map((e) => `${e.provider}: ${e.message.split('\n')[0]}`).join(' · ')
            : '';

        st.pages = res.pages || 1;
        if (typeof res.page === 'number') st.page = res.page;
        if (!res.hits.length) {
          results.appendChild(emptyState(Icons.search, T('common.noResults'), ''));
          paintPager();
          persist();
          return;
        }
        results.innerHTML = '';
        for (const hit of res.hits) {
          st.hits.push(hit);
          results.appendChild(card(hit));
        }
        paintPager();
        persist();
      } catch (e) {
        if (my !== loadSeq) return;
        more.innerHTML = '';
        results.appendChild(emptyState(Icons.alert, T('discover.searchFailed'), e.message));
      } finally {
        if (my === loadSeq) st.loading = false;
      }
    }

    /** Sonuç satırı — kartın her yerine tıklanınca proje sayfası açılır. */
    function card(hit) {
      const installed = opts.isInstalled ? opts.isInstalled(hit) : false;

      const side = el('div', { class: 'result-side' });
      const hz = hit.source === 'horizon' ? hit.horizon : null;
      if (hz && !hz.installable && !installed) {
        side.appendChild(el('span', { class: 'chip', title: hz.reason === 'native' ? T('hz.nativeNote') : '', text: T('hz.notSupported') }));
      } else if (installed) {
        side.appendChild(el('div', { class: 'installed-tag', html: Icons.check + `<span>${window.UI.esc(T('common.installed'))}</span>` }));
      } else if (opts.onInstall) {
        side.appendChild(
          el('button', {
            class: 'btn primary sm',
            html: Icons.download + `<span>${window.UI.esc(T('common.install'))}</span>`,
            onClick: (e) => {
              e.stopPropagation();
              opts.onInstall(hit, e.currentTarget);
            },
          })
        );
      }

      return el(
        'button',
        {
          class: 'result-card',
          onClick: () =>
            hit.source === 'horizon'
              ? hz && hz.source && api.app.openExternal(hz.source)
              : go('project', {
              source: hit.source,
              id: hit.id,
              title: hit.title,
              profileId: opts.profile ? opts.profile.id : null,
              type: hit.projectType || st.type,
            }),
        },
        iconImg(hit.icon, hit.title),
        el(
          'div',
          { class: 'body' },
          el(
            'div',
            { class: 'result-head' },
            el('span', { class: 't', text: hit.title }),
            hit.author ? el('span', { class: 'by', text: hit.author }) : null,
            el('span', { html: sourceChip(hit.source) })
          ),
          el('div', { class: 'ds', text: hit.description || '' }),
          el(
            'div',
            { class: 'result-foot' },
            el('span', { class: 'stat', html: Icons.download + `<span>${fmtNum(hit.downloads)}</span>` }),
            hit.follows ? el('span', { class: 'stat', html: Icons.star + `<span>${fmtNum(hit.follows)}</span>` }) : null,
            hit.updated ? el('span', { class: 'stat', html: Icons.clock + `<span>${window.UI.esc(fmtAgo(hit.updated))}</span>` }) : null,
            ...(hit.loaders || []).slice(0, 3).map((l) => el('span', { html: window.UI.loaderChip(l) }))
          )
        ),
        side
      );
    }

    // kayıtlı sonuç varsa tekrar ağa çıkma
    if (saved && saved.hits && saved.hits.length) {
      for (const hit of saved.hits) results.appendChild(card(hit));
      paintPager();
      if (Object.keys(tagCache).length) renderTags();
      else loadTags();
    } else {
      load();
      loadTags();
    }

    return { node: layout, reset, state: st };
  }

  /** Proje açıklamalarındaki ham HTML'i güvenli, sade bir HTML'e çevirir. */
  function renderMarkdown(md) {
    let s = String(md || '').slice(0, 40000);

    // Açıklamalar sık sık ham HTML içeriyor: anlamlı etiketleri metne çevirip
    // gerisini tamamen atıyoruz, SONRA kaçırıyoruz. Sıra bozulmamalı.
    s = s.replace(/<iframe[\s\S]*?<\/iframe>/gi, '');
    s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/p>/gi, '\n\n');
    s = s.replace(/<hr\s*\/?>/gi, '\n\n');
    s = s.replace(/<li[^>]*>/gi, '\n- ');
    s = s.replace(/<\/(h[1-6])>/gi, '\n\n');
    s = s.replace(/<h1[^>]*>/gi, '\n# ');
    s = s.replace(/<h2[^>]*>/gi, '\n## ');
    s = s.replace(/<h[3-6][^>]*>/gi, '\n### ');
    /* Görseller kendi satırına zorlanmasın: yan yana yazılmışlarsa öyle
       kalsınlar. Eskiden her görselin etrafına boş satır konuyordu. */
    s = s.replace(/<img[^>]*src=["']([^"']+)["'][^>]*>/gi, '![]($1)');
    s = s.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');
    s = s.replace(/<[^>]+>/g, '');
    s = s
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    s = s.replace(/\n{3,}/g, '\n\n').trim();

    /**
     * CurseForge açıklamalarında bağlantılar "/linkout?remoteUrl=<iki kez
     * kodlanmış adres>" biçiminde geliyor. Bunlar göreli adres olduğu için
     * eskiden hiç eşleşmiyor, markdown ham metin olarak ekranda kalıyordu.
     * Gerçek adresi çıkarıp normal bağlantıya çeviriyoruz.
     */
    s = s.replace(/\/linkout\?remoteUrl=([^\s)]+)/g, (m, enc) => {
      try {
        let u = decodeURIComponent(enc);
        if (/%[0-9a-f]{2}/i.test(u)) u = decodeURIComponent(u);
        return /^https?:\/\//i.test(u) ? u : m;
      } catch {
        return m;
      }
    });

    s = window.UI.esc(s);
    // bağlantı içine alınmış görsel:  [![alt](görsel)](adres)
    s = s.replace(
      /\[!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$3" target="_blank" rel="noreferrer"><img alt="$1" src="$2" loading="lazy"></a>'
    );
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<img alt="$1" src="$2" loading="lazy">');
    /* Bağlantı metninde bir kat iç içe köşeli parantez olabilir: [[guide]](adres).
       Eski desen ilk "]" işaretinde duruyor, bağlantı ham markdown kalıyordu. */
    s = s.replace(
      /\[((?:[^\[\]]|\[[^\]]*\])+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>'
    );
    /* Çözülemeyen markdown bağlantısını ham bırakmak yerine yalnız metnini göster. */
    s = s.replace(/\[((?:[^\[\]]|\[[^\]]*\])+)\]\([^)\s]*\)/g, '$1');
    s = s.replace(/^###\s?(.+)$/gm, '<h3>$1</h3>');
    s = s.replace(/^##\s?(.+)$/gm, '<h2>$1</h2>');
    s = s.replace(/^#\s?(.+)$/gm, '<h1>$1</h1>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // yatay çizgi ve italik: açıklamalarda sık geçiyor, ham kalıyordu
    s = s.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '<hr>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/gm, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gm, '$1<em>$2</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // ardışık madde satırlarını TEK bir listede topla
    s = s.replace(/^[-*]\s+(.+)$/gm, '<li>$1</li>');
    s = s.replace(/(?:<li>.*?<\/li>\n?)+/g, (block) => '<ul>' + block.replace(//g, '') + '</ul>');
    s = s.replace(//g, '');
    s = s.replace(/\n{2,}/g, '</p><p>');
    return '<p>' + s + '</p>';
  }

  window.ContentBrowser = { create, renderMarkdown, clearCache, TYPES };
})();
