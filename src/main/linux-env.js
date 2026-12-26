'use strict';
/**
 * AppImage, kendi kitaplık klasörlerini ortam değişkenlerine ekleyerek açılır.
 * Launcher'ın başlattığı Java, Minecraft ve sunucular bunları miras alınca
 * sistemin kitaplıkları yerine AppImage'ın içindekileri yüklemeye çalışıyor.
 * Launcher kapanınca o klasör de kaybolduğu için açık oyun çökebilir.
 * Bu yüzden AppImage'ın eklediği yollar açılışta temizleniyor.
 */
const PATH_VARS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR'];

function cleanAppImageEnv(env) {
  const dir = env.APPDIR;
  if (!dir) return env;
  for (const k of PATH_VARS) {
    if (env[k] === undefined) continue;
    const rest = env[k].split(':').filter((p) => p && p !== dir && !p.startsWith(dir + '/'));
    if (rest.length) env[k] = rest.join(':');
    else delete env[k];
  }
  // APPIMAGE kalıyor: güncelleyici dosyanın yerini ondan biliyor
  delete env.APPDIR;
  return env;
}

if (process.platform === 'linux') cleanAppImageEnv(process.env);

module.exports = { cleanAppImageEnv };
