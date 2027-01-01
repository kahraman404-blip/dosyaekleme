/* Media.pk2 JSON datasets: current NPC/teleport metadata and directed links. */
(function (global) {
    "use strict";

    const BASE = "https://raw.githubusercontent.com/kahraman404-blip/navmesh-retici/main/MediaData/Json/";
    const read = async name => {
        const response = await fetch(BASE + name, { cache: "no-cache" });
        if (!response.ok) throw new Error(name + " yüklenemedi (HTTP " + response.status + ").");
        return response.json();
    };

    global.MediaNavDataReady = Promise.all([
        read("npcpositions.json"),
        read("teleports.json"),
        read("teleportlinks.json"),
        read("teleportbuildings.json")
    ]).then(([npcPositions, teleports, teleportLinks, buildings]) => {
        const buildingById = new Map(buildings.map(item => [Number(item.id), item]));
        const teleportByKey = new Map();
        for (const item of teleports) {
            const key = Number(item.group) + ":" + Number(item.id);
            const building = buildingById.get(Number(item.objectId));
            teleportByKey.set(key, {
                name: item.name || (building && (building.objectName || building.name)) || item.code || "Teleport",
                region: Number(item.region) & 65535,
                // Media.pk2 sırası X, Z(yükseklik), Y; harita motoru X, Y, Z bekler.
                x: Number(item.x), y: Number(item.z), z: Number(item.y || 0),
                teleport: []
            });
        }

        for (const link of teleportLinks) {
            const group = Number(link.group);
            const source = teleportByKey.get(group + ":" + Number(link.sourceId));
            const target = teleportByKey.get(group + ":" + Number(link.targetId));
            if (!source || !target) continue;
            source.teleport.push({
                name: target.name, region: target.region,
                x: target.x, y: target.y, z: target.z
            });
        }

        const teleportNPCs = Array.from(teleportByKey.values())
            .filter(point => point.teleport.length > 0);
        global.MediaNavData = {
            npcPositions, teleports, teleportLinks, buildings, teleportNPCs
        };
        console.info("Media.pk2 JSON yüklendi:", {
            npcPositions: npcPositions.length,
            teleports: teleports.length,
            teleportLinks: teleportLinks.length,
            buildings: buildings.length,
            linkedTeleportPoints: teleportNPCs.length
        });
        return global.MediaNavData;
    }).catch(error => {
        console.warn("Media.pk2 JSON verileri yüklenemedi; eski xSROMap teleport listesi kullanılacak.", error);
        global.MediaNavData = null;
        return null;
    });
})(window);
