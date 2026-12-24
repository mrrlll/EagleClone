using System.Security.Cryptography;
using Microsoft.Web.WebView2.Core;

namespace EagleClone.Html;

internal sealed record PackageFile(string Path, long Bytes, string Sha256);
internal sealed record HostPackage(string BuildId, int Protocol, string Rid, string Dotnet, string Webview, PackageFile[] Files)
{
    internal void CheckRuntime()
    {
        if (Protocol != 1 || Rid != "win-x64" || !Environment.Is64BitProcess ||
            Dotnet != Environment.Version.ToString() ||
            BuildId.Length != 64 || BuildId.Any(c => !char.IsAsciiHexDigitLower(c)))
            throw new InvalidDataException("The bundled host contract is unsupported.");
        var actual = CoreWebView2Environment.GetAvailableBrowserVersionString();
        if (actual != Webview) throw new InvalidDataException("WebView2 runtime version is unsupported.");
    }

    internal void Verify(string directory)
    {
        var expected = Files.ToDictionary(file => file.Path, StringComparer.Ordinal);
        var expectedDirectories = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in Files)
        {
            if (file.Path.Split('/').Any(part => part.Length == 0 || part is "." or ".." ||
                part.Contains('\\') || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
                throw new InvalidDataException("Invalid manifest path.");
            for (var path = file.Path; path.LastIndexOf('/') is var slash && slash >= 0;)
            {
                path = path[..slash];
                expectedDirectories.Add(path);
            }
        }
        void Walk(DirectoryInfo folder, string prefix)
        {
            foreach (var entry in folder.EnumerateFileSystemInfos())
            {
                var name = prefix + entry.Name;
                if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("A published host file is a link.");
                if (entry is DirectoryInfo child)
                {
                    if (!expectedDirectories.Remove(name)) throw new InvalidDataException("Unexpected host directory.");
                    Walk(child, name + "/");
                    continue;
                }
                if (!expected.Remove(name, out var file)) throw new InvalidDataException("Unexpected published host file.");
                using var stream = File.OpenRead(entry.FullName);
                if (stream.Length != file.Bytes || !Convert.ToHexStringLower(SHA256.HashData(stream)).Equals(file.Sha256, StringComparison.Ordinal))
                    throw new InvalidDataException("The published host content does not match the manifest.");
            }
        }
        SessionRecovery.RequirePlainDirectory(directory);
        Walk(new DirectoryInfo(directory), "");
        if (expected.Count != 0 || expectedDirectories.Count != 0)
            throw new InvalidDataException("Published host files are missing.");
    }

    internal string CopyTo(string directory)
    {
        foreach (var entry in Files)
        {
            // The catalog can use Windows' verbatim path prefix. Such paths
            // do not translate '/' in the portable manifest into separators.
            var relative = entry.Path.Replace('/', Path.DirectorySeparatorChar);
            var target = Path.Combine(directory, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(Path.Combine(AppContext.BaseDirectory, relative), target);
        }
        Verify(directory);
        return Path.Combine(directory, "HtmlHost.exe");
    }
}
