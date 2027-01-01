/* Region-aware Silkroad NavMesh graph reader and Dijkstra route search. */
(function (global) {
    "use strict";
    class MinHeap {
        constructor() { this.items = []; }
        push(item) {
            const a = this.items; a.push(item); let i = a.length - 1;
            while (i > 0) { const p = (i - 1) >> 1; if (a[p].cost <= item.cost) break; a[i] = a[p]; i = p; }
            a[i] = item;
        }
        pop() {
            const a = this.items; if (!a.length) return null;
            const root = a[0], last = a.pop();
            if (a.length) { let i = 0; while (true) {
                let child = i * 2 + 1; if (child >= a.length) break;
                if (child + 1 < a.length && a[child + 1].cost < a[child].cost) child++;
                if (a[child].cost >= last.cost) break; a[i] = a[child]; i = child;
            } a[i] = last; }
            return root;
        }
        get size() { return this.items.length; }
    }
    const distance = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y, (a.Height - b.Height) * 0.35);
    // Harita tıklaması dünya haritasında Z=0 üretir; bu gerçek zemin yüksekliği değildir.
    // Nokta-hücre eşleştirmesinde yatay uzaklığı kullan, kat/bölge ayrımını Region ile koru.
    const horizontalDistance = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y);
    class SilkroadNavMesh {
        constructor() {
            this.nodes = new Map(); this.edges = new Map(); this.loaded = false; this.index = null;
            this.mediaData = null;
            this.stats = { nodes: 0, edges: 0, regions: 0, npcPositions: 0, teleports: 0, teleportLinks: 0 };
        }
        async loadFiles(fileList, progress) {
            const files = Array.from(fileList || []);
            const indexFile = files.find(f => f.name.toLowerCase() === "index.json");
            if (!indexFile) throw new Error("Seçilen klasörde Index.json bulunamadı.");
            const index = JSON.parse(await indexFile.text());
            if (!Array.isArray(index.Regions)) throw new Error("Index.json Regions listesi içermiyor; NavMesh Retici v2 çıktısı gerekli.");
            const byName = new Map(files.map(f => [f.name.toLowerCase(), f]));
            const edgeGroups = []; this.nodes.clear(); this.edges.clear();
            for (let i = 0; i < index.Regions.length; i++) {
                const region = Number(index.Regions[i]), file = byName.get(region + ".json");
                if (!file) throw new Error("Regions klasöründe " + region + ".json bulunamadı.");
                const data = JSON.parse(await file.text());
                for (const [id, n] of Object.entries(data.Nodes || {})) {
                    const node = {
                        id, Region: Number(n.Region ?? region) & 65535, X: Number(n.X), Y: Number(n.Y),
                        Height: Number(n.Height || 0), Kind: n.Kind || "terrain", Shape: n.Shape || "point",
                        Vertices: Array.isArray(n.Vertices) ? n.Vertices : [], Blockers: Array.isArray(n.Blockers) ? n.Blockers : []
                    };
                    if (!Number.isFinite(node.X) || !Number.isFinite(node.Y) || !Number.isFinite(node.Height)) continue;
                    this.nodes.set(id, node); this.edges.set(id, []);
                }
                edgeGroups.push(data.Edges || {});
                if (progress) progress(i + 1, index.Regions.length, region);
            }
            let edgeCount = 0;
            for (const group of edgeGroups) for (const e of Object.values(group)) {
                if (!e || !this.nodes.has(e.From) || !this.nodes.has(e.To)) continue;
                const type = String(e.Type || "walk").toLowerCase();
                if (type !== "walk" && type !== "teleport") continue;
                this.edges.get(e.From).push({ to: e.To, type, npc: e.Npc || null, dest: e.Dest ?? null, line: Array.isArray(e.Line) ? e.Line : [] });
                edgeCount++;
            }
            if (!this.nodes.size) throw new Error("Bölge JSON dosyalarında geçerli Nodes bulunamadı.");
            this.index = index; this.loaded = true;
            this.stats = { nodes: this.nodes.size, edges: edgeCount, regions: index.Regions.length };
            return this.stats;
        }
        world(coord) {
            const region = Number(coord.region) & 65535, x = Number(coord.x) / 10, y = Number(coord.y) / 10;
            if (region > 32767) return { X: x, Y: y, Height: Number(coord.z || 0) / 10 };
            const sx = region & 255, sy = (region >> 8) & 255;
            return { X: (sx - 135) * 192 + x, Y: (sy - 92) * 192 + y, Height: Number(coord.z || 0) / 10 };
        }
        closestPointOnNode(target, node) {
            const vertices = (node.Vertices || []).map(p => ({ X: Number(p.X), Y: Number(p.Y) }));
            if (vertices.length < 3) return { X: node.X, Y: node.Y, Height: node.Height };
            let inside = false;
            for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
                const a = vertices[i], b = vertices[j];
                if ((a.Y > target.Y) !== (b.Y > target.Y) && target.X < (b.X - a.X) * (target.Y - a.Y) / (b.Y - a.Y) + a.X) inside = !inside;
            }
            if (inside) return { X: target.X, Y: target.Y, Height: node.Height };
            let best = null, bestDistance = Infinity;
            for (let i = 0; i < vertices.length; i++) {
                const a = vertices[i], b = vertices[(i + 1) % vertices.length], dx = b.X - a.X, dy = b.Y - a.Y;
                const lengthSquared = dx * dx + dy * dy;
                const t = lengthSquared > 0 ? Math.max(0, Math.min(1, ((target.X - a.X) * dx + (target.Y - a.Y) * dy) / lengthSquared)) : 0;
                const point = { X: a.X + t * dx, Y: a.Y + t * dy, Height: node.Height };
                const d = Math.hypot(target.X - point.X, target.Y - point.Y);
                if (d < bestDistance) { bestDistance = d; best = point; }
            }
            return best;
        }
        // Birkaç hücrelik kopuk parçalara (süs, çatı vb.) nokta oturtma.
        isIsland(node) {
            const seen = new Set([node.id]), queue = [node.id];
            for (let i = 0; i < queue.length && seen.size < 30; i++)
                for (const e of this.edges.get(queue[i]) || []) if (!seen.has(e.to)) { seen.add(e.to); queue.push(e.to); }
            return seen.size < 30;
        }
        nearest(coord, options = {}) {
            const target = this.world(coord), region = Number(coord.region) & 65535, isDungeon = region > 32767;
            let candidateRegions = null;
            if (isDungeon) candidateRegions = new Set([region]);
            else {
                candidateRegions = new Set(); const sx = region & 255, sy = (region >> 8) & 255;
                for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
                    const x = sx + dx, y = sy + dz;
                    if (x >= 0 && x <= 255 && y >= 0 && y <= 127) candidateRegions.add((y << 8) | x);
                }
            }
            const allowIslands = options.allowIslands === true;
            const maxDistance = Number.isFinite(options.maxDistance) ? options.maxDistance : 30;
            let best = null, bestDistance = Infinity;
            for (const node of this.nodes.values()) {
                if (!candidateRegions.has(node.Region) || (node.Region > 32767) !== isDungeon) continue;
                const snapPoint = this.closestPointOnNode(target, node), d = horizontalDistance(target, snapPoint);
                if (d < bestDistance && (allowIslands || !this.isIsland(node))) { bestDistance = d; best = { ...node, _snapPoint: snapPoint }; }
            }
            if (!best || bestDistance > maxDistance) {
                const message = isDungeon ? "Dungeon bölgesinde seçilen noktanın " + maxDistance + " birim yakınında yürünebilir hücre yok." :
                    "Seçilen noktanın " + maxDistance + " birim yakınında yürünebilir NavMesh hücresi yok. Noktayı yolun/yürünebilir alanın üzerine seç.";
                throw new Error(message + (best ? " En yakın hücre uzaklığı: " + bestDistance.toFixed(1) : ""));
            }
            return best;
        }
        game(node) {
            const region = node.Region & 65535;
            if (region > 32767) return [node.X * 10, node.Y * 10, node.Height * 10, region];
            const sx = region & 255, sy = (region >> 8) & 255;
            return [(node.X - (sx - 135) * 192) * 10, (node.Y - (sy - 92) * 192) * 10, node.Height * 10, region];
        }
        gamePoint(point, region, height) {
            const rid = Number(region) & 65535;
            if (rid > 32767) return [point.X * 10, point.Y * 10, Number(height || 0) * 10, rid];
            const sx = rid & 255, sy = (rid >> 8) & 255;
            return [(point.X - (sx - 135) * 192) * 10, (point.Y - (sy - 92) * 192) * 10, Number(height || 0) * 10, rid];
        }
        // Yürüyerek birbirine bağlı alanları bir kez numaralandır.
        areas() {
            if (this.areaOf && this.areaCount === this.nodes.size) return this.areaOf;
            const parent = new Map();
            const find = id => {
                let root = id; while (parent.has(root)) root = parent.get(root);
                while (id !== root) { const next = parent.get(id); parent.set(id, root); id = next; }
                return root;
            };
            for (const [from, list] of this.edges) for (const e of list) {
                if (e.type !== "walk") continue;
                const a = find(from), b = find(e.to); if (a !== b) parent.set(a, b);
            }
            this.areaCount = this.nodes.size; return this.areaOf = find;
        }
        // Her ışınlanma: hangi hücreden binilir, hangi hücreye inilir.
        portals() {
            // Walk kenarı her veri setinde aynı yönde yazılmayabilir.
            // Teleport kapısının hem giden hem gelen walk komşularını tara.
            const incoming = new Map();
            for (const [from, list] of this.edges) for (const edge of list) {
                if (edge.type !== "walk") continue;
                if (!incoming.has(edge.to)) incoming.set(edge.to, []);
                incoming.get(edge.to).push(from);
            }
            const beside = gate => {
                const ids = new Set();
                for (const edge of this.edges.get(gate.id) || [])
                    if (edge.type === "walk") ids.add(edge.to);
                for (const id of incoming.get(gate.id) || []) ids.add(id);

                // Bir teleport kapısının birden fazla yürünebilir hücre komşusu
                // olabilir. Yalnızca en yakını seçmek, o hücre küçük/ayrık bir
                // parçadaysa tüm teleport bağlantısını koparabiliyor.
                const cells = [];
                for (const id of ids) {
                    const cell = this.nodes.get(id);
                    if (!cell || !Array.isArray(cell.Vertices) || cell.Vertices.length < 3) continue;
                    const p = this.closestPointOnNode(gate, cell);
                    const d = Math.hypot(gate.X - p.X, gate.Y - p.Y);
                    cells.push({ cell, X: p.X, Y: p.Y, Height: cell.Height, Region: cell.Region, distance: d });
                }
                cells.sort((a, b) => a.distance - b.distance);
                return cells;
            };
            const result = [];
            const added = new Set();
            const addPortal = (a, b, gate, edge) => {
                if (!a || !b || a.cell.id === b.cell.id) return;
                const key = a.cell.id + ">" + b.cell.id;
                if (added.has(key)) return;
                added.add(key);
                result.push({ a, b, gate, edge });
            };

            for (const [from, list] of this.edges) for (const edge of list) {
                if (edge.type !== "teleport") continue;
                const gate = this.nodes.get(from), exit = this.nodes.get(edge.to);
                if (!gate || !exit) continue;
                const starts = beside(gate), ends = beside(exit);
                if (!starts.length || !ends.length) continue;

                // Öncelik daima kapıya en yakın yürünebilir hücredir.
                // Uzak komşuları çapraz bağlamak rota grafiğini gereksiz büyütür
                // ve yakınlık ilkesini bozar.
                const a = starts[0], b = ends[0];
                addPortal(a, b, gate, edge);
                addPortal(b, a, exit, { ...edge, to: from, reverse: true });
            }
            return result;
        }
        // Dijkstra: yürüme maliyeti kuş uçuşu tahmin edilir, yalnız bağlı alan içinde.
        plan(from, to, portals, banned) {
            const area = this.areas(), same = (p, q) => area(p.cell.id) === area(q.cell.id);
            const walk = (p, q) => Math.hypot(p.X - q.X, p.Y - q.Y);
            const queue = new MinHeap(), best = new Map([[from, 0]]), previous = new Map();
            queue.push({ at: from, cost: 0 });
            const relax = (at, next, cost, leg) => {
                if (banned.has(at.cell.id + ">" + next.cell.id) && !leg.portal) return;
                if (cost >= (best.get(next) ?? Infinity)) return;
                best.set(next, cost); previous.set(next, { at, leg }); queue.push({ at: next, cost });
            };
            while (queue.size) {
                const { at, cost } = queue.pop(); if (cost !== best.get(at)) continue;
                if (at === to) {
                    const legs = []; for (let n = to; n !== from; n = previous.get(n).at)
                        legs.push({ from: previous.get(n).at, to: n, ...previous.get(n).leg });
                    return legs.reverse();
                }
                if (same(at, to)) relax(at, to, cost + walk(at, to), {});
                for (const portal of portals) {
                    if (at === portal.a) relax(at, portal.b, cost + 120, { portal });
                    else if (same(at, portal.a)) relax(at, portal.a, cost + walk(at, portal.a), {});
                }
            }
            return null;
        }
        // Media.pk2 JSON verisini rota motoruna bağla. ID'ler group + id
        // anahtarıyla eşleştirilir; teleportbuilding adları teleports.json'a
        // parser tarafından objectCode üzerinden zaten eklenmiştir.
        setMediaData(data) {
            if (!data || !Array.isArray(data.npcpositions) ||
                !Array.isArray(data.teleports) || !Array.isArray(data.teleportlinks) ||
                !Array.isArray(data.teleportbuildings))
                throw new Error("Media.pk2 JSON veri kümesi eksik veya geçersiz.");
            this.mediaData = data;
            // npcpos ID'leri TextData_Object ID'si değildir; yalnızca konum
            // kaydı olarak indekslenir. İsim eşleştirmesi yapılmaz.
            this.npcPositions = new Map(data.npcpositions.map(item => [Number(item.id), item]));
            this.teleportBuildings = new Map(data.teleportbuildings.map(item => [Number(item.id), item]));
            this.stats.npcPositions = data.npcpositions.length;
            this.stats.teleports = data.teleports.length;
            this.stats.teleportLinks = data.teleportlinks.length;
            return {
                npcPositions: data.npcpositions.length,
                teleports: data.teleports.length,
                teleportLinks: data.teleportlinks.length,
                teleportBuildings: data.teleportbuildings.length
            };
        }
        // npcpos.txt kimliğinden ham NPC konum kaydını döndürür.
        // Kaynak tabloda isim bulunmadığı için burada isim tahmin edilmez.
        getNpcPosition(positionId) {
            return this.npcPositions ? (this.npcPositions.get(Number(positionId)) || null) : null;
        }
        // Öncelikle Media.pk2 teleportdata + teleportlink verisini kullan.
        // Eski xSROMap NPC/TP listeleri yalnız Media JSON yüklenememişse yedektir.
        externalTeleportLinks() {
            if (this.mediaData) {
                const links = new Map(), snapped = new Map();
                const cityNames = new Set([
                    "hotan", "donwhang", "jangan", "samarkand", "constantinople",
                    "alexandria", "alexandria north", "alexandria south",
                    "alexandria (north)", "alexandria (south)"
                ]);
                const isCity = name => cityNames.has(String(name || "").trim().toLowerCase());
                // Kapıların gerçek kimliği isim değil group + id'dir.
                // Aynı isimli veya aynı koordinattaki kapılar ayrı kayıt olarak tutulur.
                const pointsById = new Map();
                const stats = this.mediaTeleportStats = {
                    sourceLinks: this.mediaData.teleportlinks.length,
                    validPoints: 0, invalidPlaceholderPoints: 0,
                    snapFailed: 0, sameCell: 0, connected: 0, unresolvedNames: 0
                };
                const pointKey = (group, id) => Number(group) + ":" + Number(id);
                for (const point of this.mediaData.teleports) {
                    const building = this.teleportBuildings.get(Number(point.objectId));
                    const name = point.name || (building && (building.objectName || building.name)) ||
                        point.code || point.objectCode || null;
                    const resolved = { ...point, resolvedName: name };
                    const region = Number(point.region) & 65535;
                    const x = Number(point.x), y = Number(point.y || 0), z = Number(point.z);
                    if (!Number.isFinite(Number(point.region)) ||
                        !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
                    if (region > 32767 && Math.abs(x) < 0.001 &&
                        Math.abs(y) < 0.001 && Math.abs(z) < 0.001) {
                        stats.invalidPlaceholderPoints++;
                        continue;
                    }
                    pointsById.set(pointKey(point.group, point.id), resolved);
                    stats.validPoints++;
                }
                const snap = point => {
                    const key = [point.x, point.y, point.z || 0, Number(point.region) & 65535].join("|");
                    if (snapped.has(key)) return snapped.get(key);
                    try {
                        // Media.pk2: X/Z harita düzlemi, Y yükseklik.
                        const cell = this.nearest({
                            x: Number(point.x), y: Number(point.z || 0),
                            z: Number(point.y || 0), region: Number(point.region) & 65535
                        }, { allowIslands: true, maxDistance: 60 });
                        const result = {
                            cell, X: cell._snapPoint.X, Y: cell._snapPoint.Y,
                            Height: cell.Height, Region: cell.Region
                        };
                        snapped.set(key, result);
                        return result;
                    } catch (_) {
                        stats.snapFailed++;
                        snapped.set(key, null);
                        return null;
                    }
                };
                const added = new Set();
                for (const link of this.mediaData.teleportlinks) {
                    // teleportlinks.json yönlü ilişkiyi sourceId -> targetId olarak tanımlar.
                    // İsimler yalnızca ekranda gösterilecek etikettir; eşleştirmede kullanılmaz.
                    const source = pointsById.get(pointKey(link.group, link.sourceId));
                    const target = pointsById.get(pointKey(link.group, link.targetId));
                    if (!source || !target) { stats.unresolvedNames++; continue; }
                    const from = snap(source), to = snap(target);
                    if (!from || !to) continue;
                    if (from.cell.id === to.cell.id) { stats.sameCell++; continue; }
                    const identity = pointKey(link.group, link.sourceId) + ">" +
                        pointKey(link.group, link.targetId);
                    if (added.has(identity)) continue;
                    added.add(identity);
                    if (!links.has(from.cell.id)) links.set(from.cell.id, []);
                    links.get(from.cell.id).push({
                        id: to.cell.id,
                        edge: {
                            type: "teleport",
                            npc: source.resolvedName,
                            dest: target.resolvedName,
                            sourceTeleportId: source.id,
                            targetTeleportId: target.id,
                            group: link.group
                        }
                    });
                    stats.connected++;

                    // Şehir bağlantıları iki yönde kullanılabilir. NPC/dungeon
                    // teleportları ise teleportlinks.json içindeki yönü korur.
                    if (isCity(target.resolvedName)) {
                        if (!links.has(to.cell.id)) links.set(to.cell.id, []);
                        const reverseList = links.get(to.cell.id);
                        if (!reverseList.some(item =>
                            item.id === from.cell.id &&
                            item.edge.sourceTeleportId === target.id &&
                            item.edge.targetTeleportId === source.id &&
                            item.edge.group === link.group)) {
                            reverseList.push({
                                id: from.cell.id,
                                edge: {
                                    type: "teleport",
                                    npc: target.resolvedName,
                                    dest: source.resolvedName,
                                    sourceTeleportId: target.id,
                                    targetTeleportId: source.id,
                                    group: link.group,
                                    reverse: true
                                }
                            });
                            stats.connected++;
                        }
                    }
                }
                return links;
            }

            const links = new Map(), snapped = new Map();
            const cityNames = new Set([
                "hotan", "donwhang", "jangan", "samarkand", "constantinople",
                "alexandria (north)", "alexandria (south)"
            ]);
            const isCity = name => cityNames.has(String(name || "").trim().toLowerCase());
            const snap = point => {
                if (!point || !Number.isFinite(Number(point.region))) return null;
                const region = Number(point.region) & 65535;
                if (region > 32767 && Math.abs(Number(point.x) || 0) < 0.001 &&
                    Math.abs(Number(point.y) || 0) < 0.001 && Math.abs(Number(point.z) || 0) < 0.001) return null;
                const key = [point.x, point.y, point.z || 0, region].join("|");
                if (snapped.has(key)) return snapped.get(key);
                try {
                    const cell = this.nearest({ x: Number(point.x), y: Number(point.y), z: Number(point.z || 0), region });
                    const result = { cell, X: cell._snapPoint.X, Y: cell._snapPoint.Y, Height: cell.Height, Region: cell.Region };
                    snapped.set(key, result);
                    return result;
                } catch (_) {
                    snapped.set(key, null);
                    return null;
                }
            };
            const addLink = (from, to, npc, dest, reverse) => {
                if (!from || !to || from.cell.id === to.cell.id) return;
                if (!links.has(from.cell.id)) links.set(from.cell.id, []);
                const list = links.get(from.cell.id);
                if (list.some(item => item.id === to.cell.id && item.edge.npc === npc && item.edge.dest === dest)) return;
                list.push({
                    id: to.cell.id,
                    edge: { type: "teleport", npc: npc || null, dest: dest || null, ...(reverse ? { reverse: true } : {}) }
                });
            };
            const add = (source, allowCityReverse) => {
                if (!source || !Array.isArray(source.teleport)) return;
                for (const target of source.teleport) {
                    const from = snap(source), to = snap(target);
                    if (!from || !to) continue;
                    addLink(from, to, source.name, target.name, false);
                    if (allowCityReverse && isCity(target.name))
                        addLink(to, from, target.name, source.name, true);
                }
            };
            const mediaPoints = global.MediaNavData && global.MediaNavData.teleportNPCs;
            if (Array.isArray(mediaPoints) && mediaPoints.length) {
                for (const point of mediaPoints) add(point, false);
            } else {
                for (const npc of (global.NPCs || [])) add(npc, false);
                for (const tp of (global.TPs || [])) {
                    const isDimensionalGate = String(tp.name || "").trim().toLowerCase().startsWith("dimensional gate");
                    add(tp, isDimensionalGate);
                }
            }
            return links;
        }
        // Rota doğrudan NavMesh hücre bağlantılarından çıkarılır.
        // Oyun verisindeki teleport kenarları zaten gerçek giriş/çıkış noktalarını belirtir;
        // ayrıca 1 birimlik dünya ızgarasında yüzbinlerce ara durum aramayız.
        findPath(startCoord, endCoord, progress) {
            if (!this.loaded) throw new Error("Önce NavMesh klasörünü yükleyin.");
            const place = coord => {
                const cell = this.nearest(coord), p = cell._snapPoint;
                return { cell, X: p.X, Y: p.Y, Height: cell.Height, Region: cell.Region, coord };
            };
            const from = place(startCoord), to = place(endCoord);
            const incoming = new Map();
            for (const [id, list] of this.edges) for (const edge of list) {
                if (edge.type !== "walk") continue;
                if (!incoming.has(edge.to)) incoming.set(edge.to, []);
                incoming.get(edge.to).push(id);
            }
            // NavMesh dosyasındaki teleport kapılarını, kapıya komşu yürünebilir
            // hücreler üzerinden birbirine bağla. Bu bağlantılar özellikle Qin-Shi
            // gibi aynı bölge içindeki kat/alan geçişlerinde gereklidir.
            const navPortals = new Map();
            for (const portal of this.portals()) {
                const id = portal.a.cell.id;
                if (!navPortals.has(id)) navPortals.set(id, []);
                navPortals.get(id).push({
                    id: portal.b.cell.id,
                    edge: {
                        type: "teleport",
                        npc: portal.edge.npc || portal.gate.name || null,
                        dest: portal.edge.dest ?? null
                    }
                });
            }
            // xSROMap NPC/TP kayıtlarından gelen gerçek oyun teleportları da eklenir.
            const teleportLinks = this.externalTeleportLinks();
            const neighbors = id => {
                const result = [];
                for (const edge of this.edges.get(id) || [])
                    if (edge.type === "walk") result.push({ id: edge.to, edge });
                for (const from of incoming.get(id) || [])
                    result.push({ id: from, edge: { type: "walk" }, reverse: true });
                result.push(...(navPortals.get(id) || []));
                result.push(...(teleportLinks.get(id) || []));
                return result;
            };
            const center = node => ({ X: node.X, Y: node.Y, Height: node.Height });
            const queue = new MinHeap(), costs = new Map([[from.cell.id, 0]]), previous = new Map();
            queue.push({ id: from.cell.id, cost: 0 });
            let examined = 0, found = false;
            while (queue.size) {
                const current = queue.pop();
                if (current.cost !== costs.get(current.id)) continue;
                if (current.id === to.cell.id) { found = true; break; }
                examined++;
                if (examined % 10000 === 0 && progress) progress(examined);
                const node = this.nodes.get(current.id);
                for (const item of neighbors(current.id)) {
                    const next = this.nodes.get(item.id);
                    if (!next) continue;
                    // Teleport maliyeti sabit; hangi kapıya yürüneceğini NavMesh mesafesi belirler.
                    const stepCost = item.edge.type === "teleport" ? 35 : distance(center(node), center(next));
                    const nextCost = current.cost + stepCost;
                    if (nextCost >= (costs.get(item.id) ?? Infinity)) continue;
                    costs.set(item.id, nextCost);
                    previous.set(item.id, { id: current.id, edge: item.edge, reverse: !!item.reverse });
                    queue.push({ id: item.id, cost: nextCost });
                }
            }
            if (!found)
                throw new Error("NavMesh bağlantılarında başlangıçtan hedefe yürüyüş/teleport zinciri bulunamadı. Başlangıç hücresi: " +
                    from.cell.id + " (Bölge " + from.cell.Region + "), hedef hücresi: " +
                    to.cell.id + " (Bölge " + to.cell.Region + "). İncelenen bağlantı: " + examined +
                    (this.mediaTeleportStats ? ". Media.pk2: " + this.mediaTeleportStats.connected + " teleport bağlantısı kuruldu, " +
                        this.mediaTeleportStats.snapFailed + " uç nokta NavMesh'e oturmadı, " +
                        this.mediaTeleportStats.invalidPlaceholderPoints + " boş (0,0,0) kayıt atlandı." : "") + ".");
            const chain = [];
            for (let id = to.cell.id; id !== from.cell.id;) {
                const step = previous.get(id);
                if (!step) throw new Error("Rota zinciri geriye doğru oluşturulamadı.");
                chain.push({ id, ...step });
                id = step.id;
            }
            chain.reverse();
            const points = [{
                coord: this.gamePoint(from, from.Region, from.Height),
                edge: null, kind: from.cell.Kind
            }];
            for (const item of chain) {
                const node = this.nodes.get(item.id);
                points.push({
                    coord: this.gamePoint(node, node.Region, node.Height),
                    edge: { type: item.edge.type, npc: item.edge.npc || null, dest: item.edge.dest ?? null },
                    kind: node.Kind
                });
            }
            // Son noktayı hedefin hücre içindeki gerçek eşleşme konumuna taşı.
            points[points.length - 1].coord = this.gamePoint(to, to.Region, to.Height);
            return {
                points, examined, cost: costs.get(to.cell.id),
                startNode: from.cell.id, goalNode: to.cell.id,
                snapStart: horizontalDistance(this.world(startCoord), from),
                snapEnd: horizontalDistance(this.world(endCoord), to)
            };
        }
        // Izgara üzerinde A*: her adım yürünebilir hücrenin içinde kalmalı ve duvar çizgisini kesmemeli.
        // Hücre kimliği de durumda tutulur; böylece köprü ile altındaki zemin karışmaz.
        walkPath(startCoord, endCoord, progress, startCell, goalCell) {
            if (!this.loaded) throw new Error("Önce NavMesh klasörünü yükleyin.");
            const STEP = 1.0, CLEARANCE = 0.5, LIMIT = 1500000, KEEP = 4;
            const selectedStart = this.world(startCoord), selectedEnd = this.world(endCoord);
            // Planlayıcının seçtiği hücreleri koru; portal koordinatlarını tekrar
            // global nearest() ile başka bir zemine/katmana yapıştırma.
            const start = startCell || this.nearest(startCoord), goal = goalCell || this.nearest(endCoord);
            const startPoint = startCell ? this.closestPointOnNode(selectedStart, startCell) : start._snapPoint;
            const goalPoint = goalCell ? this.closestPointOnNode(selectedEnd, goalCell) : goal._snapPoint;
            const hasShape = n => n.Vertices && n.Vertices.length >= 3;
            const contains = (n, p) => {
                const v = n.Vertices; let inside = false;
                for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
                    const a = v[i], b = v[j];
                    if (segmentDistance(p, a, b) < 0.05) return true;
                    if ((a.Y > p.Y) !== (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) inside = !inside;
                }
                return inside;
            };
            const segmentDistance = (p, a, b) => {
                const dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy;
                const t = l > 0 ? Math.max(0, Math.min(1, ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l)) : 0;
                return Math.hypot(p.X - a.X - t * dx, p.Y - a.Y - t * dy);
            };
            const orient = (a, b, c) => (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
            const blocked = (p, q, n) => {
                for (const w of n.Blockers || []) {
                    const a = w.Start, b = w.End; if (!a || !b) continue;
                    const d = segmentDistance(q, a, b);
                    if (d < CLEARANCE && d < segmentDistance(p, a, b) - 1e-6) return true;
                    if (orient(p, q, a) * orient(p, q, b) <= 0 && orient(a, b, p) * orient(a, b, q) < 0) return true;
                }
                return false;
            };
            // Walk kenarları dosyada tek yönlü yazılmış olabilir. Alan hesabı
            // bağlantıyı çift yönlü kabul ettiği için A* da iki yönü izlemeli.
            const walkIncoming = new Map();
            for (const [from, list] of this.edges) for (const edge of list) {
                if (edge.type !== "walk") continue;
                if (!walkIncoming.has(edge.to)) walkIncoming.set(edge.to, []);
                walkIncoming.get(edge.to).push(from);
            }
            const walkNeighbors = id => {
                const ids = new Set();
                for (const edge of this.edges.get(id) || []) if (edge.type === "walk") ids.add(edge.to);
                for (const from of walkIncoming.get(id) || []) ids.add(from);
                return ids;
            };
            // p'den q'ya tek adım: q'yu içeren, bağlantılarla ulaşılabilen hücreyi döndürür.
            const step = (node, p, q) => {
                if (blocked(p, q, node)) return null;
                if (contains(node, q)) return node;
                const seen = new Set([node.id]); let layer = [node];
                for (let depth = 0; depth < 12; depth++) {
                    const next = [];
                    for (const n of layer) for (const id of walkNeighbors(n.id)) {
                        const m = this.nodes.get(id);
                        if (!m || seen.has(m.id) || !hasShape(m)) continue;
                        seen.add(m.id); if (blocked(p, q, m)) continue;
                        if (contains(m, q)) return m; next.push(m);
                    }
                    layer = next;
                }
                return null;
            };
            // Engele/kıyıya yakınlık cezası. Yasak değil: dar yerden yine geçilebilir.
            const DIRS = [[1,0],[.7,.7],[0,1],[-.7,.7],[-1,0],[-.7,-.7],[0,-1],[.7,-.7]], cache = new Map();
            const penalty = (node, p) => {
                const key = node.id + "|" + p.X.toFixed(1) + "|" + p.Y.toFixed(1);
                let value = cache.get(key); if (value !== undefined) return value;
                value = 0;
                for (const [r, weight] of [[KEEP / 2, 4], [KEEP, 1.5]]) {
                    if (DIRS.some(([x, y]) => !step(node, p, { X: p.X + x * r, Y: p.Y + y * r }))) { value = weight; break; }
                }
                cache.set(key, value); return value;
            };
            const queue = new MinHeap(), states = new Map(), closed = new Set();
            const heuristic = p => Math.hypot(p.X - goalPoint.X, p.Y - goalPoint.Y);
            const add = (node, p, cost, previous, teleport) => {
                const key = node.id + "|" + p.X.toFixed(2) + "|" + p.Y.toFixed(2), old = states.get(key);
                if (closed.has(key) || (old && old.cost <= cost)) return;
                states.set(key, { key, node, p, cost, previous, teleport });
                queue.push({ key, cost: cost + heuristic(p), real: cost });
            };
            add(start, startPoint, 0, null, null);
            let examined = 0, end = null;
            while (queue.size && examined < LIMIT) {
                const item = queue.pop(), s = states.get(item.key);
                if (closed.has(s.key) || item.real !== s.cost) continue;
                closed.add(s.key); if (++examined % 100000 === 0 && progress) progress(examined);
                if (heuristic(s.p) <= STEP * 1.5 && step(s.node, s.p, goalPoint)?.id === goal.id) {
                    end = { node: goal, p: goalPoint, previous: s, cost: s.cost + heuristic(s.p) }; break;
                }
                for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
                    if (!dx && !dy) continue;
                    const q = { X: Math.round(s.p.X / STEP + dx) * STEP, Y: Math.round(s.p.Y / STEP + dy) * STEP };
                    const node = step(s.node, s.p, q);
                    if (node) add(node, q, s.cost + Math.hypot(q.X - s.p.X, q.Y - s.p.Y) * (1 + penalty(node, q)), s, null);
                }
            }
            if (!end) throw new Error("Duvarlardan geçmeyen bir yol bulunamadı.");
            const raw = []; for (let s = end; s; s = s.previous) raw.push(s); raw.reverse();
            const clear = (a, b, worst) => {
                const length = Math.hypot(b.p.X - a.p.X, b.p.Y - a.p.Y), count = Math.max(1, Math.ceil(length / (STEP / 2)));
                let node = a.node, p = a.p;
                for (let i = 1; i <= count && node; i++) {
                    const q = { X: a.p.X + (b.p.X - a.p.X) * i / count, Y: a.p.Y + (b.p.Y - a.p.Y) * i / count };
                    node = step(node, p, q);
                    // Kısayol, ızgaranın bulduğu yoldan engele daha çok yaklaşmasın.
                    if (node && i < count && penalty(node, q) > worst) return false;
                    p = q;
                }
                return !!node && node.id === b.node.id;
            };
            const point = (s, edge) => ({ coord: this.gamePoint(s.p, s.node.Region, s.node.Height), edge, kind: s.node.Kind });
            const points = [point(raw[0], null)]; let anchor = 0;
            while (anchor < raw.length - 1) {
                let next = anchor + 1;
                for (let i = anchor + 2; i < raw.length && i <= anchor + 80; i++) {
                    let worst = 0; for (let k = anchor; k <= i; k++) worst = Math.max(worst, penalty(raw[k].node, raw[k].p));
                    if (clear(raw[anchor], raw[i], worst)) next = i;
                }
                points.push(point(raw[next], { type: "walk" })); anchor = next;
            }
            return {
                points, examined, cost: end.cost, startNode: start.id, goalNode: goal.id,
                snapStart: distance(selectedStart, { ...startPoint, Height: start.Height }),
                snapEnd: distance(selectedEnd, { ...goalPoint, Height: goal.Height })
            };
        }
    }
    global.SilkroadNavMesh = SilkroadNavMesh;
})(window);