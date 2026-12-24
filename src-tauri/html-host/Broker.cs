using System.IO.Pipes;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

internal static class Broker
{
    private const long InputLimit = 64 * 1024 * 1024;
    private const long OutputLimit = 32 * 1024 * 1024;
    private static readonly HashSet<string> OutputExtensions = new(StringComparer.Ordinal)
        { ".png", ".jpg", ".jpeg", ".webp", ".txt", ".json", ".csv" };

    internal static async Task Run(StreamReader commands, StreamWriter replies, string appDirectory)
    {
        var start = await Protocol.Read<Start>(commands) ?? throw new IOException();
        var resources = start.Resources.Select(item => new SafeFileHandle((nint)item.Handle, true)).ToArray();
        RecoverSessions(appDirectory);
        var run = Path.Combine(appDirectory, "session-" + Guid.NewGuid().ToString("N"));
        var library = Path.Combine(run, "host");
        var input = Path.Combine(run, "input");
        var output = Path.Combine(run, "output");
        var profile = start.Profile.Length == 0 ? Path.Combine(run, "profile") : start.Profile;
        try
        {
            Directory.CreateDirectory(run);
            using var lease = new FileStream(Path.Combine(run, "lease"), FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
            Directory.CreateDirectory(library);
            Directory.CreateDirectory(input);
            Directory.CreateDirectory(output);
            Directory.CreateDirectory(profile);
            var guestExe = CopyHost(library);
            using (var isolation = new Isolation())
            {
                File.WriteAllText(Path.Combine(run, "container"), isolation.ProfileName);
                isolation.Grant(library, System.Security.AccessControl.FileSystemRights.ReadAndExecute);
                isolation.Grant(input, System.Security.AccessControl.FileSystemRights.ReadAndExecute);
                isolation.Grant(output, System.Security.AccessControl.FileSystemRights.Modify);
                isolation.Grant(profile, System.Security.AccessControl.FileSystemRights.Modify);
                try
                {
                    using var send = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable);
                    using var receive = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
                    var allowed = new List<nint> { send.ClientSafePipeHandle.DangerousGetHandle(), receive.ClientSafePipeHandle.DangerousGetHandle() };
                    foreach (var file in resources)
                    {
                        if (!Native.SetHandleInformation(file, 1, 1)) throw new IOException();
                        allowed.Add(file.DangerousGetHandle());
                    }
                    isolation.Launch(guestExe, library, send.GetClientHandleAsString(),
                        receive.GetClientHandleAsString(), allowed.ToArray());
                    send.DisposeLocalCopyOfClientHandle();
                    receive.DisposeLocalCopyOfClientHandle();
                    using var guestInput = new StreamWriter(send) { AutoFlush = true };
                    using var guestOutput = new StreamReader(receive);
                    await Protocol.Send(guestInput, start with { Profile = profile });
                    var opened = await ReadGuest(guestOutput, 50);
                    if (!opened.Ok || opened.Window == 0) throw new IOException(opened.Text);
                    Native.GetWindowThreadProcessId((nint)opened.Window, out var owner);
                    if (owner != isolation.ProcessId) throw new IOException();
                    var childWindow = (nint)opened.Window;
                    string? currentOutput = null;
                    await Protocol.Send(replies, new Reply(true));
                    while (await Protocol.Read<Request>(commands) is { } request)
                    {
                        if (request.Op == "stop") break;
                        Reply reply;
                        switch (request.Op)
                        {
                            case "mount":
                                reply = new Reply(Native.Place(childWindow, request));
                                break;
                            case "input":
                                reply = await SupplyFile(request, input, guestInput, guestOutput);
                                break;
                            case "arm-output":
                                var nextOutput = Directory.CreateDirectory(Path.Combine(output, Guid.NewGuid().ToString("N"))).FullName;
                                await Protocol.Send(guestInput, new Request("arm-output", nextOutput));
                                reply = await ReadGuest(guestOutput);
                                if (reply.Ok)
                                {
                                    if (currentOutput is not null) Directory.Delete(currentOutput, recursive: true);
                                    currentOutput = nextOutput;
                                }
                                else Directory.Delete(nextOutput);
                                break;
                            case "save-output":
                                reply = await SaveOutput(request, currentOutput ?? throw new IOException(), guestInput, guestOutput);
                                break;
    #if DEBUG
                            case "snapshot":
                                var snapshot = Path.Combine(output, Guid.NewGuid().ToString("N") + ".png");
                                using (var result = new SafeFileHandle((nint)request.Window, true))
                                {
                                    await Protocol.Send(guestInput, new Request("snapshot", snapshot));
                                    reply = await ReadGuest(guestOutput);
                                    if (reply.Ok)
                                    {
                                        await using var source = File.OpenRead(snapshot);
                                        await using var target = new FileStream(result, FileAccess.Write);
                                        await source.CopyToAsync(target);
                                    }
                                }
                                File.Delete(snapshot);
                                break;
                            case "measure":
                            case "test-copy":
                            case "test-input":
                            case "test-output":
                            case "test-output-status":
    #endif
                            case "status":
                            case "find":
                            case "find-next":
                            case "find-previous":
                            case "zoom":
                            case "reload":
                            case "back":
                            case "forward":
                            case "take-link":
                                await Protocol.Send(guestInput, request with { Window = 0 });
                                reply = await ReadGuest(guestOutput, request.Op == "reload" ? 45 : 8);
                                break;
                            default:
                                reply = new Reply(false);
                                break;
                        }
                        await Protocol.Send(replies, reply);
                    }

                    Native.ShowWindow(childWindow, 0);
                    await Protocol.Send(guestInput, new Request("stop"));
                    isolation.WaitForExit();
                }
                finally
                {
                    if (start.Profile.Length != 0) isolation.Revoke(profile);
                }
            }
        }
        finally
        {
            foreach (var file in resources) file.Dispose();
            for (var attempt = 0; attempt < 8 && Directory.Exists(run); ++attempt)
            {
                try { Directory.Delete(run, recursive: true); }
                catch (IOException) { await Task.Delay(200); }
                catch (UnauthorizedAccessException) { await Task.Delay(200); }
            }
        }
    }

    private static void RecoverSessions(string directory)
    {
        Directory.CreateDirectory(directory);
        foreach (var path in Directory.EnumerateDirectories(directory, "session-*"))
        {
            var name = Path.GetFileName(path);
            if (!Guid.TryParseExact(name["session-".Length..], "N", out _)
                || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                continue;

            try
            {
                // A live broker holds this lease from before granting any ACLs.
                using (File.Open(Path.Combine(path, "lease"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                {
                    var marker = Path.Combine(path, "container");
                    if (File.Exists(marker)) Isolation.Recover(File.ReadAllText(marker));
                }
                Directory.Delete(path, recursive: true);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static string CopyHost(string directory)
    {
        var root = AppContext.BaseDirectory;
        foreach (var name in new[]
        {
            "HtmlHost.exe", "HtmlHost.dll", "HtmlHost.deps.json", "HtmlHost.runtimeconfig.json",
            "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll"
        })
            File.Copy(Path.Combine(root, name), Path.Combine(directory, name));
        return Path.Combine(directory, "HtmlHost.exe");
    }

    private static async Task<Reply> ReadGuest(StreamReader output, int timeout = 8) =>
        await Protocol.Read<Reply>(output).WaitAsync(TimeSpan.FromSeconds(timeout)) ?? throw new IOException();

    private static async Task<Reply> SupplyFile(Request request, string directory, StreamWriter toGuest, StreamReader fromGuest)
    {
        if (request.Window == 0)
        {
            await Protocol.Send(toGuest, new Request("input"));
            return await ReadGuest(fromGuest);
        }

        using var handle = new SafeFileHandle((nint)request.Window, true);
        var name = request.Text ?? "";
        if (name.Length is 0 or > 240 || name != Path.GetFileName(name) || name == "." || name == "..")
            return new Reply(false, "ファイル名が正しくありません。");
        var size = RandomAccess.GetLength(handle);
        if (size > InputLimit) return new Reply(false, "入力は64 MiBまでです。");
        var instance = Directory.CreateDirectory(Path.Combine(directory, Guid.NewGuid().ToString("N")));
        var staged = Path.Combine(instance.FullName, name);
        await using (var target = new FileStream(staged, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        await using (var source = new ResourceStream(handle, 0, size))
            await source.CopyToAsync(target);
        await Protocol.Send(toGuest, new Request("input", staged));
        var reply = await ReadGuest(fromGuest);
        if (!reply.Ok) Directory.Delete(instance.FullName, recursive: true);
        return reply;
    }

    private static async Task<Reply> SaveOutput(Request request, string directory, StreamWriter toGuest, StreamReader fromGuest)
    {
        using var handle = new SafeFileHandle((nint)request.Window, true);
        await Protocol.Send(toGuest, new Request("take-output"));
        var guest = await ReadGuest(fromGuest);
        var candidate = guest.Text ?? "";
        var extension = Path.GetExtension(candidate);
        if (!guest.Ok || !OutputExtensions.Contains(extension) ||
            candidate != Path.Combine(directory, "output" + extension))
            return new Reply(false, "保存できる生成物がありません。");
        if ((File.GetAttributes(candidate) & FileAttributes.ReparsePoint) != 0)
            return new Reply(false, "生成物の形式を確認できません。");
        using (var source = File.Open(candidate, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            if (source.Length > OutputLimit) return new Reply(false, "生成物のサイズを確認できません。");
            await using var target = new FileStream(handle, FileAccess.Write);
            await source.CopyToAsync(target);
            await target.FlushAsync();
        }
        File.Delete(candidate);
        return new Reply(true);
    }

    private static class Native
    {
        internal static bool Place(nint child, Request request)
        {
            if (request.Width == 0 || request.Height == 0) { ShowWindow(child, 0); return true; }
            var parent = (nint)request.Window;
            if (parent == 0 || request.Width < 0 || request.Height < 0 || !GetClientRect(parent, out var client))
                return false;
            var left = Math.Clamp(request.X, 0, client.Right);
            var top = Math.Clamp(request.Y, 0, client.Bottom);
            var width = Math.Clamp(request.Width, 0, client.Right - left);
            var height = Math.Clamp(request.Height, 0, client.Bottom - top);
            if (width == 0 || height == 0) return true;
            if (GetParent(child) != parent)
            {
                ShowWindow(child, 0);
                var style = GetWindowLongW(child, -16);
                SetWindowLongW(child, -16, (style & ~unchecked((int)0x80CF0000)) | 0x40000000);
                SetParent(child, parent);
                if (GetParent(child) != parent) return false;
            }
            return SetWindowPos(child, 0, left, top, width, height, 0x0010 | 0x0040);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Rect { internal int Left, Top, Right, Bottom; }
        [DllImport("kernel32", SetLastError=true)]
        internal static extern bool SetHandleInformation(SafeFileHandle handle, uint mask, uint flags);
        [DllImport("user32")]
        internal static extern bool ShowWindow(nint window, int command);
        [DllImport("user32")]
        internal static extern uint GetWindowThreadProcessId(nint window, out uint process);
        [DllImport("user32")]
        private static extern nint SetParent(nint child, nint parent);
        [DllImport("user32")]
        private static extern nint GetParent(nint child);
        [DllImport("user32", ExactSpelling=true)]
        private static extern int GetWindowLongW(nint window, int index);
        [DllImport("user32", ExactSpelling=true)]
        private static extern int SetWindowLongW(nint window, int index, int value);
        [DllImport("user32")]
        private static extern bool GetClientRect(nint window, out Rect rect);
        [DllImport("user32")]
        private static extern bool SetWindowPos(nint window, nint after, int x, int y, int width, int height, uint flags);
    }
}
