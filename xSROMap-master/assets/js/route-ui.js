/* Route picker UI for xSROMap + SilkroadNavMesh */
(function () {
    "use strict";
    const style = document.createElement("style");
    style.textContent = `
#nav-route-panel{position:absolute;z-index:1000;top:12px;left:12px;width:290px;background:#fff;border:1px solid #d8dee8;border-radius:8px;box-shadow:0 3px 14px #0002;padding:12px;font:13px/1.45 Arial,sans-serif;color:#263445}
#nav-route-panel .nr-title{font-weight:700;font-size:15px;margin-bottom:8px}
#nav-route-panel .nr-row{display:flex;gap:6px;margin-top:7px}
#nav-route-panel button{border:0;border-radius:5px;padding:7px 9px;background:#245ea8;color:#fff;cursor:pointer}
#nav-route-panel button.secondary{background:#64748b}
#nav-route-panel button:disabled{opacity:.45;cursor:default}
#nav-route-panel .nr-status{margin-top:9px;color:#475569;min-height:34px;overflow-wrap:anywhere}
#nav-route-panel .nr-coord{font-family:Consolas,monospace;font-size:11px;color:#334155;margin-top:5px}
`;
    document.head.appendChild(style);
    const panel = document.createElement("div");
    panel.id = "nav-route-panel";
    panel.innerHTML = '<div class="nr-title">NavMesh Rota Planlayıcı</div><div class="nr-row"><button id="nr-start">Başlangıç seç</button><button id="nr-end" disabled>Hedef seç</button></div><div class="nr-row"><button id="nr-calc" disabled>Rotayı hesapla</button><button id="nr-clear" class="secondary">Temizle</button></div><div class="nr-status" id="nr-status">Haritadan başlangıç ve hedef noktalarını seç.</div><div class="nr-coord" id="nr-start-coord">Başlangıç: —</div><div class="nr-coord" id="nr-end-coord">Hedef: —</div>';
    document.addEventListener("DOMContentLoaded", () => {
        const mapHost = document.getElementById("map");
        if (!mapHost) return;
        mapHost.appendChild(panel);
        const $ = id => document.getElementById(id);
        const status = text => $("nr-status").textContent = text;
        let start = null, end = null, selecting = null, engine = null;
        const showCoord = c => "X:" + Math.round(c.x) + " Y:" + Math.round(c.y) + " Z:" + Math.round(c.z || 0) + " R:" + c.region;
        const clear = () => {
            start = end = selecting = null;
            $("nr-start-coord").textContent = "Başlangıç: —";
            $("nr-end-coord").textContent = "Hedef: —";
            $("nr-end").disabled = true;
            $("nr-calc").disabled = true;
            xSROMap.DisableRouteSelection();
            xSROMap.ClearRoute();
            status("Haritadan başlangıç ve hedef noktalarını seç.");
        };
        $("nr-start").addEventListener("click", () => {
            selecting = "start";
            xSROMap.EnableRouteSelection(coord => {
                start = coord; selecting = null;
                $("nr-start-coord").textContent = "Başlangıç: " + showCoord(coord);
                $("nr-end").disabled = false;
                xSROMap.DisableRouteSelection();
                status("Başlangıç seçildi. Şimdi hedefi seç.");
            });
            status("Başlangıç noktası için haritaya tıkla.");
        });
        $("nr-end").addEventListener("click", () => {
            if (!start) return;
            selecting = "end";
            xSROMap.EnableRouteSelection(coord => {
                end = coord; selecting = null;
                $("nr-end-coord").textContent = "Hedef: " + showCoord(coord);
                $("nr-calc").disabled = false;
                xSROMap.DisableRouteSelection();
                status("Hedef seçildi. Rotayı hesaplayabilirsin.");
            });
            status("Hedef noktası için haritaya tıkla.");
        });
        $("nr-clear").addEventListener("click", clear);
        $("nr-calc").addEventListener("click", async () => {
            if (!start || !end) return;
            $("nr-calc").disabled = true;
            xSROMap.ClearRoute();
            try {
                if (!engine) {
                    engine = new SilkroadNavMesh("data/navmesh/");
                    status("NavMesh bölge dosyaları yükleniyor...");
                    await engine.load((done, total) => status("NavMesh yükleniyor: " + done + "/" + total + " bölge"));
                }
                status("Yürünebilir rota aranıyor...");
                const route = engine.findPath(start, end, count => status("Rota aranıyor: " + count.toLocaleString("tr-TR") + " düğüm"));
                const segments = [];
                let current = null;
                for (const item of route.points) {
                    const c = item.coord;
                    if (item.edge && item.edge.type === "teleport") current = null;
                    if (!current || current.region !== c[3]) {
                        current = { region: c[3], points: [] };
                        segments.push(current);
                    }
                    current.points.push(c);
                }
                xSROMap.DrawRouteSegments(segments);
                const teleports = route.points.filter(p => p.edge && p.edge.type === "teleport").length;
                status("Rota hazır. " + route.points.length + " düğüm, " + teleports + " teleport geçişi. İncelenen: " + route.examined.toLocaleString("tr-TR"));
            } catch (error) {
                status("Hata: " + error.message);
                console.error(error);
            } finally {
                $("nr-calc").disabled = false;
            }
        });
        // Avoid unused state warning in older browsers; map click is managed by xSROMap.
        void selecting;
    });
})();
