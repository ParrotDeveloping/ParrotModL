# Skin Editor — NeedCoolerShoes

Bu klasördeki skin editörü **NeedCoolerShoes** projesine aittir ve
**GNU General Public License v3.0** ile lisanslıdır. Lisansın tam metni
`LICENSE.md` dosyasındadır.

- Kaynak kodu: https://github.com/NeedCoolerShoes/editor
- Kullanılan sürüm (commit): `8155431087437ccf443d12c69dbba35791c485f9`
- Web sitesi: https://needcoolershoes.com

## ParrotModL'ün yaptığı değişiklikler

Editörün kaynak kodu **değiştirilmedi**. Yukarıdaki commit, depodaki
`vite build --base ./` komutuyla derlendi. Derlenmiş çıktıya yalnızca şunlar
eklendi:

1. `pml-bridge.js` — editörü launcher'a bağlayan küçük köprü (postMessage ile
   skin yükleme ve PNG olarak dışa aktarma) ve tema katmanı: çalışma anında
   editörün stil kurallarındaki renkleri launcher temasının renklerine bağlar.
   Editörün kaynak dosyaları değiştirilmez. Bu dosya ParrotModL'e aittir.
2. `index.html` içine bir Content-Security-Policy etiketi, köprü betiğinin
   `<script>` etiketi ve sayfa başlığı değişikliği.

Editör launcher içinde ayrı bir çerçevede (iframe) çalışır ve ParrotModL ile
yalnızca yukarıdaki mesajlar üzerinden haberleşir.

---

The skin editor in this folder belongs to the **NeedCoolerShoes** project and is
licensed under the **GNU General Public License v3.0** (see `LICENSE.md`).
Source: https://github.com/NeedCoolerShoes/editor (commit
`8155431087437ccf443d12c69dbba35791c485f9`). The editor source was not modified;
ParrotModL only added `pml-bridge.js` (messaging plus a runtime theme layer that maps the editor's style colours to the launcher theme), a CSP tag, the bridge `<script>` tag and a
title change to the built `index.html`.
