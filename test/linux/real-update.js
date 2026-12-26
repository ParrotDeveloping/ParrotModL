// Yayındaki sürümden gerçek güncelleme denemesi (PARROTMODL_FAKE_VERSION ile).
const s = await window.api.update.check();
if (s.status !== 'available') return { durum: s };
let hata = '';
try { await window.api.update.install(); } catch (e) { hata = e.message; }
const son = await window.api.update.state();
return { gordu: s.latest, dosya: s.asset.name, son: son.status, hata };
