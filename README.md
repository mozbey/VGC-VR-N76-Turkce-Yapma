# VGC VR-N76 Türkçe Yapma

VGC VR-N76 telsizinin menülerini **Türkçe** yapan firmware'i, **tarayıcıdan Bluetooth COM portu** üzerinden telsize yükleyen web sayfası.

**Sayfa:** https://mozbey.github.io/VGC-VR-N76-Turkce-Yapma/

> **TA2BI** ve **TA4OHN**'nin ortak çalışmasıdır. Bluetooth adı ve açılış mesajı değiştirmek için ayrı araç: [VGC-VR-N76-Bluetooth-Ad-Degistirme](https://github.com/mozbey/VGC-VR-N76-Bluetooth-Ad-Degistirme).

## Yama telsize ne katar?

- **213 menü metni Türkçe.** Ayar menüleri, ekran uyarıları, haftanın günleri, pusula yönleri ve durum satırları Türkçe görünür. Örnekler:

  | İngilizce | Türkçe | | İngilizce | Türkçe |
  |---|---|---|---|---|
  | Power | Guc | | Screen Timeout | Ekran Suresi |
  | Channel Group | Kanal Grubu | | Roger Beep | Roger Bip |
  | Brightness | Parlaklik | | Save to Channel | Kanala Kaydet |
  | GPS Status | GPS Durumu | | Edit Channel | Kanal Duzenle |
  | Language | Dil | | Satellite Mode | Uydu Modu |
  | Mic Gain | Mik Kazanci | | SUN … SAT | PAZ … CMT |
  | Reset Settings | Ayar Sifirla | | N, E, S, W | K, D, G, B |

- **Kanallar, ayarlar, Bluetooth adı ve açılış mesajı değişmez.** Yalnız firmware içindeki metin tabloları değişir; sayfa yüklemeden sonra ad ve mesajın korunduğunu kontrol eder.
- **Kurulum gerekmez.** Chrome/Edge, Windows'un Bluetooth COM portu ve telsiz yeterlidir.

### Bilinen sınırlar

- **Türkçe harf yok** (ş, ğ, ı, ç, ö, ü): telsizin ekran yazı tipinde bu harfler olmadığı için metinler ASCII yazılır ("Baglanti", "Kanal Duzenle"). Bazı metinler ekrana sığsın diye kısaltıldı.
- **Her metin çevrilemedi.** Bir kısmı İngilizce kalır; firmware'in bu metinleri koruyan bölümleri değiştirilemez. Çince dil seçilirse ilgili yerlerde İngilizce/Türkçe metin görünür.
- **Sesli bildirimler** çevrilmedi.
- **Ekran genişliği:** bazı Türkçe etiketler İngilizce karşılığından geniştir; dar kutularda taşma olabilir.
- Yama **yalnız yazılım 0.9.6-2 (sürüm numarası 150), donanım 1** için hazırlandı. Başka sürümde veya başka modelde sayfa yüklemeyi **reddeder**.

## Kullanım

1. Telsizi bilgisayarla Bluetooth'tan eşleştirin. Telefondaki resmî uygulamayı (VERO HT) ve telefonun Bluetooth'unu kapatın (telsiz aynı anda tek bağlantı kabul eder).
2. Windows'ta telsiz için bir **giden COM portu** olsun (genellikle eşleştirmede kendiliğinden oluşur): *Ayarlar → Bluetooth ve cihazlar → Cihazlar → Diğer Bluetooth ayarları → COM Bağlantı Noktaları → Ekle → Giden → SPP Dev*.
3. Telsiz **açık**, pil **en az %30** (mümkünse şarjda) olsun. Bilgisayar uykuya geçmesin.
4. **Chrome** veya **Edge** ile sayfayı açın. Sırayla: **Bağlan** → **Telsizden oku** → **yedeği indir** → (isteğe bağlı **tam yedek**) → **Önce denetle** → onay kutuları → **Türkçe yap**.
5. Yükleme yaklaşık **8 dakika** sürer. Bitince telsizi kapatıp açın; sayfada yeniden bağlanıp **"Telsizi kontrol et"** ile sürüm, ad ve mesajı doğrulayın.
6. Resmî uygulamada firmware güncelleme teklifini **kabul etmeyin**: kabul ederseniz stok firmware yazılır ve Türkçe gider. (Geri dönmek isterseniz bu da stoğa dönmenin yoludur.)

Sayfadaki **Simülatör** modu telsize hiçbir şey göndermeden tüm akışı (okuma, yedek, denetim, yükleme, kontrol) denemenizi sağlar.

## Güvenlik önlemleri

- **Yükleme, yedek dosyası indirilmeden ve üç onay kutusu işaretlenmeden açılmaz**; ayrıca son bir onay penceresi sorar.
- **Sürüm kapısı:** yalnız ürün VR-N76 (`0x0103`), donanım 1 ve yazılım 150 olan telsize yazılır. Bu koşul hem sayfada hem kütüphanede (`preflight`) denetlenir.
- **İmaj sabitlenmiştir:** yazılabilen tek imaj boyutu, SHA-256 ve md5 değeriyle kodda tanımlıdır. İndirilen dosya bunlarla birebir uyuşmazsa telsize **hiçbir şey gönderilmez**.
- **Komut izin listesi:** oturum yalnız güncelleme (OTA) komutlarını ve salt okunur "yazılım sürümü" sorgusunu gönderebilir. Listede olmayan hiçbir komut, grup veya yük gönderilemez. Bluetooth adı, açılış mesajı, kanal ve ayar yazan komutlar bu sayfada **yoktur**.
- **Onay en sona bırakılır:** imajın tamamı aktarılıp telsiz doğruladıktan sonra onay gider. Aktarım sırasında hata olursa `UPDATE_ABORT` gönderilir ve telsiz önceki firmware'de kalır. Onaydan önce **İptal** düğmesi çalışır; onaydan sonra iptal edilemez.
- **Yarım kalan güncelleme:** yeniden bağlanma başarısız olursa sayfa bunu açıkça söyler ve yalnız onay adımını çalıştıran **"Yarım kalan güncellemeyi onayla"** düğmesini sunar (veri göndermez).
- **Otomatik yeniden deneme yok:** yazma komutları hiçbir koşulda kendiliğinden tekrarlanmaz.
- Yükleme sırasında sekme kapatma uyarısı ve ekran uyku kilidi devrededir.
- Yalnız Bluetooth COM portu ve simülatör desteklenir; **telefondan (BLE) yükleme yoktur**.
- **Bağlantı dayanıklılığı:** imaj sayfa açılırken indirilir ve doğrulanır (yeniden deneme; olmazsa dosyadan seçilebilir); Bluetooth COM portu açılamazsa (Windows'ta sık görülür) sayfa bekleyip yeniden dener; bağlıyken 7 sn'de bir salt okunur sürüm sorgusu bağlantıyı canlı tutar; bağlantı koparsa aynı porta otomatik yeniden bağlanır (aynı telsizse okunan bilgi ve yedek durumu korunur); ilk yükleme oturumu açık bağlantıyı kullanır, kapatıp yeniden açmaz.

## Denenenler

| Ne | Durum |
|---|---|
| İmajın telsize resmî güncelleme (OTA) yoluyla yüklenmesi ve telsiz tarafından onaylanması (Python aracıyla, yazılım 150) | gerçek VR-N76'da doğrulandı: "güncelleme tamamlandı ve onaylandı", yükleme sonrası kanal ve ayarlar aynı |
| Bu web sayfasından yükleme (Windows, Bluetooth COM portu, Web Serial) | **gerçek VR-N76'da başarılı**: sayfa üzerinden Türkçe firmware yüklendi ve telsiz tarafından onaylandı (geliştiricinin bildirimi, tek telsiz) |
| Web sayfasının çerçeveleme, izin listesi, sürüm kapısı, iptal, yarım kalan güncelleme yolları | simülatör ve birim testleriyle doğrulandı; gerçek telsizde yalnız başarılı yükleme yolu görüldü, iptal ve "yarım kalan güncellemeyi onayla" yolları gerçek telsizde denenmedi |
| Bağlantı koparsa otomatik yeniden bağlanma, port açma yeniden denemesi, canlı tutma, imaj indirme hatası | sahte seri port + simülatörle tarayıcıda denendi; gerçek yüklemede bu yolların devreye girip girmediği kaydedilmedi |
| Menü ekranları | imaj tek telsizde yüklendi; her menü ekranı tek tek denenmedi |
| Windows dışı işletim sistemleri, başka tarayıcılar | denenmedi |

Yalnız **tek bir VR-N76** üzerinde denenmiştir. Başka modeller için kullanmayın.

## Testler

```
node --test test/
```

Çerçeveler, ilk yüklemede kullanılan Python aracının çıktısıyla bayt bayt karşılaştırılır. Testler ayrıca imaj sabitlemesini, izin listesini, sürüm kapısını, iptal ve onay davranışını, yeniden bağlanma ve yarım kalan güncellemeyi sahte telsizle sınar. (Tam yükleme simülasyonları içerdiğinden testler birkaç dakika sürer.)

## Yerel çalıştırma

Web Serial güvenli bağlam ister; `file://` yerine yerel sunucu kullanın:

```
python -m http.server 8000
```

ve `http://localhost:8000` adresini açın. Sayfa dış kaynak (CDN, yazı tipi, görsel) yüklemez.

## Lisans ve atıf

[MIT](LICENSE). Bu depodaki **kod** için geçerlidir; kullanmak, değiştirmek ve dağıtmak serbesttir, **TA2BI ve TA4OHN adları ile lisans metni korunmalıdır**.

`data/` klasöründeki firmware imajı, üreticinin firmware'inin menü metinleri değiştirilmiş **türevidir**; üreticinin hakları saklıdır ve MIT lisansı bu dosya için üreticiden bir hak devri anlamına gelmez. İmajın üretim yöntemi ve araçları bu depoda **paylaşılmamıştır**.

Bu çalışma VGC, telsizin üreticisi veya resmî uygulamanın sahibiyle bağlantılı değildir; marka ve ürün adları sahiplerine aittir. Yazılım **hiçbir garanti olmadan**, kendi sorumluluğunuzda sunulur.

---

## English summary

Browser tool (Web Serial, Chrome/Edge) that installs a **Turkish-menu firmware** on the **VGC VR-N76** over the PC's Bluetooth outgoing COM port, using the radio's own OTA update path. 213 menu strings are Turkish (ASCII, no ş/ğ/ı/ç). Channels, settings, Bluetooth name and boot message are unchanged. Only radios with product `0x0103`, hardware 1 and software 150 (official 0.9.6-2) are accepted. Safety: mandatory backup, three confirmations, image pinned by size/SHA-256/md5, command allow-list (update commands + read-only device info), commit only after the whole image is transferred and verified by the radio, cancel before commit, no automatic retries. The image is a derivative of the vendor firmware; its build method and tools are not published. The page has been tested with a simulator only; the same OTA sequence was verified on one real radio with a Python tool. Use at your own risk. MIT licensed (code).
