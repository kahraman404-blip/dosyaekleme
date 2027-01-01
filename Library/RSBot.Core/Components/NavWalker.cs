using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.Json;
using RSBot.Core.Objects;

namespace RSBot.Core.Components;

/// <summary>Data\NavData\Regions\*.json.gz üzerinde duvarlardan uzak duran A* yürüyüşü (açık dünya ve dungeon).</summary>
public static class NavWalker
{
    private record struct P(float X, float Y);
    private record Wall(P Start, P End);
    private class Node { public float Height { get; set; } public P[] Vertices { get; set; } public Wall[] Blockers { get; set; } public List<string> Next = new(); }
    private record Edge(string From, string To, string Type);
    private record Region(Dictionary<string, Node> Nodes, List<Edge> Edges);
    private record State(Node Node, P At, float Cost, State Previous);

    private static Dictionary<string, Node> _nodes;

    private static ushort _dungeon;
    private static readonly Dictionary<(Node, P), float> _penalties = new();

    public static bool Walk(Position target)
    {
        var path = Find(Game.Player.Movement.Source, target);
        if (path == null) { Log.Warn("[NavData] Duvarlardan geçmeyen yol bulunamadı."); return false; }
        foreach (var point in path)
        {
            if (!Kernel.Bot.Running) return false;
            if (!Game.Player.MoveTo(point)) return false;
        }
        return Game.Player.Movement.Source.DistanceTo(target) < 15;
    }

    private static void Load(Position a, Position b)
    {
        _nodes = new();
        _penalties.Clear();
        _dungeon = a.Region.IsDungeon ? a.Region.Id : (ushort)0;
        var edges = new List<Edge>();
        var ids = new List<int>();
        var folder = Path.Combine(Kernel.BasePath, "Data", "NavData", "Regions");
        int Sx(float x) => (int)Math.Floor(x / 192) + 135;
        int Sy(float y) => (int)Math.Floor(y / 192) + 92;
        if (_dungeon != 0) ids.Add(_dungeon);
        else
        for (var y = Sy(Math.Min(a.Y, b.Y)) - 1; y <= Sy(Math.Max(a.Y, b.Y)) + 1; y++)
        for (var x = Sx(Math.Min(a.X, b.X)) - 1; x <= Sx(Math.Max(a.X, b.X)) + 1; x++)
            ids.Add((y << 8) | x);
        foreach (var id in ids)
        {
            var file = Path.Combine(folder, id + ".json.gz");
            if (!File.Exists(file)) continue;
            using var gzip = new GZipStream(File.OpenRead(file), CompressionMode.Decompress);
            var region = JsonSerializer.Deserialize<Region>(gzip);
            foreach (var pair in region.Nodes) if (pair.Value.Vertices?.Length >= 3) _nodes[pair.Key] = pair.Value;
            edges.AddRange(region.Edges);
        }
        foreach (var e in edges)
            if (e.Type == null && _nodes.TryGetValue(e.From, out var from) && _nodes.TryGetValue(e.To, out var to))
            { from.Next.Add(e.To); to.Next.Add(e.From); }
    }

    private static float Distance(P a, P b) => MathF.Sqrt((a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y));
    private static float ToSegment(P p, P a, P b)
    {
        float dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy;
        var t = l > 0 ? Math.Clamp(((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l, 0, 1) : 0;
        return Distance(p, new P(a.X + t * dx, a.Y + t * dy));
    }
    private static bool Contains(Node n, P p)
    {
        var inside = false;
        for (int i = 0, j = n.Vertices.Length - 1; i < n.Vertices.Length; j = i++)
        {
            P a = n.Vertices[i], b = n.Vertices[j];
            if (ToSegment(p, a, b) < 0.05f) return true;
            if (a.Y > p.Y != b.Y > p.Y && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) inside = !inside;
        }
        return inside;
    }
    private static float Orient(P a, P b, P c) => (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
    private static bool Blocked(Node n, P p, P q) => n.Blockers != null && n.Blockers.Any(w =>
        (ToSegment(q, w.Start, w.End) < 0.5f && ToSegment(q, w.Start, w.End) < ToSegment(p, w.Start, w.End)) ||
        (Orient(p, q, w.Start) * Orient(p, q, w.End) <= 0 && Orient(w.Start, w.End, p) * Orient(w.Start, w.End, q) < 0));

    private static Node Step(Node node, P p, P q)
    {
        if (Blocked(node, p, q)) return null;
        if (Contains(node, q)) return node;
        var seen = new HashSet<Node> { node };
        var layer = new List<Node> { node };
        for (var depth = 0; depth < 12; depth++)
        {
            var next = new List<Node>();
            foreach (var n in layer)
            foreach (var id in n.Next)
            {
                var m = _nodes[id];
                if (!seen.Add(m) || Blocked(m, p, q)) continue;
                if (Contains(m, q)) return m;
                next.Add(m);
            }
            layer = next;
        }
        return null;
    }

    // Duvara 4 birimden yakın noktalar pahalıdır.
    private static float Penalty(Node n, P p) =>
        _penalties.TryGetValue((n, p), out var v) ? v : _penalties[(n, p)] = Measure(n, p);

    private static float Measure(Node n, P p)
    {
        foreach (var (r, weight) in new[] { (2f, 4f), (4f, 1.5f) })
            for (var i = 0; i < 8; i++)
                if (Step(n, p, new P(p.X + MathF.Cos(i * MathF.PI / 4) * r, p.Y + MathF.Sin(i * MathF.PI / 4) * r)) == null)
                    return weight;
        return 0;
    }

    private static (Node, P) Snap(Position position)
    {
        var p = new P(position.X, position.Y);
        var best = _nodes.Values.Select(n => (Node: n, At: Contains(n, p) ? p : n.Vertices.MinBy(v => Distance(v, p))))
            .OrderBy(c => Distance(c.At, p) + MathF.Abs(c.Node.Height - position.ZOffset / 10) * 0.35f)
            .FirstOrDefault();
        return best.Node != null && Distance(best.At, p) <= 30 ? (best.Node, best.At) : (null, p);
    }

    private static List<Position> Find(Position from, Position to)
    {
        Load(from, to);
        var (start, startAt) = Snap(from);
        var (goal, goalAt) = Snap(to);
        if (start == null || goal == null) return null;

        var open = new PriorityQueue<State, float>();
        var costs = new Dictionary<(Node, int, int), float>();
        open.Enqueue(new State(start, startAt, 0, null), 0);
        State end = null;
        for (var count = 0; count < 1_500_000 && open.TryDequeue(out var s, out _); count++)
        {
            if (Distance(s.At, goalAt) <= 1.5f && Step(s.Node, s.At, goalAt) == goal)
            { end = new State(goal, goalAt, s.Cost, s); break; }
            for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++)
            {
                var q = new P(MathF.Round(s.At.X) + dx, MathF.Round(s.At.Y) + dy);
                var node = dx == 0 && dy == 0 ? null : Step(s.Node, s.At, q);
                if (node == null) continue;
                var key = (node, (int)q.X, (int)q.Y);
                var basic = s.Cost + Distance(s.At, q);
                if (costs.TryGetValue(key, out var old) && old <= basic) continue;
                var cost = s.Cost + Distance(s.At, q) * (1 + Penalty(node, q));
                if (old > 0 && old <= cost) continue;
                costs[key] = cost;
                open.Enqueue(new State(node, q, cost, s), cost + Distance(q, goalAt));
            }
        }
        if (end == null) return null;

        var raw = new List<State>();
        for (var s = end; s != null; s = s.Previous) raw.Add(s);
        raw.Reverse();
        var result = new List<Position>();
        for (var anchor = 0; anchor < raw.Count - 1;)
        {
            var next = anchor + 1;
            var worst = Penalty(raw[anchor].Node, raw[anchor].At);
            for (var i = anchor + 1; i < raw.Count && i <= anchor + 30; i++)
            {
                worst = Math.Max(worst, Penalty(raw[i].Node, raw[i].At));
                if (Clear(raw[anchor], raw[i], worst)) next = i;
            }
            result.Add(ToPosition(raw[next]));
            anchor = next;
        }
        return result;
    }

    private static bool Clear(State a, State b, float worst)
    {
        var count = Math.Max(1, (int)MathF.Ceiling(Distance(a.At, b.At) * 2));
        var node = a.Node;
        var p = a.At;
        for (var i = 1; i <= count && node != null; i++)
        {
            var q = new P(a.At.X + (b.At.X - a.At.X) * i / count, a.At.Y + (b.At.Y - a.At.Y) * i / count);
            node = Step(node, p, q);
            if (node != null && i < count && Penalty(node, q) > worst) return false;
            p = q;
        }
        return node == b.Node;
    }

    private static Position ToPosition(State s)
    {
        if (_dungeon != 0)
            return new Position(Game.Player.Movement.Source.Region, s.At.X * 10, s.At.Y * 10, s.Node.Height * 10);
        int x = (int)MathF.Floor(s.At.X / 192), y = (int)MathF.Floor(s.At.Y / 192);
        return new Position((byte)(x + 135), (byte)(y + 92), (s.At.X - x * 192) * 10, (s.At.Y - y * 192) * 10, s.Node.Height * 10);
    }
}
