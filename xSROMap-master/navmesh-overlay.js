/* xSROMap NavMesh overlay loader. Data is visualized only; this file does not extract PK2/NVM. */
(function () {
    'use strict';

    function createPanel() {
        var panel = document.createElement('div');
        panel.id = 'navmesh-overlay-panel';
        panel.style.cssText = 'position:absolute;z-index:1000;top:12px;left:12px;width:270px;padding:10px 12px;background:rgba(20,25,32,.94);color:#f3f5f7;border:1px solid #58616d;border-radius:6px;font:12px Arial,sans-serif;box-shadow:0 2px 10px #0008';
        panel.innerHTML = '<div style="font-weight:bold;font-size:14px;margin-bottom:8px">NavMesh / Engeller</div>' +
            '<input id="navmesh-json-file" type="file" accept=".json,application/json" style="width:100%;margin-bottom:8px;color:#fff" />' +
            '<label style="display:block;margin-bottom:7px"><input id="navmesh-visible" type="checkbox" checked /> Katmani goster</label>' +
            '<button id="navmesh-clear" type="button" style="padding:4px 9px">Katmani temizle</button>' +
            '<div id="navmesh-status" style="margin-top:8px;line-height:1.4">JSON dosyasi bekleniyor.</div>' +
            '<div style="margin-top:7px;color:#b7c0cb"><span style="color:#30c878">■</span> Yurunebilir &nbsp; <span style="color:#ff625c">■</span> Engelli</div>';
        var map = document.getElementById('map');
        if (map) {
            if (getComputedStyle(map).position === 'static') map.style.position = 'relative';
            map.appendChild(panel);
        } else document.body.appendChild(panel);

        document.getElementById('navmesh-json-file').addEventListener('change', loadFile);
        document.getElementById('navmesh-visible').addEventListener('change', function (e) {
            xSROMap.SetNavMeshVisible(e.target.checked);
        });
        document.getElementById('navmesh-clear').addEventListener('click', function () {
            xSROMap.ClearNavMesh();
            setStatus('NavMesh katmani temizlendi.');
        });
    }

    function setStatus(message) {
        var el = document.getElementById('navmesh-status');
        if (el) el.textContent = message;
    }

    function normalizeCell(cell, regionFallback) {
        var region = cell.region == null ? regionFallback : cell.region;
        var vertices = cell.vertices || cell.points || cell.polygon;
        if (!Array.isArray(vertices) || vertices.length < 3) return null;
        var points = vertices.map(function (p) {
            if (Array.isArray(p)) {
                return [Number(p[0]), Number(p[1]), Number(p[2] || 0), Number(p.length > 3 ? p[3] : region)];
            }
            return { x:Number(p.x), y:Number(p.y), z:Number(p.z || 0), region:Number(p.region == null ? region : p.region) };
        });
        for (var i=0;i<points.length;i++) {
            var q = points[i];
            var vals = Array.isArray(q) ? q : [q.x,q.y,q.z,q.region];
            if (vals.some(function (v) { return !Number.isFinite(v); })) return null;
        }
        return { points:points, walkable:cell.walkable === true || cell.blocked === false, id:cell.id, label:cell.name || cell.label || ('Cell ' + (cell.id == null ? '' : cell.id)) };
    }

    function loadFile(event) {
        var file = event.target.files && event.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            try {
                var data = JSON.parse(String(reader.result));
                xSROMap.ClearNavMesh();
                var cells = [];
                if (Array.isArray(data.cells)) cells = data.cells;
                if (Array.isArray(data.regions)) {
                    data.regions.forEach(function (r) {
                        (r.cells || []).forEach(function (c) { cells.push(Object.assign({ region:r.region }, c)); });
                    });
                }
                if (Array.isArray(data)) cells = data;
                var added = 0, skipped = 0;
                cells.forEach(function (raw, index) {
                    var cell = normalizeCell(raw, data.region);
                    if (!cell || !xSROMap.AddNavMeshPolygon(cell.points, cell.walkable, cell.label, cell.id == null ? index : cell.id)) skipped++;
                    else added++;
                });
                setStatus('Yuklendi: ' + added.toLocaleString() + ' hucre. Atlanan: ' + skipped.toLocaleString() + '.');
            } catch (error) {
                setStatus('JSON okunamadi: ' + error.message);
            }
        };
        reader.onerror = function () { setStatus('Dosya okunamadi.'); };
        reader.readAsText(file);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', createPanel);
    else createPanel();
}());
