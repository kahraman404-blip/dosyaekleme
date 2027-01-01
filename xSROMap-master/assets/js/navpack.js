/* Açılışta yalnızca indeksi, rota sırasında gereken bölgeleri indirir. */
(function (global) {
    "use strict";
    let header, root, picked, loadedKey = "";
    // files verilirse seçilen NavData klasöründen, verilmezse sunucudan okur.
    async function open(files, folder = "NavData/") {
        picked = files ? new Map(Array.from(files, f => [f.name.toLowerCase(), f])) : null;
        const response = picked ? picked.get("index.json") : await fetch(folder + "index.json", { cache: "no-cache" });
        if (!response || response.ok === false) throw new Error("index.json okunamadı.");
        const index = JSON.parse(await response.text());
        header = { links: index.links, regions: Object.fromEntries(index.Regions.map(id => [id, true])) };
        root = folder; loadedKey = "";
    }
    async function region(id) {
        let blob = picked && picked.get(id + ".json.gz");
        if (!picked) {
            const response = await fetch(root + "Regions/" + id + ".json.gz", { cache: "no-cache" });
            if (response.ok) blob = await response.blob();
        }
        if (!blob) throw new Error("Bölge dosyası bulunamadı: " + id + ".json.gz");
        const magic = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
        // Bazı sunucular .gz dosyasını kendisi açarak gönderir.
        if (magic[0] !== 0x1f || magic[1] !== 0x8b) return blob.text();
        return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text();
    }
    const around = r => {
        if (r > 32767) return [r];
        const out = [];
        for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) out.push(r + y * 256 + x);
        return out;
    };
    function select(a, b, rings) {
        const goals = new Set(around(b)), previous = new Map();
        const queue = around(a).filter(r => header.regions[r]);
        queue.forEach(r => previous.set(r, null));
        let hit;
        for (let i = 0; i < queue.length; i++) {
            if (goals.has(queue[i])) { hit = queue[i]; break; }
            for (const n of header.links[queue[i]] || [])
                if (!previous.has(n)) { previous.set(n, queue[i]); queue.push(n); }
        }
        const set = new Set([...around(a), ...around(b)]);
        for (let r = hit; r != null; r = previous.get(r)) set.add(r);
        for (let i = 0; i < rings; i++)
            for (const r of [...set]) for (const n of header.links[r] || []) set.add(n);
        return [...set].filter(r => header.regions[r]).sort((x, y) => x - y);
    }
    async function load(graph, ids, progress) {
        const key = ids.join();
        if (key === loadedKey) return null;
        const fake = (name, text) => ({ name, text });
        const list = [fake("index.json", async () => JSON.stringify({ Regions: ids }))];
        for (const id of ids) list.push(fake(id + ".json", () => region(id)));
        graph.areaOf = null; loadedKey = "";
        const result = await graph.loadFiles(list, progress);
        loadedKey = key;
        return result;
    }
    global.NavPack = { open, select, load, get active() { return !!header; }, close() { header = null; } };
})(window);
