using System.Text.Json;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Assets.Exports.Animation;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Versions;
using CUE4Parse.UE4.Writers;
using CUE4Parse_Conversion.Animations;
using CUE4Parse_Conversion.Writers.ActorX;

if (args.Length == 0 || args[0] is "-h" or "--help")
{
    PrintUsage();
    return 0;
}

var command = args[0].ToLowerInvariant();
var opts = ParseOptions(args.Skip(1).ToArray());

var gameStr = GetRequired(opts, "--game").ToLowerInvariant();
var paksDir = GetRequired(opts, "--paks");
var aesArg = GetRequired(opts, "--aes");
opts.TryGetValue("--usmap", out var usmapPath);

var game = gameStr switch
{
    "wuwa" => EGame.GAME_WutheringWaves,
    "nte" => EGame.GAME_NevernessToEverness,
    _ => throw new ArgumentException($"Unsupported --game '{gameStr}' (expected wuwa or nte)")
};

await OodleHelper.InitializeAsync(Path.Combine(AppContext.BaseDirectory, OodleHelper.OodleFileName));

using var provider = new DefaultFileProvider(
    paksDir,
    SearchOption.AllDirectories,
    new VersionContainer(game),
    StringComparer.OrdinalIgnoreCase);

if (!string.IsNullOrWhiteSpace(usmapPath))
{
    provider.MappingsContainer = new FileUsmapTypeMappingsProvider(usmapPath);
}

provider.Initialize();
SubmitAesKeys(provider, aesArg);

try
{
    provider.LoadVirtualPaths();
}
catch (Exception ex)
{
    Console.Error.WriteLine($"[warn] LoadVirtualPaths failed (continuing): {ex.Message}");
}

var mountedCount = provider.Mount();
Console.WriteLine($"Mounted VFS: {mountedCount}, Files: {provider.Files.Count}");

if (command == "list")
{
    opts.TryGetValue("--filter", out var filterArg);
    opts.TryGetValue("--ext", out var extArg);
    var limit = opts.TryGetValue("--limit", out var limitStr) && int.TryParse(limitStr, out var parsedLimit)
        ? parsedLimit
        : 100;

    var terms = string.IsNullOrWhiteSpace(filterArg)
        ? []
        : filterArg.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    var matches = 0;
    foreach (var key in provider.Files.Keys.OrderBy(k => k, StringComparer.OrdinalIgnoreCase))
    {
        if (!string.IsNullOrWhiteSpace(extArg) && !key.EndsWith(extArg, StringComparison.OrdinalIgnoreCase))
            continue;

        var ok = true;
        foreach (var term in terms)
        {
            if (!key.Contains(term, StringComparison.OrdinalIgnoreCase))
            {
                ok = false;
                break;
            }
        }
        if (!ok) continue;

        Console.WriteLine(key);
        matches++;
        if (matches >= limit) break;
    }

    Console.WriteLine($"Shown: {matches} (limit {limit})");
    return 0;
}

if (command == "export-anim")
{
    var assetPath = GetRequired(opts, "--asset");
    var outPsa = GetRequired(opts, "--out-psa");
    opts.TryGetValue("--out-rest", out var outRest);

    var pkg = provider.LoadPackage(assetPath);
    var exports = pkg.GetExports().ToList();
    var animAsset = exports.OfType<UAnimSequence>().Cast<UAnimationAsset>().FirstOrDefault()
                    ?? exports.OfType<UAnimationAsset>().FirstOrDefault();

    if (animAsset is null)
    {
        var types = string.Join(", ", exports.Select(e => $"{e.Name}:{e.ExportType}"));
        throw new InvalidOperationException($"No UAnimationAsset found in '{assetPath}'. Exports: {types}");
    }

    var animSet = animAsset.ConvertAnims();
    if (animSet.Sequences.Count == 0)
        throw new InvalidOperationException($"Converted CAnimSet for '{animAsset.Name}' contains 0 sequences.");

    var seq = animSet.Sequences[0];
    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPsa))!);
    using (var ar = new FArchiveWriter())
    {
        new ActorXAnim(animSet, 0).Save(ar);
        await File.WriteAllBytesAsync(outPsa, ar.GetBuffer());
    }

    var boneNames = new List<string>();
    if (animAsset.Skeleton?.TryLoad<USkeleton>(out var skel) == true)
    {
        var refInfo = skel.ReferenceSkeleton.FinalRefBoneInfo;
        var refPose = skel.ReferenceSkeleton.FinalRefBonePose;
        var restMap = new Dictionary<string, object>(StringComparer.Ordinal);

        for (var i = 0; i < refInfo.Length; i++)
        {
            var bName = refInfo[i].Name.Text;
            boneNames.Add(bName);
            var pIdx = refInfo[i].ParentIndex;
            var parentName = (pIdx >= 0 && pIdx != i && pIdx < refInfo.Length) ? refInfo[pIdx].Name.Text : null;
            var t = refPose[i].Translation;
            var q = refPose[i].Rotation;

            double qx = -q.X, qy = -q.Z, qz = -q.Y, qw = q.W;
            var qLen = Math.Sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
            if (qLen > 1e-8)
            {
                qx /= qLen; qy /= qLen; qz /= qLen; qw /= qLen;
            }
            else
            {
                qx = 0; qy = 0; qz = 0; qw = 1;
            }

            if (!restMap.ContainsKey(bName))
            {
                restMap[bName] = new
                {
                    parentName,
                    translation = new[] { t.X * 0.01f, t.Z * 0.01f, t.Y * 0.01f },
                    rotation = new[] { (float)qx, (float)qy, (float)qz, (float)qw }
                };
            }
        }

        if (!string.IsNullOrWhiteSpace(outRest))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outRest))!);
            var json = JsonSerializer.Serialize(restMap, new JsonSerializerOptions { WriteIndented = true });
            await File.WriteAllTextAsync(outRest, json);
        }
    }

    var duration = seq.FramesPerSecond > 0 ? seq.NumFrames / seq.FramesPerSecond : 0f;
    Console.WriteLine($"Exported: {outPsa}");
    Console.WriteLine($"Animation: {seq.Name} | Type: {animAsset.GetType().Name} | Frames: {seq.NumFrames} | FPS: {seq.FramesPerSecond} | Duration: {duration:F3}s | Bones: {boneNames.Count}");
    Console.WriteLine($"First 40 bones: {string.Join(", ", boneNames.Take(40))}");
    return 0;
}

throw new ArgumentException($"Unknown command '{command}'");

static void SubmitAesKeys(DefaultFileProvider provider, string aesArg)
{
    if (File.Exists(aesArg) && aesArg.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(aesArg));
        var root = doc.RootElement;
        if (root.TryGetProperty("mainKey", out var mainKeyProp))
        {
            var mainKey = mainKeyProp.GetString();
            if (!string.IsNullOrWhiteSpace(mainKey))
                provider.SubmitKey(new FGuid(), new FAesKey(mainKey.Trim()));
        }
        if (root.TryGetProperty("dynamicKeys", out var dynProp) && dynProp.ValueKind == JsonValueKind.Array)
        {
            var count = 0;
            foreach (var item in dynProp.EnumerateArray())
            {
                var guid = item.TryGetProperty("guid", out var g) ? g.GetString() : null;
                var key = item.TryGetProperty("key", out var k) ? k.GetString() : null;
                if (!string.IsNullOrWhiteSpace(guid) && !string.IsNullOrWhiteSpace(key))
                {
                    provider.SubmitKey(new FGuid(guid.Trim()), new FAesKey(key.Trim()));
                    count++;
                }
            }
            Console.WriteLine($"Submitted mainKey + {count} dynamicKeys from {aesArg}");
        }
        return;
    }

    var keyHex = File.Exists(aesArg) ? File.ReadAllText(aesArg).Trim() : aesArg.Trim();
    provider.SubmitKey(new FGuid(), new FAesKey(keyHex));
    Console.WriteLine($"Submitted mainKey from {(File.Exists(aesArg) ? aesArg : "arg")}");
}

static Dictionary<string, string> ParseOptions(string[] args)
{
    var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    for (var i = 0; i < args.Length; i++)
    {
        var a = args[i];
        if (a.StartsWith("--", StringComparison.Ordinal) && i + 1 < args.Length)
        {
            dict[a] = args[++i];
        }
    }
    return dict;
}

static string GetRequired(Dictionary<string, string> opts, string key)
{
    if (!opts.TryGetValue(key, out var val) || string.IsNullOrWhiteSpace(val))
        throw new ArgumentException($"Missing required option {key}");
    return val;
}

static void PrintUsage()
{
    Console.WriteLine("Usage:");
    Console.WriteLine("  cue4-cli list --game <wuwa|nte> --paks <dir> --aes <file|hex> [--usmap <file>] [--filter <a,b>] [--ext <.uasset>] [--limit <N>]");
    Console.WriteLine("  cue4-cli export-anim --game <wuwa|nte> --paks <dir> --aes <file|hex> [--usmap <file>] --asset <pkgPath> --out-psa <out.psa> [--out-rest <out.rest.json>]");
}
