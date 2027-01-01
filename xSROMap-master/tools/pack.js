// Kullanım: node --max-old-space-size=8192 tools/pack.js <NavMeshKlasoru> [MediaJsonKlasoru] [ciktiKlasoru]
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const [root, media, out = "NavData"] = process.argv.slice(2);
if (!root) throw new Error("NavMesh klasörü gerekli");
const files = new Map();
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    e.isDirectory() ? walk(p) : files.set(e.name.toLowerCase(), p);
} })(root);
const read = p => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const round = (k, v) => typeof v === "number" ? Math.round(v * 100) / 100 : v;
fs.mkdirSync(path.join(out, "Regions"), { recursive: true });
const regionOf = new Map(), cross = [], links = {};
const link = (a, b) => { if (a === b || a == null || b == null) return;
    (links[a] ||= new Set()).add(b); (links[b] ||= new Set()).add(a); };
let outBytes = 0, inBytes = 0;
const list = read(files.get("index.json")).Regions.map(Number);
list.forEach((id, i) => {
    const file = files.get(id + ".json");
    if (!file) throw new Error("Eksik bölge: " + id);
    inBytes += fs.statSync(file).size;
    const data = read(file), Nodes = {};
    for (const [key, n] of Object.entries(data.Nodes || {})) {
        const m = Nodes[key] = { X: n.X, Y: n.Y };
        for (const f of ["Height", "Kind", "Shape", "Vertices", "Blockers"])
            if (n[f] && n[f].length !== 0) m[f] = n[f];
        const r = Number(n.Region ?? id) & 65535;
        if (r !== id) m.Region = r;
        regionOf.set(key, id);
    }
    const Edges = Object.values(data.Edges || {}).filter(Boolean).map(e => {
        if (!Nodes[e.To]) cross.push([id, e.To]);
        if (!Nodes[e.From]) cross.push([id, e.From]);
        const m = { From: e.From, To: e.To };
        if (e.Type && e.Type.toLowerCase() !== "walk") m.Type = e.Type;
        if (e.Npc) m.Npc = e.Npc;
        if (e.Dest != null) m.Dest = e.Dest;
        return m;
    });
    const blob = zlib.gzipSync(JSON.stringify({ Nodes, Edges }, round), { level: 9 });
    fs.writeFileSync(path.join(out, "Regions", id + ".json.gz"), blob); outBytes += blob.length;
    process.stdout.write(`\r${i + 1}/${list.length}`);
});
for (const [r, node] of cross) link(r, regionOf.get(node));
if (media) {
    const key = (g, i) => g + ":" + i;
    const points = new Map(read(path.join(media, "teleports.json")).map(p => [key(p.group, p.id), Number(p.region) & 65535]));
    for (const l of read(path.join(media, "teleportlinks.json")))
        link(points.get(key(l.group, l.sourceId)), points.get(key(l.group, l.targetId)));
}
fs.writeFileSync(path.join(out, "index.json"),
    JSON.stringify({ Regions: list, links }, (k, v) => v instanceof Set ? [...v] : v));
console.log(`\n${(inBytes / 1e6).toFixed(1)} MB -> ${(outBytes / 1e6).toFixed(1)} MB : ${out}`);
