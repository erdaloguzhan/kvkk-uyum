# Kullanım Kılavuzu PDF'i

`apps/api/assets/kullanim-kilavuzu.pdf`, Claude Docs'taki "KVKK Uyum Sistemi Kullanım Kılavuzu" dokümanından üretilir ve
herkese açık değildir (Erdal, 2026-11-30): yalnızca oturum açmış panel kullanıcıları API'nin `GET /api/v1/help/user-guide`
ucundan alır. Panel menüsünün altındaki "Kullanım kılavuzu (PDF)" düğmesi bunu yeni sekmede açar; giriş ekranında bağlantı yoktur.

Kılavuz güncellendiğinde:

1. Dokümanı Markdown olarak dışa aktarın, başlık ve tarih/yazar satırını silin, `body.md` olarak kaydedin.
2. `pandoc body.md -f gfm -t html5 -o body.html`
3. `base64 -w0 apps/web/public/logo.png > logo.b64`
4. `build.py` içindeki sürüm tarihini güncelleyin ve `python3 build.py` (aynı klasörde `kilavuz.html` üretir).
5. `node pdf.js "$PWD/kilavuz.html" "$PWD/kullanim-kilavuzu.pdf"` (Playwright + Chromium gerekir; alt bilgideki tarihi de güncelleyin).
6. Çıkan dosyayı `apps/api/assets/kullanim-kilavuzu.pdf` üzerine kopyalayıp yayınlayın. `apps/web/public` altına koymayın: oradaki dosyalar herkese açıktır.
