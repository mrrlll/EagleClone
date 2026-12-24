using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

internal static class SessionRecovery
{
    internal sealed record Record(string Container, string? Profile);
    private const string Prefix = "session-";
    private const string Suffix = ".recovery";

    internal static string Journal(string run) => run + Suffix;

    internal static FileStream Begin(string run, Record record)
    {
        var stream = File.Open(Journal(run), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
        try
        {
            JsonSerializer.Serialize(stream, record);
            stream.Flush(flushToDisk: true);
            return stream;
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }

    private static Record Read(FileStream stream)
    {
        if (stream.Length is 0 or > 8192) throw new InvalidDataException();
        return JsonSerializer.Deserialize<Record>(stream) ?? throw new InvalidDataException();
    }

    // The caller holds the session lease through recovery of the ACL and deletion of
    // all payload. Replaying ACL removal and profile deletion is safe after interruption.
    internal static void Clean(string root, string run, Record record)
    {
        if (!Isolation.ValidName(record.Container)) throw new InvalidDataException();
        if (record.Profile is { } relative)
        {
            var profile = ResolveProfile(root, relative);
            if (Directory.Exists(profile))
            {
                using var lease = ProfileLease(profile);
                Isolation.RestoreProfileAcl(record.Container, profile);
            }
        }
        if (!Isolation.Recover(record.Container)) throw new IOException("AppContainer removal must be retried.");
        if (Directory.Exists(run))
        {
            var directory = new DirectoryInfo(run);
            RequireOwned(directory);
            DeleteTree(directory);
        }
    }

    internal static bool Recover(string root)
    {
        if (!Directory.Exists(root)) return true;
        RequirePlainDirectory(root);
        var complete = true;
        foreach (var journal in Directory.EnumerateFiles(root, Prefix + "*" + Suffix))
        {
            var run = journal[..^Suffix.Length];
            if (!SessionName(run)) continue;
            FileStream stream;
            try
            {
                RequireOwned(new FileInfo(journal));
                stream = File.Open(journal, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException error) when (Sharing(error)) { continue; }
            catch (IOException) { complete = false; continue; }
            catch (UnauthorizedAccessException) { complete = false; continue; }
            try
            {
                using (stream)
                {
                    Record? record = null;
                    try { record = Read(stream); }
                    catch (Exception e) when ((e is JsonException or InvalidDataException) && !Directory.Exists(run))
                    {
                        // A broker can die in Begin, before it creates any payload.
                    }
                    if (record is not null) Clean(root, run, record);
                }
                File.Delete(journal);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
            { complete = false; }
        }
        // Legacy sessions have no external journal to serialize concurrent recovery.
        var legacyLock = new FileInfo(Path.Combine(root, ".legacy-recovery"));
        if (legacyLock.Exists) RequireOwned(legacyLock);
        FileStream guard;
        try { guard = File.Open(legacyLock.FullName, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException e) when (Sharing(e)) { return false; }
        using (guard)
        foreach (var run in Directory.EnumerateDirectories(root, Prefix + "*"))
        {
            if (!SessionName(run) || File.Exists(Journal(run))) continue;
            try { RecoverLegacy(root, run); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
            { complete = false; }
        }
        return complete;
    }

    private static void RecoverLegacy(string root, string run)
    {
        var directory = new DirectoryInfo(run);
        RequireOwned(directory);
        var leasePath = Path.Combine(run, "lease");
        var markerPath = Path.Combine(run, "container");
        FileStream? legacyLease = null;
        if (File.Exists(leasePath))
        {
            RequireOwned(new FileInfo(leasePath));
            try { legacyLease = File.Open(leasePath, FileMode.Open, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException error) when (Sharing(error)) { return; }
        }
        using (legacyLease)
        {
            if (File.Exists(Journal(run))) return;
            if (File.Exists(markerPath))
            {
                RequireOwned(new FileInfo(markerPath));
                if (new FileInfo(markerPath).Length > 8192) throw new InvalidDataException();
                var text = File.ReadAllText(markerPath);
                var record = text.StartsWith('{') ? JsonSerializer.Deserialize<Record>(text)
                    ?? throw new InvalidDataException() : new Record(text, null);
                if (!Isolation.ValidName(record.Container)) throw new InvalidDataException();
                if (record.Profile is { } relative)
                {
                    var profile = ResolveProfile(root, relative);
                    if (Directory.Exists(profile))
                    {
                        using var guard = ProfileLease(profile);
                        Isolation.RestoreProfileAcl(record.Container, profile);
                    }
                }
                if (!Isolation.Recover(record.Container)) throw new IOException();
                foreach (var entry in directory.EnumerateFileSystemInfos().Where(e => e.Name is not ("lease" or "container")))
                    DeleteTree(entry);
                File.Delete(markerPath);
            }
            else
            {
                var remaining = directory.EnumerateFileSystemInfos().Where(e => e.Name != "lease").ToArray();
                if (remaining.Length != 0)
                {
                    // The old destructive recursive delete could leave only staged input.
                    // Adopt only the old broker's private layout with its explicit AppContainer
                    // READ grant. A lookalike directory or an unverifiable tree is left alone.
                    if (remaining is not [DirectoryInfo input] || input.Name != "input" ||
                        !IsLegacyInput(input)) return;
                    DeleteTree(input);
                }
            }
        }
        if (legacyLease is not null) File.Delete(leasePath);
        directory.Delete();
    }

    private static bool IsLegacyInput(DirectoryInfo input)
    {
        RequireOwned(input);
        var appGrant = input.GetAccessControl().GetAccessRules(true, false, typeof(SecurityIdentifier))
            .OfType<FileSystemAccessRule>()
            .Any(rule => rule.IdentityReference.Value.StartsWith("S-1-15-2-", StringComparison.Ordinal)
                && rule.AccessControlType == AccessControlType.Allow
                && (rule.FileSystemRights & FileSystemRights.ReadAndExecute) == FileSystemRights.ReadAndExecute
                && (rule.FileSystemRights & FileSystemRights.WriteData) == 0);
        if (!appGrant) return false;
        foreach (var entry in input.EnumerateFileSystemInfos())
        {
            if (entry is not DirectoryInfo staged || !Guid.TryParseExact(staged.Name, "N", out _)) return false;
            RequireOwned(staged);
            var files = staged.EnumerateFileSystemInfos().ToArray();
            if (files.Length > 1) return false;
            foreach (var file in files)
            {
                if (file is not FileInfo source || source.Length > 64 * 1024 * 1024) return false;
                RequireOwned(source);
                using var handle = File.OpenHandle(source.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                if (!GetFileInformationByHandle(handle, out var info) || info.Links != 1 || (info.Attributes & 0x400) != 0)
                    return false;
            }
        }
        return true;
    }

    private static void DeleteTree(FileSystemInfo entry)
    {
        if (IsLink(entry)) throw new IOException("A link remains in the viewer session.");
        if (entry is DirectoryInfo directory)
        {
            foreach (var child in directory.EnumerateFileSystemInfos()) DeleteTree(child);
            directory.Delete();
        }
        else entry.Delete();
    }

    private static bool SessionName(string path) => Path.GetFileName(path) is var name && name.StartsWith(Prefix, StringComparison.Ordinal)
        && Guid.TryParseExact(name[Prefix.Length..], "N", out _);

    private static bool Sharing(IOException error) => (error.HResult & 0xffff) is 32 or 33;
    private static bool IsLink(FileSystemInfo entry) => (entry.Attributes & FileAttributes.ReparsePoint) != 0;

    private static void RequireOwned(FileSystemInfo entry)
    {
        if (IsLink(entry)) throw new IOException("Invalid viewer recovery path.");
        using var identity = WindowsIdentity.GetCurrent();
        FileSystemSecurity security = entry is DirectoryInfo directory
            ? directory.GetAccessControl(AccessControlSections.Owner)
            : ((FileInfo)entry).GetAccessControl(AccessControlSections.Owner);
        var owner = security.GetOwner(typeof(SecurityIdentifier));
        if (!Equals(owner, identity.User) && !Equals(owner, identity.Owner))
            throw new IOException("The viewer recovery path has another owner.");
    }

    internal static void RequirePlainDirectory(string directory)
    {
        for (var at = new DirectoryInfo(directory); at is not null; at = at.Parent)
            if (at.Exists && IsLink(at)) throw new IOException("Links are not allowed in viewer storage.");
    }

    internal static string ResolveProfile(string root, string relative)
    {
        var pieces = relative.Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar]);
        if (pieces.Length != 3 || !Guid.TryParseExact(pieces[0], "D", out _) ||
            !Guid.TryParseExact(pieces[1], "D", out _) || pieces[2] != "profile")
            throw new IOException("Invalid retained viewer profile.");
        var profile = Path.Combine(root, pieces[0], pieces[1], pieces[2]);
        RequirePlainDirectory(profile);
        return profile;
    }

    internal static FileStream ProfileLease(string profile)
    {
        var lease = new FileInfo(Path.Combine(Path.GetDirectoryName(profile)!, "profile-lease"));
        if (lease.Exists && IsLink(lease)) throw new IOException("Invalid profile lease.");
        return File.Open(lease.FullName, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        internal uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh,
            Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation info);
}
