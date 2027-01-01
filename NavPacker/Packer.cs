using System.IO.Compression;
using System.Text.Json;

static class Packer
{
    public static string Run(string root, string media, string output, IProgress<(int, int)> progress)
    {
        var files = Directory.EnumerateFiles(root, "*.json", SearchOption.AllDirectories)
            .ToDictionary(p => Path.GetFileName(p).ToLowerInvariant());
        var ids = Load(files["index.json"]).GetProperty("Regions").EnumerateArray().Select(Int).ToList();
        var links = new Dictionary<int, HashSet<int>>();
        var regionOf = new Dictionary<string, int>();
        var cross = new List<(int, string)>();
        void Link(int a, int b)
        {
            if (a == b) return;
            if (!links.ContainsKey(a)) links[a] = new();
            if (!links.ContainsKey(b)) links[b] = new();
            links[a].Add(b); links[b].Add(a);
        }

        var folder = Path.Combine(output, "Regions");
        Directory.CreateDirectory(folder);
        long input = 0, written = 0;
        {
            for (int i = 0; i < ids.Count; i++)
            {
                int id = ids[i];
                if (!files.TryGetValue(id + ".json", out var file)) throw new Exception("Eksik bölge: " + id);
                input += new FileInfo(file).Length;
                var data = Load(file);
                var local = new HashSet<string>();
                var target = Path.Combine(folder, id + ".json.gz");
                using (var body = File.Create(target))
                using (var gzip = new GZipStream(body, CompressionLevel.SmallestSize))
                using (var w = new Utf8JsonWriter(gzip))
                {
                    w.WriteStartObject();
                    w.WriteStartObject("Nodes");
                    if (data.TryGetProperty("Nodes", out var nodes))
                        foreach (var n in nodes.EnumerateObject())
                        {
                            local.Add(n.Name); regionOf[n.Name] = id;
                            w.WritePropertyName(n.Name);
                            Write(w, n.Value, "X", "Y", "Height", "Region", "Kind", "Shape", "Vertices", "Blockers");
                        }
                    w.WriteEndObject();
                    w.WriteStartArray("Edges");
                    if (data.TryGetProperty("Edges", out var edges))
                    {
                        var list = edges.ValueKind == JsonValueKind.Array
                            ? edges.EnumerateArray() : edges.EnumerateObject().Select(p => p.Value);
                        foreach (var e in list)
                        {
                            if (e.ValueKind != JsonValueKind.Object) continue;
                            foreach (var end in new[] { "From", "To" })
                            {
                                var node = e.GetProperty(end).GetString();
                                if (!local.Contains(node)) cross.Add((id, node));
                            }
                            Write(w, e, "From", "To", "Type", "Npc", "Dest");
                        }
                    }
                    w.WriteEndArray();
                    w.WriteEndObject();
                }
                written += new FileInfo(target).Length;
                progress.Report((i + 1, ids.Count));
            }
        }

        foreach (var (region, node) in cross)
            if (regionOf.TryGetValue(node, out var other)) Link(region, other);
        if (!string.IsNullOrWhiteSpace(media))
        {
            var points = new Dictionary<(int, int), int>();
            foreach (var p in Load(Path.Combine(media, "teleports.json")).EnumerateArray())
                points[(Int(p.GetProperty("group")), Int(p.GetProperty("id")))] = Int(p.GetProperty("region")) & 65535;
            foreach (var l in Load(Path.Combine(media, "teleportlinks.json")).EnumerateArray())
            {
                int g = Int(l.GetProperty("group"));
                if (points.TryGetValue((g, Int(l.GetProperty("sourceId"))), out var a) &&
                    points.TryGetValue((g, Int(l.GetProperty("targetId"))), out var b)) Link(a, b);
            }
        }

        File.WriteAllText(Path.Combine(output, "index.json"),
            JsonSerializer.Serialize(new { Regions = ids, links }));
        return $"{input / 1e6:F1} MB -> {written / 1e6:F1} MB";
    }

    static JsonElement Load(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.Clone();
    }

    static int Int(JsonElement e) =>
        e.ValueKind == JsonValueKind.String ? int.Parse(e.GetString()) : (int)e.GetDouble();

    static void Write(Utf8JsonWriter w, JsonElement obj, params string[] keep)
    {
        w.WriteStartObject();
        foreach (var p in obj.EnumerateObject())
            if (keep.Contains(p.Name) && p.Value.ValueKind != JsonValueKind.Null)
            {
                w.WritePropertyName(p.Name);
                Value(w, p.Value);
            }
        w.WriteEndObject();
    }

    static void Value(Utf8JsonWriter w, JsonElement v)
    {
        switch (v.ValueKind)
        {
            case JsonValueKind.Number: w.WriteNumberValue(Math.Round(v.GetDouble(), 2)); break;
            case JsonValueKind.Array:
                w.WriteStartArray();
                foreach (var item in v.EnumerateArray()) Value(w, item);
                w.WriteEndArray(); break;
            case JsonValueKind.Object:
                w.WriteStartObject();
                foreach (var p in v.EnumerateObject()) { w.WritePropertyName(p.Name); Value(w, p.Value); }
                w.WriteEndObject(); break;
            default: v.WriteTo(w); break;
        }
    }
}
