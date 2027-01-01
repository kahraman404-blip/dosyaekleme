# Silkroad NavMesh Route

xSROMap üzerinde NavMesh Retici v2 verisiyle gerçek yürünebilir rota hesaplar.

## Kurulum
1. Depoyu alt modülüyle birlikte klonla: `git clone --recurse-submodules https://github.com/kahraman404-blip/Silkroad-NavMesh-Route.git`
2. `navmesh-retici` ile Data.pk2 dosyasından NavMesh `Index.json` + `Regions` çıktısını üret. Media.pk2 tablolarından hazırlanan NPC/teleport JSON dosyaları uygulama açılırken `navmesh-retici` deposundan otomatik indirilir.
3. Çıktıdaki `Index.json` ve `Regions` klasörünü değiştirmeden bırak.
4. Projeyi HTTP sunucusu üzerinden aç (ör. VS Code Live Server).
5. NavMesh çıktı klasörünü ilk kullanımda bir kez seç. Uygulama Index.json ve gerekli bölge JSON dosyalarını tarayıcının IndexedDB alanına kaydeder; sonraki açılışlarda otomatik yükler. Media.pk2 NPC konumları, teleport noktaları, teleport bağlantıları ve bina adları otomatik yüklenir.
6. **Haritadan nokta seç** düğmesiyle başlangıç ve hedefi işaretle. Veriyi yenilemek için klasörü tekrar seçebilir, yerel kopyayı kaldırmak için **Kaydı sil** düğmesini kullanabilirsin.

## Yapı
- `vendor/xSROMap`: orijinal xSROMap Git submodule.
- `assets/js/xSROMap.js`: katmanlara göre rota çizimi ve harita tıklama desteği.
- `assets/js/route-engine.js`: v2 JSON yükleyici ve yönlü graph üzerinde Dijkstra.
- `assets/js/route-planner.js`: rota arayüzü ve Media.pk2 JSON yükleyicisi.
- Media.pk2 JSON kaynağı: `kahraman404-blip/navmesh-retici/MediaData/Json` (`npcpositions.json`, `teleports.json`, `teleportlinks.json`, `teleportbuildings.json`).

Açık dünya ve dungeon koordinatları ayrı dönüştürülür. NavMesh ve Media.pk2 teleport bağlantıları kendi yönlerinde korunur. Media.pk2 bağlantıları `group + id` üzerinden eşleştirilir; teleport noktası isimleri teleportbuilding nesne koduyla çözülmüş JSON alanlarından alınır. NPC konumları `npcpos` kayıt ID'siyle indekslenir; kaynak tabloda isim alanı olmadığı için bu ID'ler TextData_Object ID'si gibi kullanılmaz. Teleport geçişlerinde sahte düz çizgi çizilmez; rota bölge ve katman sınırlarında ayrılır.

Orijinal harita görselleri/minimap dosyaları değiştirilmedi; xSROMap alt modülü olarak tutulur. NavMesh JSON verisi oyunun Data.pk2 ve Media.pk2 dosyalarından yerel olarak üretilmelidir.

## Sınırlamalar
Rota yalnız kaynak NavMesh verisinin kapsadığı ve edge ile bağladığı alanlarda bulunur. Eksik node/edge/teleport bağlantısı rota bulunamamasına neden olabilir. İlk sürüm tüm bölge JSON dosyalarını belleğe alır; büyük veri setlerinde yükleme süresi ve RAM kullanımı artabilir.
