'use strict';
/** Unified content layer over Modrinth + CurseForge. */
const modrinth = require('./modrinth');
const curseforge = require('./curseforge');

const PROVIDERS = { modrinth, curseforge };

function provider(name) {
  return PROVIDERS[name] || modrinth;
}

/**
 * Search one or both providers and merge results.
 * @param {{provider:'modrinth'|'curseforge'|'both'}} opts
 */
async function search(opts = {}) {
  const which = opts.provider || 'both';
  const limit = opts.limit || 20;

  // Etiketler her iki sitede farklı çalışıyor: Modrinth isimle (facet),
  // CurseForge sayısal kategori kimliğiyle filtreliyor.
  const tags = opts.tags || {};
  const mrOpts = { ...opts, categories: tags.modrinth || [] };
  const cfOpts = { ...opts, categoryId: (tags.curseforge || [])[0] || null };

  /* CurseForge dizin+sayfa toplamını 10.000 ile sınırlıyor; ötesini istemeyelim. */
  const MAX_INDEX = 10000;
  const page = Math.max(0, Math.floor((opts.offset || 0) / limit));

  if (which !== 'both') {
    const r = await provider(which).search(which === 'modrinth' ? mrOpts : cfOpts);
    const pages = Math.max(1, Math.min(Math.ceil((r.total || 0) / limit), Math.floor(MAX_INDEX / limit)));
    return { total: r.total, pages, page, hits: r.hits, errors: [] };
  }
  /**
   * İki kaynak birlikteyken her birinden sayfa başına yarım sayfa istiyoruz.
   * Eskiden her ikisine de ortak "offset" gidiyordu; kaydırma 20 ilerlerken her
   * kaynaktan 10 sonuç geldiği için her kaynağın sonuçlarının yarısı atlanıyordu.
   */
  const half = Math.max(5, Math.ceil(limit / 2));
  const providerOffset = page * half;
  const errors = [];
  const [a, b] = await Promise.all([
    modrinth.search({ ...mrOpts, limit: half, offset: providerOffset }).catch((e) => {
      errors.push({ provider: 'modrinth', message: e.message });
      return { total: 0, hits: [] };
    }),
    curseforge.search({ ...cfOpts, limit: half, offset: providerOffset }).catch((e) => {
      errors.push({ provider: 'curseforge', message: e.message });
      return { total: 0, hits: [] };
    }),
  ]);
  // interleave so both sources are visible
  const hits = [];
  const max = Math.max(a.hits.length, b.hits.length);
  for (let i = 0; i < max; i++) {
    if (a.hits[i]) hits.push(a.hits[i]);
    if (b.hits[i]) hits.push(b.hits[i]);
  }
  const pagesOf = (t) => Math.ceil((t || 0) / half);
  const pages = Math.max(1, Math.min(Math.max(pagesOf(a.total), pagesOf(b.total)), Math.floor(MAX_INDEX / half)));
  return { total: (a.total || 0) + (b.total || 0), pages, page, hits, errors };
}

function getProject(source, id) {
  return provider(source).getProject(id);
}

/**
 * Arama filtrelerinde kullanılacak etiketler. Modrinth ve CurseForge'un kendi
 * kategori listeleri çekilip kaynağıyla birlikte döner.
 */
async function categories(type = 'mod') {
  const out = { modrinth: [], curseforge: [] };
  const [mr, cf] = await Promise.allSettled([modrinth.categories(), curseforge.categories(type)]);
  if (mr.status === 'fulfilled') {
    out.modrinth = (mr.value || [])
      .filter((c) => !c.project_type || c.project_type === type)
      .filter((c) => c.header !== 'resolutions' && c.header !== 'performance impact')
      .map((c) => ({ id: c.name, name: c.name, header: c.header || '' }));
    // aynı isimli kategoriler birden çok başlıkta gelebiliyor
    const seen = new Set();
    out.modrinth = out.modrinth.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  }
  if (cf.status === 'fulfilled') out.curseforge = cf.value || [];
  return out;
}

function getVersions(source, id, opts) {
  return provider(source).getVersions(id, opts);
}

function bestVersion(source, id, opts) {
  return provider(source).bestVersion(id, opts);
}

/**
 * Resolve a version + all required dependencies (recursively).
 * Returns { root, deps:[], missing:[] }
 */
async function resolveWithDependencies(source, version, { loader, gameVersion, maxDepth = 4 } = {}) {
  const api = provider(source);
  const seen = new Set([String(version.projectId)]);
  const deps = [];
  const missing = [];

  async function walk(ver, depth) {
    if (depth > maxDepth) return;
    for (const d of ver.dependencies || []) {
      if (d.type !== 'required') continue;
      const key = String(d.projectId || d.versionId);
      if (!key || key === 'null' || seen.has(key)) continue;
      seen.add(key);
      try {
        let dv = null;
        if (d.versionId && source === 'modrinth') {
          dv = await modrinth.getVersion(d.versionId);
        } else if (d.projectId) {
          dv = await api.bestVersion(d.projectId, { loader, gameVersion });
        }
        if (!dv || !dv.file || !dv.file.url) {
          missing.push({ projectId: d.projectId, reason: 'uygun sürüm bulunamadı' });
          continue;
        }
        let meta = null;
        try {
          meta = await api.getProject(d.projectId || dv.projectId);
        } catch {}
        deps.push({ version: dv, project: meta });
        await walk(dv, depth + 1);
      } catch (e) {
        missing.push({ projectId: d.projectId, reason: e.message });
      }
    }
  }

  await walk(version, 0);
  return { root: version, deps, missing };
}

module.exports = { search, getProject, getVersions, bestVersion, resolveWithDependencies, provider, categories };
