using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Globalization;
using RSBot.Core.Objects;

namespace RSBot.Core.Components;

/// <summary>Script olmadan şehir işleri: yalnızca işi olan NPC'lere gider.</summary>
public static class TownManager
{
    private const uint RepairBelow = 50;
    private record Npc(string Code, Position Position);

    // npcpos.txt: refId, region, x, yükseklik, y
    private static List<Npc> NearbyNpcs()
    {
        var result = new List<Npc>();
        if (!Game.MediaPk2.TryGetFile("server_dep\\silkroad\\textdata\\npcpos.txt", out var file)) return result;
        using var reader = new StreamReader(file.OpenRead().GetStream());
        string line;
        while ((line = reader.ReadLine()) != null)
        {
            var c = line.Split('\t');
            if (c.Length < 5 || !uint.TryParse(c[0], out var id) || !ushort.TryParse(c[1], out var region) || region > 32767)
                continue;
            float F(int i) => float.Parse(c[i], CultureInfo.InvariantCulture);
            var position = new Position((byte)(region & 255), (byte)(region >> 8), F(2), F(4), F(3));
            var record = Game.ReferenceManager.GetRefObjChar(id);
            if (record != null && position.DistanceToPlayer() < 600) result.Add(new Npc(record.CodeName, position));
        }
        return result;
    }

    private static bool CanBuy(string code)
    {
        var group = Game.ReferenceManager.GetRefShopGroup(code);
        if (!ShoppingManager.Enabled || group == null) return false;
        var goods = Game.ReferenceManager.GetRefShopGoods(group);
        return ShoppingManager.ShoppingList.Any(item =>
        {
            if (!goods.Any(g => g.RefPackageItemCodeName == item.Key.RefPackageItemCodeName)) return false;
            var package = Game.ReferenceManager.GetRefPackageItem(item.Key.RefPackageItemCodeName);
            return Game.Player.Inventory.GetSumAmount(package.RefItemCodeName) < item.Value;
        });
    }

    /// <returns>Gerekli tüm NPC'lere ulaşıldıysa true.</returns>
    public static bool Run()
    {
        var npcs = NearbyNpcs();
        var jobs = new Dictionary<Npc, List<System.Action>>();
        void Add(Npc npc, System.Action action)
        {
            if (npc == null) return;
            if (!jobs.ContainsKey(npc)) jobs[npc] = new();
            jobs[npc].Add(action);
        }

        foreach (var npc in npcs.Where(n => CanBuy(n.Code)))
            Add(npc, () => ShoppingManager.Run(npc.Code));

        // Satılacak eşya var ama alışveriş yoksa en yakın dükkana uğra.
        if (ShoppingManager.Enabled && jobs.Count == 0 &&
            Game.Player.Inventory.GetNormalPartItems(i => ShoppingManager.SellFilter.Contains(i.Record.CodeName)).Any())
        {
            var shop = npcs.Where(n => Game.ReferenceManager.GetRefShopGroup(n.Code) != null)
                .OrderBy(n => n.Position.DistanceToPlayer()).FirstOrDefault();
            if (shop != null) Add(shop, () => ShoppingManager.Run(shop.Code));
        }

        if (ShoppingManager.RepairGear &&
            Game.Player.Inventory.GetItems(i => i.Slot < 13 && i.Record.IsEquip && i.Durability < RepairBelow).Any())
        {
            var smith = npcs.Where(n => n.Code.Contains("SMITH")).OrderBy(n => n.Position.DistanceToPlayer()).FirstOrDefault();
            Add(smith, () => ShoppingManager.RepairItems(smith.Code));
        }

        if (Game.Player.Inventory.GetItems(i => i.Slot >= 17 && ShoppingManager.StoreFilter.Contains(i.Record.CodeName)).Any())
        {
            var warehouse = npcs.FirstOrDefault(n => n.Code.Contains("WAREHOUSE"));
            // Depo önce: çantada yer açılır.
            Add(warehouse, () => ShoppingManager.StoreItems(warehouse.Code));
        }

        var success = true;
        while (jobs.Count > 0 && Kernel.Bot.Running)
        {
            var npc = jobs.Keys.OrderBy(n => n.Code.Contains("WAREHOUSE") ? 0 : 1)
                .ThenBy(n => n.Position.DistanceToPlayer()).First();
            Log.Notify($"[Şehir] {npc.Code} NPC'sine gidiliyor...");
            if (npc.Position.DistanceToPlayer() < 8 || NavWalker.Walk(npc.Position))
                jobs[npc].ForEach(job => job());
            else
            {
                Log.Warn($"[Şehir] {npc.Code} NPC'sine ulaşılamadı.");
                success = false;
            }
            jobs.Remove(npc);
        }
        return success;
    }
}
