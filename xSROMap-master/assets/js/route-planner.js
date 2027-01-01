/* Route picker, diagnostics and persistent local NavMesh cache. */
(function () {
    "use strict";

    const graph = new SilkroadNavMesh();
    const DB_NAME = "silkroad-navmesh-route";
    const DB_VERSION = 1;
    const STORE = "region-files";
    let start = null;
    let end = null;
    let picking = false;

    const $ = id => document.getElementById(id);
    const status = message => {
        const element = $("route-status");
        if (element) element.textContent = message;
    };

    function openCache() {
        return new Promise((resolve, reject) => {
            if (!("indexedDB" in window)) {
                reject(new Error("Tarayıcı yerel veri saklamayı desteklemiyor."));
                return;
            }
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE))
                    db.createObjectStore(STORE, { keyPath: "name" });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error("Yerel veri deposu açılamadı."));
        });
    }

    function saveCache(fileList) {
        return new Promise(async (resolve, reject) => {
            let db;
            try {
                const files = Array.from(fileList || []);
                const indexFile = files.find(file => file.name.toLowerCase() === "index.json");
                if (!indexFile) throw new Error("Index.json bulunamadı.");

                const index = JSON.parse(await indexFile.text());
                const byName = new Map(files.map(file => [file.name.toLowerCase(), file]));
                const required = [indexFile];
                for (const id of index.Regions || []) {
                    const file = byName.get(Number(id) + ".json");
                    if (!file) throw new Error("Eksik bölge dosyası: " + id + ".json");
                    required.push(file);
                }

                db = await openCache();
                const tx = db.transaction(STORE, "readwrite");
                const store = tx.objectStore(STORE);
                store.clear();
                for (const file of required)
                    store.put({ name: file.name, blob: file.slice(0, file.size, "application/json") });
                tx.oncomplete = () => { db.close(); resolve(required.length); };
                tx.onerror = () => { db.close(); reject(tx.error || new Error("Veri önbelleğe yazılamadı.")); };
                tx.onabort = () => { db.close(); reject(tx.error || new Error("Veri önbelleğe yazılamadı.")); };
            } catch (error) {
                if (db) db.close();
                reject(error);
            }
        });
    }

    async function readCache() {
        const db = await openCache();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readonly");
            const request = tx.objectStore(STORE).getAll();
            request.onsuccess = () => {
                const files = request.result.map(item =>
                    new File([item.blob], item.name, { type: "application/json" }));
                db.close();
                resolve(files);
            };
            request.onerror = () => {
                db.close();
                reject(request.error || new Error("Önbellek okunamadı."));
            };
        });
    }

    async function clearCache() {
        const db = await openCache();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
            tx.onabort = () => { db.close(); reject(tx.error); };
        });
    }

    function showGraph(result, source) {
        const toggle = $("navmesh-visible");
        const visible = !toggle || toggle.checked;
        if (window.xSROMap && typeof xSROMap.SetNavMeshGeometry === "function")
            xSROMap.SetNavMeshGeometry(Array.from(graph.nodes.values()), visible);
        status(
            result.regions.toLocaleString("tr-TR") + " bölge · " +
            result.nodes.toLocaleString("tr-TR") + " düğüm · " +
            result.edges.toLocaleString("tr-TR") + " bağlantı yüklendi. " + source
        );
    }

    const navmeshToggle = $("navmesh-visible");
    if (navmeshToggle) navmeshToggle.addEventListener("change", () => {
        if (graph.loaded && window.xSROMap && typeof xSROMap.SetNavMeshGeometry === "function")
            xSROMap.SetNavMeshGeometry(Array.from(graph.nodes.values()), navmeshToggle.checked);
    });

    async function loadGraph(files, source) {
        const result = await graph.loadFiles(files, (current, total, region) => {
            status("Bölge yükleniyor: " + current + "/" + total + " · " + region);
        });
        showGraph(result, source);
        return result;
    }

    async function openPack(files) {
        await NavPack.open(files);
        graph.nodes.clear(); graph.edges.clear(); graph.loaded = true;
        status("İndeks okundu. Bölgeler rota hesaplanırken yüklenecek.");
    }

    function formatCoord(c) {
        return c
            ? "X " + Math.round(c.x) + " / Y " + Math.round(c.y) +
              " / Z " + Math.round(c.z || 0) + " / Bölge " + c.region
            : "Seçilmedi";
    }

    async function calculate() {
        try {
            status("Media.pk2 teleport verileri hazırlanıyor...");
            if (window.MediaNavDataReady) await window.MediaNavDataReady;
            status("NavMesh graph üzerinde en düşük maliyetli rota aranıyor...");
            const search = () => graph.findPath(start, end, count =>
                status("Rota aranıyor: " + count.toLocaleString("tr-TR") + " düğüm incelendi...")
            );
            let route;
            if (!NavPack.active) route = search();
            else for (let rings = 1; !route; rings++) {
                const loaded = await NavPack.load(graph, NavPack.select(start.region & 65535, end.region & 65535, rings));
                if (loaded) showGraph(loaded, "");
                try { route = search(); } catch (error) { if (rings >= 3) throw error; }
            }

            const segments = [];
            let current = null;
            let walkDistance = 0;

            for (let i = 0; i < route.points.length; i++) {
                const item = route.points[i];
                const coord = item.coord;

                if (item.edge && item.edge.type === "teleport")
                    current = null;

                const layerKey = coord[3] > 32767 ? coord[3] : 0;
                if (!current || current.region !== layerKey) {
                    current = { region: layerKey, points: [] };
                    segments.push(current);
                }

                current.points.push({ x: coord[0], y: coord[1], z: coord[2], region: coord[3] });

                if (i > 0 && item.edge && item.edge.type === "walk") {
                    const previous = route.points[i - 1].coord;
                    walkDistance += Math.hypot(
                        coord[0] - previous[0],
                        coord[1] - previous[1],
                        (coord[2] - previous[2]) * 0.35
                    ) / 10;
                }
            }

            const first = route.points[0].coord;
            const last = route.points[route.points.length - 1].coord;
            xSROMap.RemoveLocation("route-start");
            xSROMap.RemoveLocation("route-end");
            xSROMap.AddLocation("route-start", "<b>Başlangıç (NavMesh)</b>", first[0], first[1], first[2], first[3]);
            xSROMap.AddLocation("route-end", "<b>Hedef (NavMesh)</b>", last[0], last[1], last[2], last[3]);
            xSROMap.DrawRouteSegments(segments);

            const teleports = route.points.filter(p => p.edge && p.edge.type === "teleport");
            const names = teleports.map(p => p.edge.npc).filter(Boolean);
            const detail = [
                "Rota bulundu.",
                route.points.length.toLocaleString("tr-TR") + " düğüm",
                walkDistance.toFixed(1) + " dünya birimi yürüyüş",
                teleports.length + " teleport",
                "başlangıç eşleşmesi " + route.snapStart.toFixed(1),
                "hedef eşleşmesi " + route.snapEnd.toFixed(1)
            ];
            if (names.length) detail.push("NPC: " + names.join(" → "));
            status(detail.join(" · "));
        } catch (error) {
            status("Rota bulunamadı: " + error.message);
            console.warn(error);
        }
    }

    function picked(coord) {
        if (!picking) return;
        if (!start || end) {
            start = coord;
            end = null;
            $("route-start").textContent = formatCoord(start);
            $("route-end").textContent = "Seçilmedi";
            status("Başlangıç seçildi. Şimdi hedef noktaya tıkla.");
            return;
        }

        end = coord;
        picking = false;
        $("route-start").textContent = formatCoord(start);
        $("route-end").textContent = formatCoord(end);
        $("route-pick").classList.remove("active");
        xSROMap.DisableRoutePicking();
        calculate();
    }

    async function loadMediaData(fileList) {
        const files = Array.from(fileList || []);
        const required = ["npcpositions.json", "teleports.json", "teleportlinks.json", "teleportbuildings.json"];
        const byName = new Map(files.map(file => [file.name.toLowerCase(), file]));
        const missing = required.filter(name => !byName.has(name));
        if (missing.length) throw new Error("Eksik JSON dosyaları: " + missing.join(", "));
        const values = await Promise.all(required.map(async name => {
            const value = JSON.parse(await byName.get(name).text());
            if (!Array.isArray(value)) throw new Error(name + " bir JSON dizisi olmalı.");
            return value;
        }));
        const stats = graph.setMediaData({
            npcpositions: values[0],
            teleports: values[1],
            teleportlinks: values[2],
            teleportbuildings: values[3]
        });

        // Haritadaki eski sabit NPC/teleport listesi yerine seçilen Media.pk2 verilerini çiz.
        if (!window.__mediaMapDataRendered) {
            const buildingById = new Map(values[3].map(item => [Number(item.id), item]));
            const teleportByKey = new Map(values[1].map(item => [
                Number(item.group) + ":" + Number(item.id), item
            ]));
            const linksBySource = new Map();
            for (const link of values[2]) {
                const key = Number(link.group) + ":" + Number(link.sourceId);
                if (!linksBySource.has(key)) linksBySource.set(key, []);
                linksBySource.get(key).push(link);
            }

            // NPC konum tablosunda isim bulunmadığından kimlik numarası gösterilir.
            for (const npc of values[0]) {
                const x = Number(npc.x);
                const mapY = Number(npc.z);
                const height = Number(npc.y);
                const region = Number(npc.region) & 65535;
                if (![x, mapY, height, region].every(Number.isFinite)) continue;
                const id = Number(npc.id);
                xSROMap.AddNPC(
                    "media-npc-" + id,
                    "<b>NPC konumu #" + id + "</b>",
                    x, mapY, height, region
                );
            }

            for (const point of values[1]) {
                const x = Number(point.x);
                const mapY = Number(point.z);
                const height = Number(point.y);
                const region = Number(point.region) & 65535;
                if (![x, mapY, height, region].every(Number.isFinite)) continue;
                // Media.pk2'de koordinatı 0,0,0 olan kapılar placeholder kayıttır; haritada (0,0)'a çizme.
                if (x === 0 && mapY === 0 && height === 0) continue;
                const key = Number(point.group) + ":" + Number(point.id);
                const building = buildingById.get(Number(point.objectId));
                const name = point.name || (building && (building.objectName || building.name)) || point.code || ("Teleport " + point.id);
                let html = "<b>" + String(name) + "</b>";
                const links = linksBySource.get(key) || [];
                for (const link of links) {
                    const target = teleportByKey.get(Number(link.group) + ":" + Number(link.targetId));
                    if (!target) continue;
                    const targetBuilding = buildingById.get(Number(target.objectId));
                    const targetName = target.name || (targetBuilding && (targetBuilding.objectName || targetBuilding.name)) || target.code || ("Teleport " + target.id);
                    html += "<br>→ " + String(targetName);
                }
                xSROMap.AddTeleport(html, 0, x, mapY, height, region);
            }
            window.__mediaMapDataRendered = true;
        }
        mediaDataReady = true;
        status(
            "Media.pk2 yüklendi: " +
            stats.npcPositions.toLocaleString("tr-TR") + " NPC konumu · " +
            stats.teleports.toLocaleString("tr-TR") + " teleport · " +
            stats.teleportLinks.toLocaleString("tr-TR") + " teleport bağlantısı · " +
            stats.teleportBuildings.toLocaleString("tr-TR") + " teleport bina kaydı."
        );
        return stats;
    }

    let mediaDataReady = false;

    function init() {
        $("media-json-folder").addEventListener("change", async event => {
            try {
                mediaDataReady = false;
                status("Media.pk2 JSON dosyaları okunuyor...");
                await loadMediaData(event.target.files);
            } catch (error) {
                status("Media.pk2 yükleme hatası: " + error.message);
                console.error(error);
            }
        });

        $("navmesh-folder").addEventListener("change", async event => {
            try {
                NavPack.close();
                status("NavMesh dosyaları bir kez yükleniyor...");
                if (Array.from(event.target.files).some(f => f.name.endsWith(".json.gz")))
                    return await openPack(event.target.files);
                await loadGraph(event.target.files, "Veri belleğe alınıyor...");
                try {
                    const count = await saveCache(event.target.files);
                    status(statusText() + " Tarayıcıya kaydedildi (" + count.toLocaleString("tr-TR") + " dosya); sonraki açılışta otomatik yüklenecek.");
                } catch (cacheError) {
                    status(statusText() + " Ancak tarayıcı önbelleğine kaydedilemedi: " + cacheError.message);
                }
            } catch (error) {
                status("Yükleme hatası: " + error.message);
                console.error(error);
            }
        });

        $("navmesh-cache-clear").addEventListener("click", async () => {
            try {
                await clearCache();
                status("Tarayıcıdaki kayıtlı NavMesh verisi silindi. İstersen klasörü tekrar seçebilirsin.");
            } catch (error) {
                status("Kayıt silinemedi: " + error.message);
            }
        });

        $("route-pick").addEventListener("click", () => {
            if (!graph.loaded) {
                status("NavMesh verisi henüz yüklenmedi.");
                return;
            }
            if (!mediaDataReady) {
                status("Media.pk2 verileri henüz hazır değil; bağlantıyı kontrol edip tekrar dene.");
                return;
            }
            start = null;
            end = null;
            picking = true;
            xSROMap.ClearRoute();
            xSROMap.RemoveLocation("route-start");
            xSROMap.RemoveLocation("route-end");
            $("route-start").textContent = "Seçilmedi";
            $("route-end").textContent = "Seçilmedi";
            $("route-pick").classList.add("active");
            status("Haritada yürünebilir alanın üzerine başlangıç noktasına tıkla.");
            xSROMap.EnableRoutePicking(picked);
        });

        $("route-clear").addEventListener("click", () => {
            picking = false;
            start = null;
            end = null;
            xSROMap.DisableRoutePicking();
            xSROMap.ClearRoute();
            xSROMap.RemoveLocation("route-start");
            xSROMap.RemoveLocation("route-end");
            $("route-pick").classList.remove("active");
            $("route-start").textContent = "Seçilmedi";
            $("route-end").textContent = "Seçilmedi";
            status("Rota temizlendi.");
        });

        // Restore the saved NavMesh automatically; Media.pk2 is fetched independently.
        (async () => {
            await mediaLoad;
            try {
                try { return await openPack(); } catch (_) { /* NavData yoksa eski kayıtlı veriye dön */ }
                const files = await readCache();
                if (!files.some(file => file.name.toLowerCase() === "index.json")) return;
                status("Tarayıcıda kayıtlı NavMesh verisi bulunuyor, otomatik yükleniyor...");
                await loadGraph(files, "Kayıtlı veriden otomatik yüklendi.");
            } catch (error) {
                status("Kayıtlı veri yüklenemedi: " + error.message + ". NavMesh klasörünü bir kez seç.");
                console.warn(error);
            }
        })();
    }

    let lastStatus = "";
    function statusText() {
        const element = $("route-status");
        return element ? element.textContent : lastStatus;
    }

    if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", init);
    else
        init();
})();