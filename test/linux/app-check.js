// Paketlenmiş Linux uygulamasının içinde çalışır (PARROTMODL_PROBE).
const w = (m) => new Promise((r) => setTimeout(r, m));
const api = window.api;
const out = {};
const step = async (name, fn) => {
  const t = Date.now();
  try { out[name] = await fn(); } catch (e) { out[name] = 'HATA ' + String(e.message).slice(0, 400); }
  out[name + '_sn'] = Math.round((Date.now() - t) / 1000);
};
const info = await api.app.info();
out.uygulama = `${info.platform} ${info.arch} v${info.version} electron ${info.electron}`;
await step('guncelleme', async () => { const s = await api.update.check(); return `${s.status} ${s.latest || ''} ${s.error || ''}`; });
await step('arayuz', async () => {
  const bad = [];
  for (const r of ['home', 'discover', 'skins', 'skinEditor', 'screenshots', 'servers']) {
    await window.UI.go(r); await w(r === 'discover' ? 5000 : 1500);
    if (!document.querySelector('#view').children.length) bad.push(r);
    await api.probeShot('sayfa-' + r);
  }
  return bad.length ? 'BOS: ' + bad.join(',') : 'ok';
});
await step('javaIndirme', async () => { const j = await api.java.install(21); return j.major + ' ' + j.path; });
await api.accounts.addOffline('LinuxTest');

const play = async (name, d) => {
  const p = await api.profiles.create({ name, ...d });
  const lines = [];
  let exit = null;
  const off = api.on('game:event', (e) => {
    if (e.profileId !== p.id) return;
    if (e.type === 'log') lines.push(...(e.lines || []));
    if (e.type === 'exit') exit = e.code;
  });
  await api.game.launch(p.id);
  const ready = () => lines.some((l) => /Sound engine started|Created: \d+x\d+.*atlas|OpenAL initialized/i.test(l));
  for (let i = 0; i < 240 && !ready() && exit === null; i++) await w(1000);
  const ok = ready();
  await w(8000);
  const alive = (await api.game.running()).includes(p.id);
  if (ok) await api.probeShot('oyun-' + name.replace(/\W/g, ''));
  await api.game.stop(p.id);
  for (let i = 0; i < 20 && (await api.game.running()).includes(p.id); i++) await w(500);
  const stopped = !(await api.game.running()).includes(p.id);
  if (off) off();
  return { ok, acikKaldi: alive, durduruldu: stopped, cikis: exit, son: ok ? '' : lines.slice(-12).join('\n').slice(-1500) };
};
await step('fabric', async () => {
  const lv = (await api.mc.loaderVersions('fabric', '1.21.4')).find((l) => l.stable) || (await api.mc.loaderVersions('fabric', '1.21.4'))[0];
  return play('Fabric Test', { mcVersion: '1.21.4', loader: 'fabric', loaderVersion: lv.version });
});
await step('forge', async () => play('Forge Test', { mcVersion: '1.20.1', loader: 'forge', loaderVersion: '1.20.1-47.4.10' }));
await step('sunucu', async () => {
  const s = await api.servers.create({ name: 'Sunucu Test', type: 'paper', mcVersion: '1.21.4', ram: 1536, port: 25599, eula: true, onlineMode: false });
  const st = async () => (await api.servers.get(s.id)).status;
  for (let i = 0; i < 180 && (await st()) === 'installing'; i++) await w(1000);
  await api.servers.start(s.id);
  for (let i = 0; i < 180 && (await st()) !== 'running'; i++) await w(1000);
  const up = await st();
  await window.UI.go('server', s.id); await w(1500); await api.probeShot('sunucu');
  await api.servers.stop(s.id);
  for (let i = 0; i < 60 && (await st()) !== 'stopped'; i++) await w(1000);
  return `${up} -> ${await st()}`;
});
await step('horizonListe', async () => { const b = await api.horizon.builds(); return b.length + ' ' + (b[0] && b[0].url); });
return out;
