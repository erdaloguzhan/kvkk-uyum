# Kullanım Kılavuzu PDF'i

`apps/web/public/kullanim-kilavuzu.pdf`, Claude Docs'taki "KVKK Uyum Sistemi Kullanım Kılavuzu" dokümanından üretilir ve
canlı sitede `/kullanim-kilavuzu.pdf` adresinde yayınlanır. Bağlantısı yalnızca giriş yaptıktan sonra, panel menüsünün
altında "Kullanım kılavuzu (PDF)" olarak görünür (giriş ekranında yok, Erdal 2026-11-30).

Kılavuz güncellendiğinde:

1. Dokümanı Markdown olarak dışa aktarın, başlık ve tarih/yazar satırını silin, `body.md` olarak kaydedin.
2. `pandoc body.md -f gfm -t html5 -o body.html`
3. `base64 -w0 apps/web/public/logo.png > logo.b64`
4. `build.py` içindeki sürüm tarihini güncelleyin ve `python3 build.py` (aynı klasörde `kilavuz.html` üretir).
5. `node pdf.js "$PWD/kilavuz.html" "$PWD/kullanim-kilavuzu.pdf"` (Playwright + Chromium gerekir; alt bilgideki tarihi de güncelleyin).
6. Çıkan dosyayı `apps/web/public/kullanim-kilavuzu.pdf` üzerine kopyalayıp yayınlayın.
