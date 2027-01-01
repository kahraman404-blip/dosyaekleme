/* Region-aware Silkroad NavMesh graph reader and Dijkstra route search. */
(function (global) {
    "use strict";

    class MinHeap {
        constructor() { this.items = []; }
        push(item) {
            const a = this.items;
            a.push(item);
            let i = a.length - 1;
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (a[p].cost <= item.cost) break;
                a[i] = a[p];
                i = p;
            }
            a[i] = item;
        }
        pop() {
            const a = this.items;
            if (!a.length) return null;
            const root = a[0], last = a.pop();
            if (a.length) {
                let i = 0;
                while (true) {
                    let child = i * 2 + 1;
                    if (child >= a.length) break;
                    if (child + 1 < a.length && a[child + 1].cost < a[child].cost) child++;
                    if (a[child].cost >= last.cost) break;
                    a[i] = a[child];
                    i = child;
                }
                a[i] = last;
            }
            return root;
        }
        get size() { return this.items.length; }
    }

    const distance = (a, b) => Math.hypot(
        a.X - b.X,
        a.Y - b.Y,
        (a.Height - b.Height) * 0.35
    );

    class SilkroadNavMesh {
        constructor() {
            this.nodes = new Map();
            this.edges = new Map();
            this.loaded = false;
            this.index = null;
            this.stats = { nodes: 0, edges: 0, regions: 0 };
        }

        async loadFiles(fileList, progress) {
            const files = Array.from(fileList || []);
            const indexFile = files.find(f => f.name.toLowerCase() === "index.json");
            if (!indexFile) throw new Error("Seçilen klasörde Index.json bulunamadı.");

            const index = JSON.parse(await indexFile.text());
            if (!Array.isArray(index.Regions))
                throw new Error("Index.json Regions listesi içermiyor; NavMesh Retici v2 çıktısı gerekli.");

            const byName = new Map(files.map(f => [f.name.toLowerCase(), f]));
            const edgeGroups = [];
            this.nodes.clear();
            this.edges.clear();

            for (let i = 0; i < index.Regions.length; i++) {
                const region = Number(index.Regions[i]);
                const file = byName.get(region + ".json");
                if (!file) throw new Error("Regions klasöründe " + region + ".json bulunamadı.");

                const data = JSON.parse(await file.text());
                for (const [id, n] of Object.entries(data.Nodes || {})) {
                    const node = {
                        id,
                        Region: Number(n.Region ?? region),
                        X: Number(n.X),
                        Y: Number(n.Y),
                        Height: Number(n.Height || 0),
                        Kind: n.Kind || "terrain",
                        Shape: n.Shape || "point",
                        Vertices: Array.isArray(n.Vertices) ? n.Vertices : [],
                        Blockers: Array.isArray(n.Blockers) ? n.Blockers : []
                    };
                    if (!Number.isFinite(node.X) || !Number.isFinite(node.Y) ||
                        !Number.isFinite(node.Height)) continue;
                    this.nodes.set(id, node);
                    this.edges.set(id, []);
                }
                edgeGroups.push(data.Edges || {});
                if (progress) progress(i + 1, index.Regions.length, region);
            }

            let edgeCount = 0;
            for (const group of edgeGroups) {
                for (const e of Object.values(group)) {
                    if (!e || !this.nodes.has(e.From) || !this.nodes.has(e.To)) continue;
                    const type = String(e.Type || "walk").toLowerCase();
                    if (type !== "walk" && type !== "teleport") continue;
                    this.edges.get(e.From).push({
                        to: e.To,
                        type,
                        npc: e.Npc || null,
                        dest: e.Dest ?? null,
                        line: Array.isArray(e.Line) ? e.Line : []
                    });
                    edgeCount++;
                }
            }

            if (!this.nodes.size) throw new Error("Bölge JSON dosyalarında geçerli Nodes bulunamadı.");
            this.index = index;
            this.loaded = true;
            this.stats = { nodes: this.nodes.size, edges: edgeCount, regions: index.Regions.length };
            return this.stats;
        }

        world(coord) {
            const region = Number(coord.region) & 65535;
            const x = Number(coord.x) / 10;
            const y = Number(coord.y) / 10;
            if (region > 32767) return { X: x, Y: y, Height: Number(coord.z || 0) / 10 };

            const sx = region & 255;
            const sy = (region >> 8) & 255;
            return {
                X: (sx - 135) * 192 + x,
                Y: (sy - 92) * 192 + y,
                Height: Number(coord.z || 0) / 10
            };
        }

        closestPointOnNode(target, node) {
            const vertices = (node.Vertices || []).map(p => ({ X: Number(p.X), Y: Number(p.Y) }));
            if (vertices.length < 3)
                return { X: node.X, Y: node.Y, Height: node.Height };

            let inside = false;
            for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
                const a = vertices[i], b = vertices[j];
                if ((a.Y > target.Y) !== (b.Y > target.Y) &&
                    target.X < (b.X - a.X) * (target.Y - a.Y) / (b.Y - a.Y) + a.X)
                    inside = !inside;
            }
            if (inside)
                return { X: target.X, Y: target.Y, Height: node.Height };

            let best = null, bestDistance = Infinity;
            for (let i = 0; i < vertices.length; i++) {
                const a = vertices[i], b = vertices[(i + 1) % vertices.length];
                const dx = b.X - a.X, dy = b.Y - a.Y;
                const lengthSquared = dx * dx + dy * dy;
                const t = lengthSquared > 0
                    ? Math.max(0, Math.min(1, ((target.X - a.X) * dx + (target.Y - a.Y) * dy) / lengthSquared))
                    : 0;
                const point = { X: a.X + t * dx, Y: a.Y + t * dy, Height: node.Height };
                const d = Math.hypot(target.X - point.X, target.Y - point.Y);
                if (d < bestDistance) {
                    bestDistance = d;
                    best = point;
                }
            }
            return best;
        }

        // Birkaç hücrelik kopuk parçalara (süs, çatı vb.) nokta oturtma.
        isIsland(node) {
            const seen = new Set([node.id]), queue = [node.id];
            for (let i = 0; i < queue.length && seen.size < 30; i++)
                for (const e of this.edges.get(queue[i]) || [])
                    if (!seen.has(e.to)) { seen.add(e.to); queue.push(e.to); }
            return seen.size < 30;
        }

        nearest(coord) {
            const target = this.world(coord);
            const region = Number(coord.region) & 65535;
            const isDungeon = region > 32767;
            let candidateRegions = null;

            if (isDungeon) {
                candidateRegions = new Set([region]);
            } else {
                candidateRegions = new Set();
                const sx = region & 255;
                const sy = (region >> 8) & 255;
                for (let dz = -1; dz <= 1; dz++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const x = sx + dx, y = sy + dz;
                        if (x >= 0 && x <= 255 && y >= 0 && y <= 127)
                            candidateRegions.add((y << 8) | x);
                    }
                }
            }

            let best = null, bestDistance = Infinity;
            for (const node of this.nodes.values()) {
                if (!candidateRegions.has(node.Region)) continue;
                if ((node.Region > 32767) !== isDungeon) continue;
                const snapPoint = this.closestPointOnNode(target, node);
                const d = distance(target, { ...snapPoint, Height: node.Height });
                if (d < bestDistance && !this.isIsland(node)) {
                    bestDistance = d;
                    best = { ...node, _snapPoint: snapPoint };
                }
            }

            if (!best || bestDistance > 30) {
                const message = isDungeon
                    ? "Dungeon bölgesinde seçilen noktanın 30 birim yakınında yürünebilir hücre yok."
                    : "Seçilen noktanın 30 birim yakınında yürünebilir NavMesh hücresi yok. Noktayı yolun/yürünebilir alanın üzerine seç.";
                throw new Error(message + (best ? " En yakın hücre uzaklığı: " + bestDistance.toFixed(1) : ""));
            }
            return best;
        }

        game(node) {
            const region = node.Region & 65535;
            if (region > 32767)
                return [node.X * 10, node.Y * 10, node.Height * 10, region];

            const sx = region & 255;
            const sy = (region >> 8) & 255;
            return [
                (node.X - (sx - 135) * 192) * 10,
                (node.Y - (sy - 92) * 192) * 10,
                node.Height * 10,
                region
            ];
        }

        gamePoint(point, region, height) {
            const rid = Number(region) & 65535;
            if (rid > 32767)
                return [point.X * 10, point.Y * 10, Number(height || 0) * 10, rid];

            const sx = rid & 255;
            const sy = (rid >> 8) & 255;
            return [
                (point.X - (sx - 135) * 192) * 10,
                (point.Y - (sy - 92) * 192) * 10,
                Number(height || 0) * 10,
                rid
            ];
        }

        // Yürüyerek birbirine bağlı alanları bir kez numaralandır.
        areas() {
            if (this.areaOf && this.areaCount === this.nodes.size) return this.areaOf;
            const parent = new Map();
            const find = id => {
                let root = id;
                while (parent.has(root)) root = parent.get(root);
                while (id !== root) { const next = parent.get(id); parent.set(id, root); id = next; }
                return root;
            };
            for (const [from, list] of this.edges)
                for (const e of list) {
                    if (e.type !== "walk") continue;
                    const a = find(from), b = find(e.to);
                    if (a !== b) parent.set(a, b);
                }
            this.areaCount = this.nodes.size;
            return this.areaOf = find;
        }

        // Her ışınlanma: hangi hücreden binilir, hangi hücreye inilir.
        portals() {
            const beside = gate => {
                for (const e of this.edges.get(gate.id) || []) {
                    const cell = this.nodes.get(e.to);
                    if (e.type === "walk" && cell && cell.Vertices.length >= 3) {
                        const p = this.closestPointOnNode(gate, cell);
                        return { cell, X: p.X, Y: p.Y, Height: cell.Height, Region: cell.Region };
                    }
                }
                return null;
            };
            const result = [];
            for (const [from, list] of this.edges)
                for (const edge of list) {
                    if (edge.type !== "teleport") continue;
                    const gate = this.nodes.get(from), exit = this.nodes.get(edge.to);
                    const a = gate && beside(gate), b = exit && beside(exit);
                    if (a && b) result.push({ a, b, gate, edge });
                }
            return result;
        }

        // Dijkstra: yürüme maliyeti kuş uçuşu tahmin edilir, yalnız bağlı alan içinde.
        plan(from, to, portals, banned) {
            const area = this.areas();
            const same = (p, q) => area(p.cell.id) === area(q.cell.id);
            const walk = (p, q) => Math.hypot(p.X - q.X, p.Y - q.Y);
            const queue = new MinHeap(), best = new Map([[from, 0]]), previous = new Map();
            queue.push({ at: from, cost: 0 });
            const relax = (at, next, cost, leg) => {
                if (banned.has(at.cell.id + ">" + next.cell.id) && !leg.portal) return;
                if (cost >= (best.get(next) ?? Infinity)) return;
                best.set(next, cost);
                previous.set(next, { at, leg });
                queue.push({ at: next, cost });
            };
            while (queue.size) {
                const { at, cost } = queue.pop();
                if (cost !== best.get(at)) continue;
                if (at === to) {
                    const legs = [];
                    for (let n = to; n !== from; n = previous.get(n).at)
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

        findPath(startCoord, endCoord, progress) {
            if (!this.loaded) throw new Error("Önce NavMesh klasörünü yükleyin.");

            const place = coord => {
                const cell = this.nearest(coord), p = cell._snapPoint;
                return { cell, X: p.X, Y: p.Y, Height: cell.Height, Region: cell.Region, coord };
            };
            const coordOf = p => {
                if (p.coord) return p.coord;
                const [x, y, z, region] = this.gamePoint(p, p.Region, p.Height);
                return { x, y, z, region };
            };
            const from = place(startCoord), to = place(endCoord), portals = this.portals();
            const banned = new Set();

            // Bir yürüme parçası çıkmazsa onu eleyip başka kapı dene.
            for (let attempt = 0; attempt < 6; attempt++) {
                const legs = this.plan(from, to, portals, banned);
                if (!legs) break;

                const points = [];
                let examined = 0, cost = 0, last = null, failed = null;
                for (const leg of legs) {
                    if (leg.portal) {
                        cost += 120;
                        const b = leg.portal.b;
                        points.push({
                            coord: this.gamePoint(b, b.Region, b.Height),
                            edge: leg.portal.edge,
                            kind: b.cell.Kind
                        });
                        continue;
                    }
                    try {
                        last = this.walkPath(coordOf(leg.from), coordOf(leg.to), progress);
                    } catch (error) {
                        failed = leg;
                        break;
                    }
                    examined += last.examined;
                    cost += last.cost;
                    points.push(...(points.length ? last.points.slice(1) : last.points));
                }
                if (!failed) {
                    return {
                        points, examined, cost,
                        startNode: from.cell.id,
                        goalNode: to.cell.id,
                        snapStart: distance(this.world(startCoord), from),
                        snapEnd: distance(this.world(endCoord), to)
                    };
                }
                banned.add(failed.from.cell.id + ">" + failed.to.cell.id);
            }
            throw new Error("Yürüyerek veya ışınlanarak bir yol bulunamadı.");
        }

        // Izgara üzerinde A*: her adım yürünebilir hücrenin içinde kalmalı ve duvar çizgisini kesmemeli.
        // Hücre kimliği de durumda tutulur; böylece köprü ile altındaki zemin karışmaz.
        walkPath(startCoord, endCoord, progress) {
            if (!this.loaded) throw new Error("Önce NavMesh klasörünü yükleyin.");

            const STEP = 1.0;        // dünya birimi (10 oyun birimi)
            const CLEARANCE = 0.5;   // duvardan uzak durma payı
            const LIMIT = 1500000;   // en fazla incelenecek durum
            const KEEP = 4;          // engellerden tercih edilen uzaklık (dünya birimi)

            const start = this.nearest(startCoord);
            const goal = this.nearest(endCoord);
            const selectedStart = this.world(startCoord);
            const selectedEnd = this.world(endCoord);
            const startPoint = { X: start._snapPoint.X, Y: start._snapPoint.Y };
            const goalPoint = { X: goal._snapPoint.X, Y: goal._snapPoint.Y };
            const hasShape = n => n.Vertices && n.Vertices.length >= 3;

            const contains = (n, p) => {
                const v = n.Vertices;
                let inside = false;
                for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
                    const a = v[i], b = v[j];
                    if (segmentDistance(p, a, b) < 0.05) return true;
                    if ((a.Y > p.Y) !== (b.Y > p.Y) &&
                        p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) inside = !inside;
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
                    const a = w.Start, b = w.End;
                    if (!a || !b) continue;
                    const d = segmentDistance(q, a, b);
                    if (d < CLEARANCE && d < segmentDistance(p, a, b) - 1e-6) return true;
                    if (orient(p, q, a) * orient(p, q, b) <= 0 && orient(a, b, p) * orient(a, b, q) < 0)
                        return true;
                }
                return false;
            };

            // p'den q'ya tek adım: q'yu içeren, bağlantılarla ulaşılabilen hücreyi döndürür.
            const step = (node, p, q) => {
                if (blocked(p, q, node)) return null;
                if (contains(node, q)) return node;
                const seen = new Set([node.id]);
                let layer = [node];
                for (let depth = 0; depth < 12; depth++) {
                    const next = [];
                    for (const n of layer) {
                        for (const e of this.edges.get(n.id) || []) {
                            const m = this.nodes.get(e.to);
                            if (e.type !== "walk" || !m || seen.has(m.id) || !hasShape(m)) continue;
                            seen.add(m.id);
                            if (blocked(p, q, m)) continue;
                            if (contains(m, q)) return m;
                            next.push(m);
                        }
                    }
                    layer = next;
                }
                return null;
            };

            // Engele/kıyıya yakınlık cezası. Yasak değil: dar yerden yine geçilebilir.
            const DIRS = [[1,0],[.7,.7],[0,1],[-.7,.7],[-1,0],[-.7,-.7],[0,-1],[.7,-.7]];
            const cache = new Map();
            const penalty = (node, p) => {
                const key = node.id + "|" + p.X.toFixed(1) + "|" + p.Y.toFixed(1);
                let value = cache.get(key);
                if (value !== undefined) return value;
                value = 0;
                for (const [r, weight] of [[KEEP / 2, 4], [KEEP, 1.5]]) {
                    if (DIRS.some(([x, y]) => !step(node, p, { X: p.X + x * r, Y: p.Y + y * r }))) {
                        value = weight;
                        break;
                    }
                }
                cache.set(key, value);
                return value;
            };

            const queue = new MinHeap();
            const states = new Map();
            const closed = new Set();
            const heuristic = p => Math.hypot(p.X - goalPoint.X, p.Y - goalPoint.Y);
            const add = (node, p, cost, previous, teleport) => {
                const key = node.id + "|" + p.X.toFixed(2) + "|" + p.Y.toFixed(2);
                const old = states.get(key);
                if (closed.has(key) || (old && old.cost <= cost)) return;
                states.set(key, { key, node, p, cost, previous, teleport });
                queue.push({ key, cost: cost + heuristic(p), real: cost });
            };

            add(start, startPoint, 0, null, null);
            let examined = 0, end = null;
            while (queue.size && examined < LIMIT) {
                const item = queue.pop();
                const s = states.get(item.key);
                if (closed.has(s.key) || item.real !== s.cost) continue;
                closed.add(s.key);
                if (++examined % 100000 === 0 && progress) progress(examined);

                if (heuristic(s.p) <= STEP * 1.5 && step(s.node, s.p, goalPoint)?.id === goal.id) {
                    end = { node: goal, p: goalPoint, previous: s, cost: s.cost + heuristic(s.p) };
                    break;
                }

                for (let dx = -1; dx <= 1; dx++) {
                    for (let dy = -1; dy <= 1; dy++) {
                        if (!dx && !dy) continue;
                        const q = { X: Math.round(s.p.X / STEP + dx) * STEP, Y: Math.round(s.p.Y / STEP + dy) * STEP };
                        const node = step(s.node, s.p, q);
                        if (node) add(node, q, s.cost + Math.hypot(q.X - s.p.X, q.Y - s.p.Y) * (1 + penalty(node, q)), s, null);
                    }
                }
            }

            if (!end)
                throw new Error("Duvarlardan geçmeyen bir yol bulunamadı.");

            const raw = [];
            for (let s = end; s; s = s.previous) raw.push(s);
            raw.reverse();

            const clear = (a, b, worst) => {
                const length = Math.hypot(b.p.X - a.p.X, b.p.Y - a.p.Y);
                const count = Math.max(1, Math.ceil(length / (STEP / 2)));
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

            const point = (s, edge) => ({
                coord: this.gamePoint(s.p, s.node.Region, s.node.Height), edge, kind: s.node.Kind
            });
            const points = [point(raw[0], null)];
            let anchor = 0;
            while (anchor < raw.length - 1) {
                let next = anchor + 1;
                for (let i = anchor + 2; i < raw.length && i <= anchor + 80; i++) {
                    let worst = 0;
                    for (let k = anchor; k <= i; k++)
                        worst = Math.max(worst, penalty(raw[k].node, raw[k].p));
                    if (clear(raw[anchor], raw[i], worst)) next = i;
                }
                points.push(point(raw[next], { type: "walk" }));
                anchor = next;
            }

            return {
                points,
                examined,
                cost: end.cost,
                startNode: start.id,
                goalNode: goal.id,
                snapStart: distance(selectedStart, { ...startPoint, Height: start.Height }),
                snapEnd: distance(selectedEnd, { ...goalPoint, Height: goal.Height })
            };
        }
    }

    global.SilkroadNavMesh = SilkroadNavMesh;
})(window);