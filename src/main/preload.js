'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function call(channel, payload) {
  return ipcRenderer.invoke(channel, payload).then((res) => {
    if (!res) throw new Error('Yanıt alınamadı.');
    if (!res.ok) throw new Error(res.error);
    return res.data;
  });
}

const listeners = new Map();
function on(channel, cb) {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  listeners.set(cb, { channel, fn });
  return () => off(channel, cb);
}
function off(channel, cb) {
  const l = listeners.get(cb);
  if (l) {
    ipcRenderer.removeListener(l.channel, l.fn);
    listeners.delete(cb);
  }
}

contextBridge.exposeInMainWorld('api', {
  on,
  off,

  window: {
    minimize: () => call('window:minimize'),
    maximize: () => call('window:maximize'),
    close: () => call('window:close'),
    isMaximized: () => call('window:isMaximized'),
  },

  horizon: {
    builds: () => call('horizon:builds'),
    create: (opts) => call('horizon:create', opts),
    search: (query, kind) => call('horizon:search', { query, kind }),
    install: (id, projectId) => call('horizon:install', { id, projectId }),
  },
  servers: {
    list: () => call('servers:list'),
    get: (id) => call('servers:get', { id }),
    gameVersions: (type) => call('servers:gameVersions', { type }),
    create: (opts) => call('servers:create', opts),
    reinstall: (id) => call('servers:reinstall', { id }),
    start: (id) => call('servers:start', { id }),
    stop: (id, force) => call('servers:stop', { id, force }),
    command: (id, cmd) => call('servers:command', { id, cmd }),
    log: (id) => call('servers:log', { id }),
    settings: (id) => call('servers:settings', { id }),
    update: (id, patch) => call('servers:update', { id, patch }),
    remove: (id) => call('servers:remove', { id }),
    openFolder: (id) => call('servers:openFolder', { id }),
    access: (id) => call('servers:access', { id }),
    content: (id) => call('servers:content', { id }),
    toggleContent: (id, file) => call('servers:toggleContent', { id, file }),
    removeContent: (id, file) => call('servers:removeContent', { id, file }),
    searchContent: (id, query, offset) => call('servers:searchContent', { id, query, offset }),
    installContent: (id, projectId) => call('servers:installContent', { id, projectId }),
    contentFolder: (id) => call('servers:contentFolder', { id }),
    addContentFiles: (id) => call('servers:addContentFiles', { id }),
    openPublic: (id) => call('servers:openPublic', { id }),
    closePublic: (id) => call('servers:closePublic', { id }),
    checkPublic: (id) => call('servers:checkPublic', { id }),
    totalMemory: () => call('servers:totalMemory'),
    onEvent: (cb) => on('server:event', cb),
  },
  update: {
    state: () => call('update:state'),
    check: () => call('update:check'),
    notes: (version) => call('update:notes', { version }),
    install: () => call('update:install'),
    onState: (cb) => on('update:state', cb),
  },
  app: {
    info: () => call('app:info'),
    openExternal: (url) => call('app:openExternal', { url }),
    openPath: (target) => call('app:openPath', { target }),
    showItem: (target) => call('app:showItem', { target }),
    copy: (text) => call('app:copy', { text }),
    diskUsage: () => call('app:diskUsage'),
    pendingPack: () => call('app:pendingPack'),
  },

  settings: {
    get: () => call('settings:get'),
    set: (patch) => call('settings:set', { patch }),
    reset: () => call('settings:reset'),
    pickFolder: (title) => call('settings:pickFolder', { title }),
    pickFile: (title, filters) => call('settings:pickFile', { title, filters }),
    pickImage: () => call('settings:pickImage'),
    exportTheme: () => call('settings:exportTheme'),
    importTheme: () => call('settings:importTheme'),
  },

  accounts: {
    list: () => call('accounts:list'),
    active: () => call('accounts:active'),
    addOffline: (name) => call('accounts:addOffline', { name }),
    setActive: (id) => call('accounts:setActive', { id }),
    remove: (id) => call('accounts:remove', { id }),
    msStart: () => call('accounts:msStart'),
    msCancel: (sessionId) => call('accounts:msCancel', { sessionId }),
    refresh: (id) => call('accounts:refresh', { id }),
  },

  mc: {
    versions: (snapshots) => call('mc:versions', { snapshots }),
    loaderVersions: (loader, mcVersion) => call('mc:loaderVersions', { loader, mcVersion }),
    loaderGameVersions: (loader) => call('mc:loaderGameVersions', { loader }),
  },

  java: {
    scan: () => call('java:scan'),
    install: (major) => call('java:install', { major }),
  },

  /* yalnizca duman testinde kullanilir: gercek fare olayi gonderir */
  smokeRightClick: (x, y) => call('smoke:rightClick', { x, y }),
  probeShot: (name) => call('probe:shot', { name }),

  discord: {
    status: () => call('discord:status'),
    route: (route) => call('discord:route', { route }),
  },

  content: {
    search: (opts) => call('content:search', { opts }),
    categories: (type) => call('content:categories', { type }),
    project: (source, id) => call('content:project', { source, id }),
    versions: (source, id, loader, gameVersion) => call('content:versions', { source, id, loader, gameVersion }),
    downloadToFolder: (spec) => call('content:downloadToFolder', { spec }),
  },

  profiles: {
    list: () => call('profiles:list'),
    get: (id) => call('profiles:get', { id }),
    create: (data) => call('profiles:create', { data }),
    update: (id, patch) => call('profiles:update', { id, patch }),
    remove: (id, deleteFiles) => call('profiles:delete', { id, deleteFiles }),
    duplicate: (id, name) => call('profiles:duplicate', { id, name }),
    openFolder: (id) => call('profiles:openFolder', { id }),
    content: (id) => call('profiles:content', { id }),
    dropFiles: (id, opts, files) =>
      call('profiles:dropFiles', {
        id,
        mode: opts.mode,
        rel: opts.rel || '',
        prefer: opts.prefer || '',
        // Electron 32+'da File.path kalktı; yolu webUtils veriyor
        paths: [...(files || [])].map((f) => {
          try {
            return (webUtils && webUtils.getPathForFile(f)) || f.path || '';
          } catch {
            return (f && f.path) || '';
          }
        }).filter(Boolean),
      }),
    identifyContent: (id) => call('profiles:identifyContent', { id }),
    toggleContent: (id, uid) => call('profiles:toggleContent', { id, uid }),
    removeContent: (id, uid) => call('profiles:removeContent', { id, uid }),
    checkUpdates: (id) => call('profiles:checkUpdates', { id }),
    updateContent: (id, uid, versionId) => call('profiles:updateContent', { id, uid, versionId }),
    install: (id, spec) => call('profiles:install', { id, spec }),
    compatibility: (id, source, projectId, type) => call('profiles:compatibility', { id, source, projectId, type }),
    installModpack: (spec) => call('profiles:installModpack', { spec }),
    modpackVersions: (id) => call('profiles:modpackVersions', { id }),
    changeVersion: (id, opts) => call('profiles:changeVersion', { id, ...opts }),
    setModpackLock: (id, locked) => call('profiles:setModpackLock', { id, locked }),
    changeModpackVersion: (id, versionId) => call('profiles:changeModpackVersion', { id, versionId }),
    exportPack: (id, options) => call('profiles:export', { id, options }),
    importPack: (filePath, taskKey) => call('profiles:import', { filePath, taskKey }),
    pickPackFile: () => call('profiles:pickPackFile'),
    // dosya gezgini
    listFiles: (id, rel) => call('profiles:listFiles', { id, rel }),
    addFiles: (id, rel) => call('profiles:addFiles', { id, rel }),
    deleteFile: (id, rel) => call('profiles:deleteFile', { id, rel }),
    revealFile: (id, rel) => call('profiles:revealFile', { id, rel }),
    openProfileFile: (id) => call('profiles:openProfileFile', { id }),
    // dünyalar
    listWorlds: (id) => call('profiles:listWorlds', { id }),
    deleteWorld: (id, folder) => call('profiles:deleteWorld', { id, folder }),
    deleteFiles: (id, rels) => call('profiles:deleteFiles', { id, rels }),
    createEntry: (id, rel, name, kind) => call('profiles:createEntry', { id, rel, name, kind }),
    syncFrom: (sourceId, targetId, keys) => call('profiles:syncFrom', { sourceId, targetId, keys }),
    // günlükler
    listLogs: (id) => call('profiles:listLogs', { id }),
    readLog: (id, file) => call('profiles:readLog', { id, file }),
    // harici launcher'lardan çekme
    scanExternalPacks: (source, dir) => call('profiles:scanExternalPacks', { source, dir }),
    importExternalPack: (dir, taskKey) => call('profiles:importExternalPack', { dir, taskKey }),
  },

  game: {
    launch: (id, opts) => call('game:launch', { id, opts }),
    stop: (id) => call('game:stop', { id }),
    running: () => call('game:running'),
  },

  skins: {
    list: () => call('skins:list'),
    add: (data) => call('skins:add', data || {}),
    addFromUsername: (username) => call('skins:addFromUsername', { username }),
    rename: (id, name) => call('skins:rename', { id, name }),
    variant: (id, variant) => call('skins:variant', { id, variant }),
    remove: (id) => call('skins:remove', { id }),
    apply: (id) => call('skins:apply', { id }),
    reset: () => call('skins:reset'),
    setCape: (capeId) => call('skins:setCape', { capeId }),
    fetchImage: (url) => call('skins:fetchImage', { url }),
  },

  shots: {
    list: () => call('shots:list'),
    remove: (id) => call('shots:delete', { id }),
    copy: (target) => call('shots:copy', { target }),
    saveAs: (target) => call('shots:saveAs', { target }),
  },
});
