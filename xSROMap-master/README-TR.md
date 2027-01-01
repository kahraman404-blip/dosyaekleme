# xSROMap NavMesh / Engel Katmani

Bu paket, xSROMap'in mevcut Leaflet haritasina JSON tabanli NavMesh hucrelerini bindirir.

## Kurulum

1. xSROMap klasorunu yedekleyin.
2. `Install-NavMeshOverlay.ps1` dosyasina sag tiklayip PowerShell ile calistirin (gerekirse PowerShell'de `Set-ExecutionPolicy -Scope Process Bypass`).
3. Soruldugunda xSROMap klasorunun tam yolunu girin.
4. `index.html` dosyasini yeniden acin. Haritanin sol ustunde **NavMesh / Engeller** paneli gorunur.
5. `ornek-navmesh.json` dosyasini yukleyerek goruntuleme katmanini deneyin.

Kurulum `xSROMap.js` ve `index.html` icin zaman damgali yedek olusturur. Var olan NPC/teleport verilerine dokunmaz.

## JSON semasi

`regions[]` altinda `region` ve `cells[]` bulunur. Her hucrede:

- `id`: hucre kimligi (metin veya sayi)
- `walkable`: `true` ise yesil, aksi halde kirmizi
- `vertices`: en az 3 nokta; her nokta `[X, Y, Z, Region]`

Ayni veri `{"cells":[...]}` veya dogrudan hucre dizisi olarak da verilebilir. Her hucreye `region` eklenmelidir (veya ust `regions[]` elemaninda tanimlanmalidir).

Koordinatlar xSROMap'in kullandigi internal client koordinatlaridir. Normal dunya ve dungeon koordinatlari ayni dizi biciminde kabul edilir; her vertex kendi Region degerini tasiyabilir. Bir poligonun tek Leaflet katmanina ait olmasi icin noktalarinin ayni dunya/dungeon katmaninda olmasi gerekir.

## Onemli sinir

Bu paket **PK2/NVM/BMS/DOF dosyalarini henuz okumaz ve NavMesh verisi uretmez**. Sadece uretilecek JSON hucrelerini haritada gosterir. `ornek-navmesh.json` test icin yapay iki hucre icerir; gercek oyun verisi degildir. Sonraki asama, OasisBot/OpenSilkroadMap kaynaklarindaki NVM/BMS/DOF parser mantigini kullanarak gercek hucreleri bu semaya aktaran C# veri ureticisidir.
