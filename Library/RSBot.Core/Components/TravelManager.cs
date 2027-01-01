using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using RSBot.Core.Client.ReferenceObjects;
using RSBot.Core.Components.Scripting.Commands;
using RSBot.Core.Objects;

namespace RSBot.Core.Components;

/// <summary>Yürüme + NPC/kapı ışınlanması. Veriler Media.pk2 TeleportData/TeleportLink tablolarından gelir.</summary>
public static class TravelManager
{
    private record Hop(RefTeleport Source, RefTeleport Target);

    public static bool Go(Position target)
    {
        var banned = new HashSet<string>();
        for (var attempt = 0; attempt < 20 && Kernel.Bot.Running; attempt++)
        {
            var here = Game.Player.Movement.Source;
            if (SameSpace(here, target) && here.DistanceTo(target) < 15) return true;

            if (!Plan(here, target, banned, out var hop))
            {
                Log.Warn("[Yolculuk] Hedefe yürüme/ışınlanma zinciri bulunamadı.");
                return false;
            }

            if (hop == null)
            {
                if (NavWalker.Walk(target)) return true;
                banned.Add("son:" + here.Region.Id);
                continue;
            }

            var gate = hop.Source.GetPosition();
            var key = hop.Source.ID + ">" + hop.Target.ID;
            if (hop.Source.AssocRefObjId == 0)
            {
                // NPC'siz kapı: üzerine yürüyünce oyun kendisi ışınlar.
                NavWalker.Walk(gate);
                if (!Arrived(hop.Target)) banned.Add(key);
                continue;
            }

            if (gate.DistanceTo(here) >= 8 && !NavWalker.Walk(gate))
            {
                banned.Add(key);
                continue;
            }

            if (new TeleportScriptCommand().Execute(new[] { hop.Source.Character.CodeName, hop.Target.ID.ToString() }))
                Thread.Sleep(3000);
            else
                banned.Add(key);
        }
        return false;
    }

    private static bool Arrived(RefTeleport target)
    {
        for (var i = 0; i < 20; i++, Thread.Sleep(500))
        {
            var now = Game.Player.Movement.Source;
            if (now.Region.Id == target.GenRegionID && now.DistanceTo(target.GetPosition()) < 50)
            {
                Thread.Sleep(3000);
                return true;
            }
        }
        return false;
    }

    // Dungeon'da yalnızca aynı bölge; açık dünyada makul uzaklık yürünebilir sayılır.
    private static bool SameSpace(Position a, Position b) =>
        a.Region.IsDungeon || b.Region.IsDungeon ? a.Region.Id == b.Region.Id : a.DistanceTo(b) < 4000;

    // Dijkstra: ilk yapılacak ışınlanmayı döndürür (null = doğrudan yürü).
    private static bool Plan(Position from, Position to, HashSet<string> banned, out Hop first)
    {
        var hops = Game.ReferenceManager.TeleportLinks
            .Select(link => new Hop(link.Owner, link.Target))
            .Where(h => h.Source != null && (h.Source.Character != null || h.Source.AssocRefObjId == 0) && h.Target != null && h.Source.GenRegionID != 0
                        && !banned.Contains(h.Source.ID + ">" + h.Target.ID))
            .ToList();

        var queue = new PriorityQueue<(Position At, Hop First, bool Goal), float>();
        var done = new HashSet<uint>();

        void Expand(Position at, float cost, Hop start)
        {
            if (SameSpace(at, to) && !(start == null && banned.Contains("son:" + at.Region.Id)))
            {
                var walk = (float)at.DistanceTo(to);
                queue.Enqueue((to, start, true), cost + walk);
            }
            foreach (var hop in hops)
            {
                var gate = hop.Source.GetPosition();
                if (!SameSpace(at, gate)) continue;
                var next = cost + (float)at.DistanceTo(gate) + 100;
                queue.Enqueue((hop.Target.GetPosition(), start ?? hop, false), next);
            }
        }

        Expand(from, 0, null);
        while (queue.TryDequeue(out var item, out var cost))
        {
            if (item.Goal)
            {
                first = item.First;
                return true;
            }
            // Aynı varış noktasını bir kez aç.
            var id = (uint)HashCode.Combine(item.At.Region.Id, (int)item.At.X, (int)item.At.Y);
            if (done.Add(id)) Expand(item.At, cost, item.First);
        }
        first = null;
        return false;
    }
}
