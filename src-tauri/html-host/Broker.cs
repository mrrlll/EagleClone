using System.IO.Pipes;
using System.Threading.Channels;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

internal static class Broker
{
    private const long InputLimit = 64 * 1024 * 1024;
    private const long OutputLimit = 32 * 1024 * 1024;
    private static readonly HashSet<string> OutputExtensions = new(StringComparer.Ordinal)
        { ".png", ".jpg", ".jpeg", ".webp", ".txt", ".json", ".csv" };

    internal static async Task Run(StreamReader commands, StreamWriter replies, string appDirectory, HostPackage? package)
    {
        var start = await Protocol.Read<Start>(commands) ?? throw new IOException();
        if (package is not null)
        {
            if (!start.DeferNavigation || start.ProtocolVersion != 0 || start.ExpectedRuntime is not null)
                throw new InvalidDataException("Invalid bundled host startup contract.");
            start = start with { ProtocolVersion = package.Protocol, ExpectedRuntime = package.Webview };
        }
        using var interrupted = new CancellationTokenSource();
        var requests = ReadParent(commands, interrupted);
        var resources = start.Resources.Select(item => new SafeFileHandle((nint)item.Handle, true)).ToArray();
        SessionRecovery.Recover(appDirectory);
        var run = Path.Combine(appDirectory, "session-" + Guid.NewGuid().ToString("N"));
        var library = Path.Combine(run, "host");
        var input = Path.Combine(run, "input");
        var output = Path.Combine(run, "output");
        SessionRecovery.RequirePlainDirectory(appDirectory);
        Directory.CreateDirectory(appDirectory);
        var retained = start.Profile.Length == 0 ? null : Path.GetRelativePath(appDirectory, start.Profile);
        var profile = retained is null ? Path.Combine(run, "profile") : SessionRecovery.ResolveProfile(appDirectory, retained);
        var container = Isolation.NewName();
        var record = new SessionRecovery.Record(container, retained);
        var cleaned = false;
        try
        {
            using var lease = SessionRecovery.Begin(run, record);
            try
            {
                Directory.CreateDirectory(library);
                Directory.CreateDirectory(input);
                Directory.CreateDirectory(output);
                Directory.CreateDirectory(profile);
                var guestExe = package?.CopyTo(library)
#if DEBUG
                    ?? CopyHost(library)
#endif
                    ?? throw new InvalidDataException("Missing bundled host.");
                using var profileLease = retained is null ? null : SessionRecovery.ProfileLease(profile);
                using var isolation = new Isolation(container);
                using var stopGuest = interrupted.Token.Register(isolation.CancelJob);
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
#if DEBUG
                    var netLog = start.TraceLoopback ? Path.Combine(output, "net-log.json") : null;
                    start = start with { NetLog = netLog };
#endif
                    await Protocol.Send(guestInput, start with { Profile = profile });
                    var opened = await ReadGuest(guestOutput, 50);
                    if (!opened.Ok)
                    {
                        await Protocol.Send(replies, opened);
                        return;
                    }
                    if (opened.Window == 0) throw new IOException(opened.Text);
                    Native.GetWindowThreadProcessId((nint)opened.Window, out var owner);
                    if (owner != isolation.ProcessId) throw new IOException();
                    var childWindow = (nint)opened.Window;
                    string? currentOutput = null;
                    var activated = !start.DeferNavigation;
                    await Protocol.Send(replies, new Reply(true));
                    await foreach (var request in requests.ReadAllAsync())
                    {
                        if (request.Op == "stop") break;
                        Reply reply;
                        switch (request.Op)
                        {
                            case "mount":
                                reply = new Reply(Native.Place(childWindow, request));
                                if (reply.Ok && !activated && request.Width > 0 && request.Height > 0 && Native.IsWindowVisible(childWindow))
                                {
                                    await Protocol.Send(guestInput, new Request("activate"));
                                    reply = await ReadGuest(guestOutput, 45);
                                    activated = reply.Ok;
                                }
                                if (reply.Ok && activated) reply = reply with { Event = "ready" };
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
                            case "crash-test":
                                System.Diagnostics.Process.GetCurrentProcess().Kill();
                                return;
                            case "placement":
                            case "native-click":
                                reply = Native.Observe(childWindow, request);
                                break;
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
                            case "input-begin":
                            case "input-discard":
                            case "discard-output":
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
#if DEBUG
                    if (netLog is not null && File.Exists(netLog))
                        File.Copy(netLog, Path.Combine(appDirectory, "trace-" + Guid.NewGuid().ToString("N") + ".json"));
#endif
                }
                finally
                {
                    isolation.Stop();
                }
            }
            finally
            {
                foreach (var file in resources) file.Dispose();
                for (var attempt = 0; attempt < 4 && !cleaned; ++attempt)
                {
                    try { SessionRecovery.Clean(appDirectory, run, record); cleaned = true; }
                    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                    {
                        if (attempt == 3) throw;
                        await Task.Delay(200);
                    }
                }
            }
        }
        finally
        {
            if (cleaned) File.Delete(SessionRecovery.Journal(run));
        }
    }

    private static ChannelReader<Request> ReadParent(StreamReader input, CancellationTokenSource interrupted)
    {
        var queue = Channel.CreateBounded<Request>(4);
        _ = Task.Run(async () =>
        {
            var graceful = false;
            try
            {
                while (await Protocol.Read<Request>(input) is { } request)
                {
                    await queue.Writer.WriteAsync(request);
                    if (request.Op == "stop")
                    {
                        graceful = true;
                        break;
                    }
                }
            }
            catch (IOException) { }
            finally
            {
                queue.Writer.TryComplete();
                if (!graceful)
                {
                    try { interrupted.Cancel(); }
                    catch (ObjectDisposedException) { }
                }
            }
        });
        return queue.Reader;
    }

#if DEBUG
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
#endif

    private static async Task<Reply> ReadGuest(StreamReader output, int timeout = 8) =>
        await Protocol.Read<Reply>(output).WaitAsync(TimeSpan.FromSeconds(timeout)) ?? throw new IOException();

    private static async Task<Reply> SupplyFile(Request request, string directory, StreamWriter toGuest, StreamReader fromGuest)
    {
        if (request.Window == 0)
        {
            await Protocol.Send(toGuest, new Request("input", Ticket: request.Ticket));
            return await ReadGuest(fromGuest);
        }

        using var handle = new SafeFileHandle((nint)request.Window, true);
        var name = request.Text ?? "";
        if (name.Length is 0 or > 240 || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            name != Path.GetFileName(name) || name is "." or "..")
            return await RejectInput(request, "ファイル名が正しくありません。", toGuest, fromGuest);
        string? instance = null;
        string? staged = null;
        var error = "入力ファイルを準備できませんでした。";
        try
        {
            var size = RandomAccess.GetLength(handle);
            if (size > InputLimit) error = "入力は64 MiBまでです。";
            else
            {
                instance = Directory.CreateDirectory(Path.Combine(directory, Guid.NewGuid().ToString("N"))).FullName;
                var candidate = Path.Combine(instance, name);
                await using (var target = new FileStream(candidate, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                await using (var source = new ResourceStream(handle, 0, size))
                    await source.CopyToAsync(target);
                staged = candidate;
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            RemoveStaged(instance);
        }
        if (staged is null) return await RejectInput(request, error, toGuest, fromGuest);
        await Protocol.Send(toGuest, new Request("input", staged, Ticket: request.Ticket));
        var reply = await ReadGuest(fromGuest);
        if (!reply.Ok) RemoveStaged(instance);
        return reply;
    }

    private static async Task<Reply> RejectInput(Request request, string reason, StreamWriter toGuest, StreamReader fromGuest)
    {
        await Protocol.Send(toGuest, new Request("input", Ticket: request.Ticket));
        await ReadGuest(fromGuest);
        return new Reply(false, reason);
    }

    private static void RemoveStaged(string? instance)
    {
        if (instance is null) return;
        try { Directory.Delete(instance, recursive: true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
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
            if (width == 0 || height == 0) { ShowWindow(child, 0); return true; }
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

#if DEBUG
        internal static Reply Observe(nint child, Request request)
        {
            if (!GetWindowRect(child, out var rect)) return new Reply(false);
            var point = new Point { X = rect.Left + request.X, Y = rect.Top + request.Y };
            var target = WindowFromPoint(point);
            var visible = IsWindowVisible(child);
            var hit = target == child || IsChild(child, target);
            if (request.Op == "native-click")
            {
                if (!visible || !hit || !ScreenToClient(target, ref point)) return new Reply(false, "作品面がマウスの位置にありません。");
                var lparam = (nint)((point.Y << 16) | (point.X & 0xffff));
                if (!PostMessageW(target, 0x0200, 0, lparam) ||
                    !PostMessageW(target, 0x0201, 1, lparam) || !PostMessageW(target, 0x0202, 0, lparam))
                    return new Reply(false, "マウス入力を送れません。");
            }
            var parent = GetParent(child);
            var origin = new Point();
            if (parent != 0) ClientToScreen(parent, ref origin);
            return new Reply(true, Metrics: new {
                child = (long)child, parent = (long)parent, visible, hit,
                x = rect.Left - origin.X, y = rect.Top - origin.Y,
                width = rect.Right - rect.Left, height = rect.Bottom - rect.Top
            });
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Point { internal int X, Y; }
        [DllImport("user32")] private static extern bool GetWindowRect(nint hwnd, out Rect rect);
        [DllImport("user32")] private static extern bool IsChild(nint parent, nint child);
        [DllImport("user32")] private static extern nint WindowFromPoint(Point point);
        [DllImport("user32")] private static extern bool ScreenToClient(nint hwnd, ref Point point);
        [DllImport("user32")] private static extern bool ClientToScreen(nint hwnd, ref Point point);
        [DllImport("user32", ExactSpelling=true)]
        private static extern bool PostMessageW(nint hwnd, uint message, nint w, nint l);
#endif
        [DllImport("user32")]
        internal static extern bool IsWindowVisible(nint hwnd);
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
