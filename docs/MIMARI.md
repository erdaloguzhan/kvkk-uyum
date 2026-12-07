# KVK Uyum Yönetim Sistemi — Mimari

Sürüm 0.4 · 2026-11-29 · İlk sürüm 0.1 (2026-10-05) *KVKK - İş Gereksinimleri Version 0.2* belgesine dayanıyordu; bu sürüm sistemin
bugünkü hâlini (main, PR #70 dahil) anlatır. 0.3'ten (2026-11-19) bu yana değişenler en sondaki [Sürüm geçmişi](#9-sürüm-geçmişi) bölümündedir.

Durum: 2026-11-14'ten beri ilk müşteriyle (Mes İş Sağlığı Güvenliği) pilot kullanım sürüyor.

Canlı ortam: **https://kvkuyum.com.tr** (Türkiye'de bir VPS, Ubuntu 24.04, Docker Compose). Kurulum: [CANLI-KURULUM.md](CANLI-KURULUM.md).
Kullanım Kılavuzu PDF'i herkese açık değildir: `apps/api/assets/kullanim-kilavuzu.pdf`, yalnızca oturum açmış panel kullanıcılarına `GET /api/v1/help/user-guide` ile verilir; panel menüsündeki düğme yeni sekmede açar (yenileme: `tools/kilavuz-pdf/`).

## 1. Teknoloji

| Katman | Kullanılan | Not |
|---|---|---|
| Dil | **TypeScript** (her katmanda) | Yetki anahtarları, kataloglar ve form metinleri `packages/shared` içinde; web ve API aynı listeyi kullanır. |
| API | **NestJS 11** (Node 22) | Guard'larla yetki, kuruluş ve lisans kontrolü; global interceptor ile işlem kaydı. |
| Veritabanı | **PostgreSQL 16**, **Drizzle ORM** | 43 tablo; şema değişiklikleri numaralı migration dosyalarıyla (`apps/api/drizzle`, şu an 0000–0031), API her açılışta eksikleri uygular. |
| Web | **Next.js 16** (React, App Router) | Tüm ekranlar; mobil tarayıcıya uyumlu. Next.js sunucusu tarayıcı ile API arasında aracıdır (BFF). |
| Dosyalar | PostgreSQL `bytea` sütunları | Doküman sürümleri, şablonlar, eğitim görselleri, imzalar, logolar, destek ve başvuru ekleri. S3'e taşıma gerekirse sonra. |
| Zamanlanmış işler | API içinde zamanlayıcı (`ALARM_INTERVAL_MINUTES`, varsayılan 60) | Görev, sözleşme, ihlal, başvuru ve imha alarmları; tekil anahtar sayesinde birden çok kopya aynı bildirimi iki kez yazmaz. |
| E-posta | SMTP (canlıda gönderen "KVK Uyum Yönetim Sistemi" `info@kvkuyum.com.tr`, yerelde Mailpit) | Tüm e-postalar düz metin + HTML; "Sayın Ad Soyad," hitabıyla başlar. Alan adında SPF, DKIM ve DMARC kayıtları var. |
| SMS | **Verimor** (başlık `SMS_HEADER`, canlıda `Bi ARTI`) | Panel giriş kodu, şifre sıfırlama kodu, Eğitim Portalı giriş kodu, eğitim/doküman bildirimleri. |
| CAPTCHA | Sunucunun kendi iş kanıtı (proof-of-work, ALTCHA biçimi) | Dış servise veri gitmez (Cloudflare Turnstile IP'yi yurt dışına gönderdiği için kullanılmaz, karar 2026-11-01). |
| Altyapı | Docker Compose: caddy (HTTPS), web, api, postgres, backup, offsite | Tek sunucu; ayrıntı [CANLI-KURULUM.md](CANLI-KURULUM.md), yedek [FELAKET-KURTARMA.md](FELAKET-KURTARMA.md). |
| Mobil | Yok | Erdal'ın kararı (2026-10-26): şimdilik mobil uygulama yapılmıyor; web mobil tarayıcıda çalışır. |

Depo yapısı (pnpm monorepo):

```
kvkk-uyum/
  apps/api        NestJS API
  apps/web        Next.js web arayüzü (müşteri paneli, yönetim paneli, Eğitim Portalı, başvuru formu)
  packages/shared Yetki anahtarları, sabit roller, kataloglar, form metinleri
  content/        Erdal'ın sağladığı KVKK doküman şablonları (Word)
  deploy/         Caddy, yedek ve sunucu dışı yedek betikleri, örnek .env dosyaları
  docs/           Bu ve diğer teknik belgeler
```

## 2. Arayüzler

| Arayüz | Adres | Kim kullanır |
|---|---|---|
| Müşteri paneli | `/` (giriş `/giris`) | Kuruluşun KVKK Sorumlusu ve Yöneticisi |
| Yönetim paneli | `/admin` | Bi Artı'nın platform yöneticileri ve eğitimcileri |
| Eğitim Portalı | `/egitim` | Kuruluş çalışanları (şifresiz: cep telefonu + SMS kodu) |
| İlgili kişi başvuru formu | `/basvuru/<kod>` | Herkes (kuruluşun web sitesine bağlantı veya `iframe` olarak konur) |
| Rol seçimi | `/rol-sec` | Birden çok rolü olan hesap girişten sonra rolünü seçer |
| Hukuki metinler | `/hukuki/kullanici-aydinlatma-metni`, `/hukuki/cerez-aydinlatma-metni`, `/hukuki/kullanim-kosullari`, `/hukuki/basvuru-formu` | Herkes; panel giriş, şifre belirleme ve şifremi unuttum ekranlarının altından yeni sekmede açılır |
| Eğitim Portalı Aydınlatma Metni | `/egitim/aydinlatma-metni` | Çalışanlar; yalnızca Eğitim Portalı giriş ekranından bağlantı verilir |

## 3. Modüller ve durumları

| Modül | API klasörü | Ekran | Durum |
|---|---|---|---|
| Kimlik doğrulama: şifre + SMS kodu (telefon yoksa veya SMS gitmezse e-posta kodu), CAPTCHA, kilit, davet, şifre sıfırlama (e-posta bağlantısı + SMS kodu), oturum iptali | `auth` | `/giris`, `/sifre-belirle`, `/sifremi-unuttum`, `/profil` | Canlıda |
| Kuruluşlar (Veri Sorumlusu Adı, VKN/TCKN, vergi dairesi, adres numarası, VERBİS bildirim tarihi), üyelikler, sabit roller, logo | `organizations`, `members`, `roles` | `/kurulus` | Canlıda |
| Yönetim paneli: kuruluş açma, kullanıcılar, lisans, veri dışa aktarma ve silme | `admin` | `/admin`, `/admin/kuruluslar/[id]` | Canlıda |
| Şablon sürümleri (KVK dokümanları ve envanter seçenek listeleri) | `templates`, `inventory` | `/admin/sablonlar`, `/admin/envanter-sablonu` | Canlıda |
| Doküman yönetimi: şablondan oluşturma, kendi dokümanını ekleme, onaylı yayın ve onaylı çıkarma | `documents` | `/dokumanlar` | Canlıda |
| Kişisel veri envanteri (TBL-010) ve envanter onayı | `inventory` | `/envanter` | Canlıda |
| KVK sözleşmeleri | `contracts` | `/sozlesmeler` | Canlıda |
| Kişisel veri imha yönetimi | `destruction` | `/imha`, `/imha/sorumlular`, `/imha/kayitlar` | Canlıda |
| Veri ihlali olay yönetimi (FRM-020) | `incidents` | `/ihlaller` | Canlıda |
| İlgili kişi başvuruları (FRM-010) | `requests` | `/basvurular`, `/basvuru/<kod>` | Canlıda |
| İş akışı, görevler, alarmlar, bildirimler | `workflow` | `/gorevler`, `/bildirimler` | Canlıda |
| İşlem kayıtları | `audit` | `/kayitlar` | Canlıda |
| Uzaktan eğitim, sertifika, Eğitim Portalı, doküman okuma onayı | `training` | `/admin/egitim`, `/egitim` | Canlıda ([EGITIM.md](EGITIM.md)) |
| Destek talepleri | `support` | `/destek`, `/admin/destek` | Canlıda ([DESTEK.md](DESTEK.md)) |
| Hata uyarıları (500, alarm hatası, disk) | `monitoring` | E-posta | Canlıda ([IZLEME.md](IZLEME.md)) |
| Dashboard ve raporlar (kişiselleştirilebilir) | — | — | Yapılmadı (ihlal ve başvuruda modül raporları var) |
| İYS / VERBİS entegrasyonu | — | — | Yapılmadı |
| Online ödeme | — | — | Yapılmadı: satın alma biartidanismanlik.com'dan, lisans yönetim panelinden elle verilir |
| Mobil uygulama | — | — | Şimdilik yapılmıyor |

### Modüllerin ana kuralları

- **Dokümanlar:** Şablon kuruluş bilgileriyle (`{{kurum.unvan}}` vb.) doldurulur, sürüm 1 taslak olarak kaydedilir; Word'de düzenlenip yeni
  sürüm olarak yüklenebilir. Sorumlu sürümü Yöneticinin onayına gönderir, onaylanan sürüm yayına girer. Yayın tarihi ve revizyon no
  sistem tarafından doldurulmaz. "Çalışanlar görebilsin" işaretli yayındaki dokümanlar Eğitim Portalında görünür.
  - "Hepsini oluştur" kartı yalnızca kuruluşun hiç dokümanı yokken (ilk kurulum) çıkar ve opsiyonel olanlar (AYM-030/040/060/070,
    FRM-060) dahil 24 şablonun hepsini oluşturur. Ayrı bir "Eksik dokümanlar" listesi yoktur (Erdal, 2026-11-17).
  - **Yeni şablonlar kartı (2026-11-28):** Kuruluşun dokümanı varken, hiç oluşturmadığı ana şablonlar Dokümanlar sayfasında
    "Yeni şablonlar" kartında listelenir (yalnızca doküman yazma yetkisi olan kullanıcı görür); "Oluştur" taslak doküman ekler. Kuruluşun
    çıkardığı dokümanların şablonları önerilmez (`GET document-templates` yanıtında `removed`).
  - **Ana şablon güncellenince:** Kuruluşun dokümanı kendiliğinden değişmez; listede "Yeni şablon vN" etiketi, doküman sayfasında
    "Bu dokümanın ana şablonu güncellendi" uyarısı çıkar. "Yeni şablonla güncelle" şablonun yayındaki son sürümünü kuruluş bilgileriyle
    doldurup yeni taslak sürüm ekler (Word'deki elle değişiklikler taşınmaz); taslak normal onay akışından geçer.
  - **Yeni doküman ekle (2026-11-17):** Sorumlu kendi Word dosyasını ad, tür ve isteğe bağlı kodla ekler (kod boşsa KD-001, KD-002…).
    Sürüm 1 taslak olarak kaydedilir ve seçilen Yöneticinin onayına gider; onaylanınca yayına girer.
  - **Çıkar (2026-11-17):** "<kod ad> dokümanını çıkarmak istediğinizden emin misiniz?" sorusuna Evet denirse çıkarma talebi Yöneticiye
    gider (`approval_requests.kind = 'remove'`); Yönetici "Onayla ve çıkar" der. Onay yetkisi de olan kullanıcı doğrudan çıkarır.
    Çıkarma yumuşak silmedir (`documents.removed_at`): doküman listeden ve Eğitim Portalından kalkar, sürümleri ve okuma kayıtları
    saklanır, bekleyen talepler ve açık görevler iptal edilir, işlem kaydı yazılır. Çıkarılan dokümanın kodu yeniden kullanılabilir.
  - FRM-020 şablonu 2026-11-08'de yeni Kurul formuna güncellendi; canlıda açılışta v2 olarak kendiliğinden yayınlandı.
  - **Şablon seti güncellemesi (2026-11-28, PR #69):** KVKK mevzuat incelemesi (2024 değişiklikleri dahil) sonrası 15 şablon (AYM-010/020/030/
    040/041/050, FRM-010/020, POL-010/020, PRS-010/020/030, SZL-010/020) yeni sürüme geçti; 9 yeni şablon eklendi: POL-030, PRS-040,
    FRM-030/040/050, TBL-020 ve opsiyonel FRM-060, AYM-060, AYM-070. FRM-010 başvuru formu metinlerindeki yazım hataları uygulamada da düzeltildi.
- **Envanter:** TBL-010'un 16 sütunu; seçenek listeleri yönetim panelindeki şablondan gelir (değişiklik yalnızca sonradan açılan satırlara
  yansır). Değişiklikler hemen yazılır; Sorumlu son onaydan bu yana eklenen, değişen, silinen satırları Yöneticiye gönderir
  (`inventory_approvals`).
  - **Giriş formu (2026-11-14, Erdal'ın "veri envanteri seçenekleri" Word dosyası):** 11 sekme: 1. Süreç (departman + faaliyet),
    2. Veri kategorisi, 3. İşleme amacı, 4. Kişi grupları, 5. Alıcı grupları, 6. Hukuki sebep, 7. Saklama süresi, 8. Yurt dışı aktarım,
    9. İlgili mevzuat, 10. İdari tedbirler, 11. Teknik tedbirler. Seçim listeleri sayfa içinde kaydırmasız, tam boy görünür.
  - Veri kategorisi çoklu seçilir; **seçilen her kategori ayrı satır** olarak kaydedilir, kategorinin örnekleri kişisel veri alanında
    yer tutucu olarak görünür. Listelerin sonunda "Diğer" ile serbest yazım vardır.
  - Alıcı gruplarında "… veri aktarılmamaktadır" tek başına seçilir; yurt dışı aktarımda "aktarılmamaktadır / aktarılmaktadır"
    seçeneği vardır (ikincisi seçilen kategori adlarıyla yazılır). Saklama süresi rakam + yıl/ay/gün + açıklama; ilgili mevzuat hazır
    5 kanundan çoklu seçim. Hukuki sebeplerdeki a)–f) harfleri kaldırıldı.
  - "Fiziksel/Dijital" ve "Bulunduğu yer" girişten ve zorunlu alanlardan çıkarıldı; sütunlar ve eski değerler Excel çıktısında kalır.
  - **Tekillik (2026-11-17, pilot bulgusu):** Departman 1→N Faaliyet, (Departman, Faaliyet) 1→N Veri kategorisi, kategori 1→N kişisel
    veri; diğer alanlar bu üçlünün tek satırında. Kuruluş + departman + faaliyet + kategori tekil indekslidir (büyük/küçük harf ve
    Türkçe I/ı, İ/i farkı yok sayılır); aynısı girilirse API 409 döner, süreçte zaten olan kategori formda seçilemez ("satırı aç"
    bağlantısı). Departman/faaliyet yalnızca harf büyüklüğüyle farklıysa mevcut yazılış kullanılır; satırdaki tekrar eden kişisel
    veriler bir kez saklanır. 0031 geçişi eski mükerrer satırları en eski satırda birleştirdi. "Kopyala" yeni satır formunu doldurur.
    Excel içe aktarmada tekrar eden üçlüler satır numarasıyla hata verir.
  - Yeni ve düzenleme sayfalarında yanda "Girilmiş satırlar" özeti (Departman → Faaliyet → Kategori) görünür.
- **İmha:** Periyot kuruluş ayarıdır (`organizations.destruction_period_months`, POL-020'ye göre varsayılan 6 ay). İmha sorumlusu tablosu
  dönem geçmişini tutar (yeni sorumlu atanınca eskisi kapanır, silinmez). İmha planı kalemleri envanter satırlarından üretilir
  (saklama süresi ve ortam kopyalanır; işlem türü silme / yok etme / anonimleştirme). Plan Yöneticinin onayına gider; kalem
  "yapıldı" işaretlenince imha işlem kaydı otomatik oluşur, plansız kayıt elle de eklenebilir. Hatırlatma 7 ve 1 gün kala.
- **Veri ihlali:** Olay kaydı Kurul'un FRM-020 formunun güncel hâlindeki (2026-11-03) A–D bölümleri, 31 soru ve EK-1 ile tutulur.
  Akış: taslak → onayda → onaylandı → Kurul'a bildirildi veya kapatıldı (gerekçeli); ret taslağa döner. Düzenleme ve silme yalnızca
  taslakta. 72 saatlik süre olayın öğrenildiği andan sayılır; oluşturulunca, 24 saatten az kalınca ve süre geçince her gün (30 gün)
  alarm gider. Form Word (FRM-020 düzeninde) olarak indirilir; takip bildirimi formu kopyalayarak açılır.
- **İlgili kişi başvuruları:** Ayrıntı [BASVURU.md](BASVURU.md). Kurum içi hedef 20 gün (görev son tarihi), yasal süre 30 gün (md. 13).
- **Eğitim:** Çalışan kuruluş içinde cep telefonuyla tekildir (telefon başka kuruluşta yalnızca aynı ad soyadla kullanılabilir);
  Excel içe aktarma önce telefonla, yoksa e-postayla eşleştirir. Çalışan ve eğitimcide T.C. kimlik no tutulmaz, sertifikada da yoktur
  (2026-11-14). Hazır "KVKK Farkındalık Eğitimi" içeriği (17 alt konu, 10'ar soruluk ön ve son test) bir betikle yüklenir
  ([EGITIM.md](EGITIM.md)).
- **İş akışı:** Görevler (tür, atanan, son tarih, hatırlatma günleri, tekrar 1/3/6/12 ay), bildirimler (uygulama içi + e-posta),
  onay talepleri (`approval_requests.kind`: yayın veya çıkarma). Yönetim paneli de eğitimcilere görev atar (`organization_id` boş görev ve bildirimler).
- **Lisans:** Deneme lisansı yoktur (Erdal, 2026-12-07); kuruluş açılınca 1 yıllık aktif lisans başlar, bitiş tarihi yönetim panelinden değiştirilebilir. Süresi dolan
  kuruluş **salt okunur** olur (Erdal, 2026-10-29): giriş, görüntüleme ve indirme serbest; ekleme ve değiştirme kapalı (bildirimi okundu
  yapmak ve destek talebi açmak serbest). Eğitim Portalı ve başvuru formu etkilenmez.
- **Kuruluş verisinin silinmesi:** Abonelik bitişinden 15 gün sonra listede "Silinmeli" etiketi çıkar. Yönetim paneli önce kuruluşun
  bütün verisini tek ZIP olarak dışa aktarabilir, sonra lisansı bitmiş kuruluşu adını birebir yazarak siler (kuruluş, işlem kayıtları,
  portal kodları ve başka üyeliği olmayan kullanıcılar). Silme elle yapılır; yedekler en fazla 14 gün tutulur.

## 4. Roller ve menüler

Müşteri kuruluşlarda yalnızca üç sabit rol vardır (Erdal, 2026-10-19); özel rol yoktur ve müşteri kullanıcı ekleyemez. Hesaplar yönetim
panelinden açılır, kişiye şifre oluşturma bağlantısı gider. Kuruluşta her zaman en az bir aktif Sorumlu ve bir aktif Yönetici yetkisi kalır.

| Rol | Yapabildikleri |
|---|---|
| **KVKK Sorumlusu** (`kvkk_officer`) | Tüm işi yapar; doküman, envanter, imha planı ve ihlal formunu Yöneticinin onayına gönderir. Onaylayamaz, yayınlayamaz. |
| **Yönetici** (`approver`) | Okur, onaylar veya gerekçeyle reddeder, rapor alır, görev atar; ihlali "Kurul'a bildirildi / bildirim gerekmedi" olarak işaretler. Kayıt değiştiremez. |
| **KVKK Sorumlusu + Yönetici** (`officer_approver`) | Aynı kişi (aynı e-posta) ikisini birden üstlenir; küçük kuruluşlar için. |
| **Platform yöneticisi** | Bi Artı'nın KVK Uyum yöneticisi (`PLATFORM_ADMIN_EMAILS`); yalnızca `/admin` adresinden girer, rol seçiminde görünmez. |
| **Eğitmen** | Bi Artı'nın eğitim personeli: eğitimler, eğitim grupları, kendisine atanan görevler ve bildirimler. |
| **Çalışan** | Ayrı hesap yok; Eğitim Portalında yayınlanmış dokümanları okur, eğitimlerini alır. |

- **Birden çok rol (2026-10-25):** Bir hesap birden çok kuruluş rolüne ve Eğitmen rolüne sahip olabilir. Girişten sonra `/rol-sec`
  ekranında rol seçilir; seçim yalnızca arayüzü belirler (tarayıcıda `kvkk_rol`), yetkiyi her istekte sunucu denetler.
- **Menüler (2026-10-28, Erdal'ın çizimi):** Başlık "KVK Uyum Yönetim Sistemi" + "<Rol> Paneli". Kuruluş panellerinde kuruluşun logosu
  (yüklenmişse) yoksa adı; yönetim paneli, Eğitmen ve Eğitim Portalında Bi Artı logosu.
  - Sorumlu: Özet, Kuruluş Bilgileri, KVK Dokümanları, Kişisel Veri Envanteri | KVK Sözleşmeleri, Kişisel Veri İmha Yönetimi |
    Veri İhlalleri, İlgili Kişi Başvuruları | Görevler, Bildirimler, İşlem Kayıtları. Destek ve rol değiştirme Profilim sayfasındadır.
  - Yönetici: aynı, Sözleşmeler olmadan; imha ihlal/başvuru grubunun altında.
  - Yönetim paneli: Kuruluşlar, KVK Dokümanları (şablon), Kişisel Veri Envanteri (şablon) | Eğitimler, Eğitim Grupları, Eğitimciler |
    Destek Talepleri.
  - Eğitmen: Eğitimler, Eğitim Grupları | Görevler | Bildirimler.
  - Eğitim Portalı: Özet, KVK Dokümanları, Eğitimlerim, Profil.

## 5. Veri modeli

43 tablo. Kuruluş (`organizations`) merkezdir: iş tabloları `organization_id` ile bağlanır ve kuruluş silinince birlikte silinir.
Şemanın kaynağı `apps/api/src/db/schema.ts` ve modül klasörlerindeki `*.schema.ts` dosyalarıdır.

| Grup | Tablolar |
|---|---|
| Hesap ve oturum | `users` (telefon, `sessions_revoked_at`), `login_challenges`, `refresh_tokens`, `password_reset_tokens`, `password_reset_codes`, `portal_login_codes` |
| Kuruluş ve yetki | `organizations` (profil, vergi dairesi, adres numarası, VERBİS bildirim tarihi, logo, lisans, başvuru formu anahtarı, imha periyodu), `memberships`, `roles` |
| Dokümanlar | `document_templates`, `template_versions`, `documents` (`removed_at`, `removed_by`), `document_versions`, `document_reads` |
| Envanter | `inventory_entries` (departman + faaliyet + kategori tekil), `inventory_approvals`, `inventory_template_options` |
| Süreçler | `contracts`, `incidents`, `data_subject_requests`, `data_subject_request_events`, `data_subject_request_files`, `destruction_officers`, `destruction_plans`, `destruction_items`, `destruction_records` |
| İş akışı | `tasks`, `approval_requests`, `notifications` |
| Eğitim | `employees` (kuruluşta telefon tekil), `trainers` (unvan, imza), `trainings`, `training_topics`, `training_media`, `training_questions`, `training_groups` (eğitimci), `training_participants`, `training_exam_attempts`, `training_exam_answers` |
| Destek | `support_tickets`, `support_messages`, `support_attachments` |
| Kayıt | `audit_logs` |

## 6. Güvenlik

- **Şifre:** tuzlanmış `scrypt`; en az 10 karakter, harf + rakam. Bilinmeyen e-postada da sahte hesaplama yapılır (süre farkı sızdırmaz).
- **Panel girişi iki adımlı:** şifre doğruysa 6 haneli kod hesabın cep telefonuna SMS ile gider (10 dk, 5 deneme); telefon yoksa veya
  SMS gönderilemezse e-postaya gider. Cihaz hatırlama yoktur (Erdal, 2026-10-26).
- **Şifremi unuttum:** e-postaya 1 saatlik bağlantı; telefon kayıtlıysa ayrıca SMS ile 10 dakikalık kod (10 dakikada 3, günde 10 SMS sınırı).
- **Eğitim Portalı şifresizdir:** cep telefonu + 5 dakika geçerli SMS kodu (10 dakikada 3, günde 10 kod); portal oturumu 4 saat.
- **CAPTCHA:** giriş, şifre sıfırlama, portal ve başvuru formunda sunucunun kendi iş kanıtı (tek kullanımlık, 5 dakika).
- **Kilit ve hız sınırı:** 5 hatalı denemede 15 dakika hesap kilidi; giriş ve kod uç noktalarında hız sınırı.
- **Belirteçler:** erişim belirteci (JWT) 15 dakika, dönen yenileme belirteci 30 gün (veritabanında özet). Şifre değişince veya
  sıfırlanınca `sessions_revoked_at` ile o andan önceki tüm oturumlar düşer. Belirteçler httpOnly, SameSite=Strict, Secure çerezlerde.
- **Kuruluş ayrımı ve yetki:** her istek `X-Organization-Id` taşır; sunucu aktif üyeliği ve `modül.eylem` yetki anahtarını her istekte denetler.
- **T.C. kimlik no:** yalnızca ilgili kişi başvurularında tutulur (Başvuru Tebliği md.5), `DATA_ENCRYPTION_KEY` ile alan düzeyinde şifreli. Çalışan ve eğitimcide tutulmaz.
- **İşlem kayıtları:** giriş olayları, veri değiştiren her istek ve dosya indirmeleri kim, ne zaman, IP ve tarayıcıyla `audit_logs`'a yazılır;
  istek gövdesi yazılmaz.
- **Dosyalar:** tür ilk baytlardan kontrol edilir; `.xlsx`/`.docx` yüklemelerinde ZIP bombası denetimi (100 MB).
- **HTTP:** her yerde TLS + HSTS (Caddy), CSP ve güvenlik başlıkları; yalnızca `/basvuru/*` başka sitelerde çerçevede açılabilir.
- **Barındırma:** sunucu Türkiye'de; dışarıya yalnızca 80/443 ve SSH portu açık. SSH yalnızca anahtarla girilir, şifreyle giriş kapalı
  (2026-11-08). Erişilebilirlik UptimeRobot ile izlenir.
- **Yedek:** her gece veritabanı yedeği alınır; sunucu dışı yedek (2026-11-09'dan beri çalışıyor) GPG ile şifrelenip her sabah 09:00'da
  yöneticinin bilgisayarına çekilir. Tüm yedekler en fazla 14 gün tutulur. Anahtar ve `.env` dosyalarının şifreli kopyası sunucu dışında saklanır.

## 7. Doküman içerikleri

Erdal'ın sağladığı Word dosyaları `content/` klasöründedir (24 doküman şablonu + TBL-010 envanter örneği); ilk açılışta v1 şablon olarak
veritabanına alınır, sonraki sürümler yönetim panelinden yüklenir. Kodla gelen içerik değişikliği için `TEMPLATE_CONTENT_UPDATES`
(templates.service.ts) kullanılır: şablonun son sürümü hâlâ eski dosyaysa (SHA-256 ile karşılaştırılır) yeni dosya açılışta bir sonraki
sürüm olarak hemen yayına alınır. Yer tutucular: `{{kurum.unvan}}`, `{{kurum.adresi}}`, `{{kurum.vergi_no}}`, `{{kurum.web_sitesi_adresi}}`,
`{{kurum.eposta}}`, `{{kurum.telefon}}`, `{{kurum.kep}}`, `{{kurum.yetkili}}`, `{{kurum.vergi_dairesi}}`, `{{kurum.adres_no}}`
(UAVT adres kodu, 10 hane), `{{kurum.verbis_tarihi}}` (GG.AA.YYYY). E-posta ve telefon 2026-11-28'den beri şablonlarda kullanılır ve
zorunludur (boşsa doküman oluşturulmaz, eksik alan bildirilir). KEP, web sitesi, vergi dairesi, adres numarası ve VERBİS tarihi isteğe bağlıdır
(boş kalır); `{{kurum.logo}}` henüz desteklenmez ve boş bırakılır (panelde yüklenen logo yalnızca arayüzde görünür). Hukuki metin uydurulmaz; sistem yalnızca sağlanan içeriği kullanır.

## 8. Açık konular

| Konu | Durum |
|---|---|
| Doğrulama kodu kanalı | Kapandı: SMS (Verimor), yedek e-posta. |
| Barındırma yeri | Kapandı: Türkiye'de VPS. |
| Alan adı | Kapandı: yalnızca kvkuyum.com.tr. kvkk.com.tr alınamadığı için yönlendirme yapılmayacak (2026-11-09). |
| Internet Explorer | Desteklenmiyor. |
| VERBİS entegrasyonu | Açık: resmi API yok; VERBİS'e uygun dışa aktarım olarak düşünülebilir. |
| Online ödeme | Açık: şimdilik web sitesinden satın alma + elle lisans. |
| Saklama süreleri ile 1 aylık silme | Açık: Bi Artı'nın kendi işlem kayıtlarının (5 yıl) ve hesap bilgilerinin (10 yıl) müşteri silindikten sonra ayrıca saklanıp saklanmayacağı kararı bekleniyor; bugün silme her şeyi siler. |

## 9. Sürüm geçmişi

| Sürüm | Tarih | Değişiklikler |
|---|---|---|
| 0.4 | 2026-11-29 | Şablon seti güncellemesi: 15 şablon yenilendi, 9 yeni şablon, kurum e-posta/telefon zorunlu (PR #69); Dokümanlar sayfasında "Yeni şablonlar" kartı (PR #70); Kullanım Kılavuzu PDF'i panelde, yalnızca oturum açmış kullanıcılara. |
| 0.3 | 2026-11-19 | Kuruluş formu yeni alanları (PR #59); FRM-020 şablonu v2 (PR #58); envanter giriş formu Word dosyasına göre, 11 sekme, alıcı ve yurt dışı seçenekleri (PR #60–62); çalışan ve eğitimciden T.C. kimlik no kaldırıldı (PR #63); kendi dokümanını ekleme ve onaylı çıkarma, "Eksik dokümanlar" listesi kaldırıldı (PR #64–65); envanterde departman + faaliyet + kategori tekilliği ve "Girilmiş satırlar" özeti (PR #66); hazır eğitim içeriği (PR #55–57); SSH yalnızca anahtar, sunucu dışı yedek canlıda, gönderen adı, kvkk.com.tr kararı. |
| 0.2 | 2026-11-04 | Sistemin PR #51'e kadarki hâli: SMS ile giriş, rol seçimi, rol menüleri, imha, veri ihlali, başvurular, lisans, CAPTCHA, canlı ortam. |
| 0.1 | 2026-10-05 | İlk mimari, *KVKK - İş Gereksinimleri Version 0.2* belgesine dayanır. |
