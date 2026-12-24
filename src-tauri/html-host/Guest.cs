using System.Diagnostics;
using System.Globalization;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

internal sealed class Guest : Form
{
    private const string GuardPage = "__eagleclone_guard";
    private const string GuardHtml = "<!doctype html><input type=file><input type=file webkitdirectory>";
    private const string ResponseHeaders =
        "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n" +
        "Permissions-Policy: camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), display-capture=()\r\n" +
        "Content-Security-Policy: default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' blob:; " +
        "worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n";

    private readonly StreamReader commands;
    private readonly StreamWriter replies;
    private CoreWebView2Controller controller = null!;
    private string? accelerator;
    private bool findOpen;
    private readonly Dictionary<string, (Resource Spec, SafeFileHandle File)> resources = new(StringComparer.Ordinal);
    private readonly TaskCompletionSource browserExited = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly HashSet<string> deniedResources = new(StringComparer.Ordinal);
    private string origin = "";
    private string entry = "";
    private string? authorizedNavigation;
    private string? frameId;
    private int navigation;
    private ulong acceptedNavigation;
    private record Choice(int Node, int Navigation, string Frame, string Ticket);
    private Choice? chooser;
    private Choice? claimedInput;
    private CoreWebView2 core = null!;
    private CoreWebView2Environment environment = null!;
    private bool ready;
    private bool stopping;
    private bool historyNavigation;
    private string? armedDownload;
    private DateTime downloadDeadline;
    private string? finishedDownload;
    private string? externalLink;
    private bool copyingOutput;
    private bool outputFailed;
    private string? navigationFailure;
    private sealed class WorkLoadException(string message, Exception? cause = null) : IOException(message, cause);
#if DEBUG
    private string? downloadProbe;
#endif

    internal Guest(StreamReader commands, StreamWriter replies)
    {
        this.commands = commands;
        this.replies = replies;
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(-10000, -10000, 640, 480);
        ClientSizeChanged += (_, _) => UpdateViewportBounds();
        LocationChanged += (_, _) => controller?.NotifyParentWindowPositionChanged();
        Shown += async (_, _) => await Run();
    }

    private async Task Run()
    {
        try
        {
            var start = await Protocol.Read<Start>(commands) ?? throw new IOException();
            await Configure(start);
            await Protocol.Send(replies, new Reply(true, Window: Handle));
            while (await Protocol.Read<Request>(commands) is { } request)
            {
                if (request.Op == "stop") break;
                var reply = await Dispatch(request);
                await Protocol.Send(replies, reply);
            }
        }
        catch (Exception error)
        {
            var message = error is WorkLoadException
                ? "HTML の読み込みに失敗しました。"
                : "HTML ビューアーの隔離を確認できませんでした。";
#if DEBUG
            message += " " + error.GetType().Name + " " + error.Message;
#endif
            try { await Protocol.Send(replies, new Reply(false, message)); }
            catch (IOException) { }
        }
        finally
        {
            stopping = true;
            controller?.Close();
            foreach (var (_, file) in resources.Values) file.Dispose();
            if (core != null)
            {
                try { await browserExited.Task.WaitAsync(TimeSpan.FromSeconds(4)); }
                catch (TimeoutException) { }
            }
            Close();
        }
    }

    private async Task Configure(Start start)
    {
        origin = start.Origin;
        entry = start.Entry;
#if !DEBUG
        if (start.ProtocolVersion != 1 || start.ExpectedRuntime is null || !start.DeferNavigation)
            throw new InvalidDataException("Invalid guest startup contract.");
#endif
        foreach (var resource in start.Resources)
        {
            var handle = new SafeFileHandle((nint)resource.Handle, ownsHandle: true);
            resources.Add(resource.Key, (resource, handle));
        }

        var scheme = new CoreWebView2CustomSchemeRegistration("work")
        {
            HasAuthorityComponent = true,
            TreatAsSecure = false
        };
        scheme.AllowedOrigins.Add(origin.TrimEnd('/'));
        var options = new CoreWebView2EnvironmentOptions(customSchemeRegistrations: [scheme]);
        options.ExclusiveUserDataFolderAccess = true;
#if DEBUG
        // Only the synthetic loopback test uses this browser diagnostic.
        if (start.TraceLoopback && start.NetLog is { } netLog)
            options.AdditionalBrowserArguments = "--log-net-log=\"" + netLog + "\"";
#endif
        environment = await CoreWebView2Environment.CreateAsync(null, start.Profile, options);
        if (start.ExpectedRuntime is { } version && environment.BrowserVersionString != version)
            throw new InvalidOperationException("WebView2 Runtime changed after the package check.");
        environment.BrowserProcessExited += (_, _) => browserExited.TrySetResult();
        controller = await environment.CreateCoreWebView2ControllerAsync(Handle);
        controller.AllowExternalDrop = false;
        controller.AcceleratorKeyPressed += HandleAccelerator;
        core = controller.CoreWebView2;
        UpdateViewportBounds();
        var sidText = GetAppContainerSid(environment);
        if (!environment.GetProcessInfos().Any(info => info.ProcessId == core.BrowserProcessId)
            || environment.GetProcessInfos().Any(info => !Isolation.CheckChild((uint)info.ProcessId, sidText)))
            throw new InvalidOperationException();
#if !DEBUG
        environment.ProcessInfosChanged += (_, _) =>
        {
            try
            {
                if (!stopping && environment.GetProcessInfos().Any(info => !Isolation.CheckChild((uint)info.ProcessId, sidText)))
                    Close();
            }
            catch { Close(); }
        };
#endif

        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsBuiltInErrorPageEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.FrameNavigationStarting += (_, e) => e.Cancel = true;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        core.PermissionRequested += (_, e) => { e.State = CoreWebView2PermissionState.Deny; e.SavesInProfile = false; };
        core.ContainsFullScreenElementChanged += (_, _) => { if (core.ContainsFullScreenElement) Close(); };
        core.ProcessFailed += (_, _) => { if (!stopping) Close(); };
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) => Respond(e);
        core.NavigationStarting += (_, e) =>
        {
            var key = Key(e.Uri);
            var authorizedHistory = historyNavigation;
            historyNavigation = false;
            if (e.IsRedirected || key is null ||
                (key != authorizedNavigation && (!ready || (!e.IsUserInitiated && !authorizedHistory) || !IsHtml(key))))
            {
                e.Cancel = true;
                if (ready && e.IsUserInitiated && !e.IsRedirected && e.Uri.Length < 2048 &&
                    Uri.TryCreate(e.Uri, UriKind.Absolute, out var target) &&
                    target.Scheme is "http" or "https" && string.IsNullOrEmpty(target.UserInfo))
                    externalLink = e.Uri;
                return;
            }
            externalLink = null;
            navigationFailure = null;
            authorizedNavigation = null;
            chooser = null;
            claimedInput = null;
            armedDownload = null;
            finishedDownload = null;
            frameId = null;
            navigation++;
            acceptedNavigation = e.NavigationId;
        };
        core.NavigationCompleted += async (_, e) =>
        {
            if (!ready || e.NavigationId != acceptedNavigation) return;
            try
            {
                if (!e.IsSuccess || e.HttpStatusCode >= 400)
                {
                    navigationFailure = $"HTML の読み込みに失敗しました（{e.WebErrorStatus}, HTTP {e.HttpStatusCode}）。";
                    return;
                }
                if (!Isolation.CheckChild(core.BrowserProcessId, sidText)) throw new IOException();
                await Cdp("Page.setInterceptFileChooserDialog", new { enabled = true });
                await CheckFrame();
            }
            catch { Close(); }
        };
        core.DownloadStarting += (_, e) => HandleDownload(e);
        var events = core.GetDevToolsProtocolEventReceiver("Page.fileChooserOpened");
        var guardChooser = NewProbe();
        static TaskCompletionSource<(string Mode, int Node)> NewProbe() => new(TaskCreationOptions.RunContinuationsAsynchronously);
        events.DevToolsProtocolEventReceived += async (_, e) =>
        {
            try
            {
                using var data = JsonDocument.Parse(e.ParameterObjectAsJson);
                var node = data.RootElement.GetProperty("backendNodeId").GetInt32();
                var frame = data.RootElement.GetProperty("frameId").GetString();
                var mode = data.RootElement.GetProperty("mode").GetString() ?? "";
                if (!ready) { guardChooser.TrySetResult((mode, node)); return; }
                var current = navigation;
                if (chooser is null && claimedInput is null && frame is not null && frame == frameId && mode == "selectSingle"
                    && await IsSingleInput(node) && navigation == current && frame == frameId && chooser is null && claimedInput is null)
                    chooser = new Choice(node, current, frame, Guid.NewGuid().ToString("N"));
                else
                    await SetInput(node, []);
            }
            catch { Close(); }
        };

        await core.AddScriptToExecuteOnDocumentCreatedAsync("""
            (() => {
                for (let target = window; target; target = Object.getPrototypeOf(target)) {
                    const descriptor = Object.getOwnPropertyDescriptor(target, "print");
                    if (descriptor?.configurable)
                        Object.defineProperty(target, "print", {
                            value: () => undefined, writable: false, configurable: false
                        });
                }
            })();
            """);
        await Cdp("Page.enable", new { enableFileChooserOpenedEvent = true });
        await Cdp("DOM.enable", new { });
        await Cdp("Page.setInterceptFileChooserDialog", new { enabled = true });
        await Navigate(GuardPage);
        await CheckFrame();
        var secure = await core.ExecuteScriptAsync("""
            !isSecureContext && typeof showOpenFilePicker === "undefined" &&
            typeof showSaveFilePicker === "undefined" && typeof showDirectoryPicker === "undefined" &&
            typeof navigator.storage?.getDirectory === "undefined"
            """);
        if (secure != "true") throw new InvalidOperationException();
        await Cdp("Runtime.evaluate", new { expression = "document.querySelector('input').showPicker()", userGesture = true });
        var probe = await guardChooser.Task.WaitAsync(TimeSpan.FromSeconds(4));
        if (probe.Mode != "selectSingle" || !await IsSingleInput(probe.Node)) throw new InvalidOperationException();
        await SetInput(probe.Node, []);
        guardChooser = NewProbe();
        await Cdp("Runtime.evaluate", new { expression = "document.querySelector('input[webkitdirectory]').showPicker()", userGesture = true });
        var folder = await guardChooser.Task.WaitAsync(TimeSpan.FromSeconds(4));
        if (await IsSingleInput(folder.Node)) throw new InvalidOperationException();
        await SetInput(folder.Node, []);
        if (environment.GetProcessInfos().Any(info => !Isolation.CheckChild((uint)info.ProcessId, sidText)))
            throw new InvalidOperationException();
        if (!start.DeferNavigation) await StartWork();
    }

    private async Task StartWork()
    {
        if (ready) return;
        if (!IsHtml(entry)) throw new WorkLoadException("The approved HTML entry is missing.");
        ready = true;
        await Navigate(entry);
        await CheckFrame();
    }

    private void UpdateViewportBounds()
    {
        if (controller is not null) controller.Bounds = ClientRectangle;
    }

    private void HandleAccelerator(object? sender, CoreWebView2AcceleratorKeyPressedEventArgs e)
    {
        if (e.KeyEventKind is not (CoreWebView2KeyEventKind.KeyDown or CoreWebView2KeyEventKind.SystemKeyDown)) return;
        var control = (ModifierKeys & Keys.Control) != 0;
        var command = ((Keys)e.VirtualKey, control) switch
        {
            (Keys.F, true) => "search-focus",
            (Keys.F3, _) => (ModifierKeys & Keys.Shift) == 0 ? "find-next" : "find-previous",
            (Keys.F6, _) => "frame-focus",
            (Keys.Escape, _) when findOpen => "escape",
            (Keys.F12 or Keys.F11, _) => "blocked",
            (Keys.P or Keys.S or Keys.O or Keys.U, true) => "blocked",
            _ => null
        };
        if (command is null) return;
        e.Handled = true;
        if (command != "blocked") accelerator = command;
    }

    private static SecurityIdentifier GetAppContainerSid(CoreWebView2Environment _)
        => new(Environment.GetEnvironmentVariable("EAGLECLONE_HTML_GUEST_SID") ?? throw new InvalidOperationException());

    private async Task Navigate(string key)
    {
        var completed = new TaskCompletionSource<CoreWebView2NavigationCompletedEventArgs>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Done(object? sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e.NavigationId == acceptedNavigation) completed.TrySetResult(e);
        }
        core.NavigationCompleted += Done;
        try
        {
            authorizedNavigation = key;
            core.Navigate(origin + key);
            var result = await completed.Task.WaitAsync(TimeSpan.FromSeconds(40));
            if (!result.IsSuccess || result.HttpStatusCode >= 400)
                throw new WorkLoadException($"Navigation: {result.WebErrorStatus}, HTTP {result.HttpStatusCode}");
        }
        catch (TimeoutException error) when (ready) { throw new WorkLoadException("Navigation timed out.", error); }
        catch (WorkLoadException error) when (!ready) { throw new IOException("Isolation guard navigation failed.", error); }
        finally { core.NavigationCompleted -= Done; }
    }

    private async Task CheckFrame()
    {
        var sequence = navigation;
        using var value = JsonDocument.Parse(await Cdp("Page.getFrameTree", new { }));
        var tree = value.RootElement.GetProperty("frameTree");
        if (tree.TryGetProperty("childFrames", out var childFrames) && childFrames.GetArrayLength() != 0)
            throw new InvalidOperationException();
        if (sequence == navigation)
            frameId = tree.GetProperty("frame").GetProperty("id").GetString();
    }

    private Task<string> Cdp(string method, object parameter) =>
        core.CallDevToolsProtocolMethodAsync(method, JsonSerializer.Serialize(parameter));

    private async Task<bool> IsSingleInput(int node)
    {
        using var reply = JsonDocument.Parse(await Cdp("DOM.describeNode", new { backendNodeId = node }));
        var element = reply.RootElement.GetProperty("node");
        if (element.GetProperty("nodeName").GetString() != "INPUT" || !element.TryGetProperty("attributes", out var attributes))
            return false;
        var values = attributes.EnumerateArray().Select(a => a.GetString()).ToArray();
        string? type = null;
        for (var i = 0; i + 1 < values.Length; i += 2)
        {
            if (values[i] is "multiple" or "webkitdirectory") return false;
            if (values[i] == "type") type = values[i + 1];
        }
        return string.Equals(type, "file", StringComparison.OrdinalIgnoreCase);
    }

    private Task<string> SetInput(int node, string[] paths) =>
        Cdp("DOM.setFileInputFiles", new { backendNodeId = node, files = paths });

    private bool IsHtml(string key) => resources.TryGetValue(key, out var value) && value.Spec.Mime == "text/html";

    private string? Key(string url)
    {
        if (!url.StartsWith(origin, StringComparison.Ordinal)) return null;
        var path = url[origin.Length..].Split('?', '#')[0];
        if (path.Length is 0 or > 8192) return null;
        // Match one canonical encoding of a file name. Never translate a resource
        // request into an operating-system path.
        var parts = new List<string>();
        foreach (var segment in path.Split('/'))
        {
            var decoded = Uri.UnescapeDataString(segment);
            if (decoded.Length == 0 || decoded is "." or ".." || decoded.EndsWith('.') || decoded.EndsWith(' ')
                || decoded.IndexOfAny(['/', '\\', ':', '%', '\0']) >= 0
                || !string.Equals(Uri.EscapeDataString(decoded), segment, StringComparison.OrdinalIgnoreCase))
                return null;
            parts.Add(Uri.EscapeDataString(decoded));
        }
        return string.Join('/', parts);
    }

    private void Respond(CoreWebView2WebResourceRequestedEventArgs e)
    {
        var key = Key(e.Request.Uri);
        var method = e.Request.Method;
        if (!ready && key == GuardPage && method == "GET")
        {
            var guard = new MemoryStream(Encoding.UTF8.GetBytes(GuardHtml), writable: false);
            e.Response = environment.CreateWebResourceResponse(guard, 200, "OK", ResponseHeaders + "Content-Type: text/html");
            return;
        }
        if (ready && key is not null && method is "GET" or "HEAD" && resources.TryGetValue(key, out var resource))
        {
            var size = resource.Spec.Length;
            var offset = 0L;
            var length = size;
            var status = 200;
            var headers = ResponseHeaders + $"Content-Type: {resource.Spec.Mime}\r\n";
            if ((resource.Spec.Mime.StartsWith("audio/") || resource.Spec.Mime.StartsWith("video/"))
                && e.Request.Headers.Contains("Range"))
            {
                if (!ReadRange(e.Request.Headers.GetHeader("Range"), size, out offset, out length))
                {
                    e.Response = environment.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", headers + $"Content-Range: bytes */{size}");
                    return;
                }
                status = 206;
                headers += $"Content-Range: bytes {offset}-{offset + length - 1}/{size}\r\n";
            }
            Stream? stream = method == "HEAD" ? null : new ResourceStream(resource.File, offset, length);
            e.Response = environment.CreateWebResourceResponse(stream, status, status == 200 ? "OK" : "Partial Content",
                headers + $"Content-Length: {length}");
            return;
        }
        if (key is not null && deniedResources.Count < 200 && key != "favicon.ico")
            deniedResources.Add(Uri.UnescapeDataString(key));
        e.Response = environment.CreateWebResourceResponse(null, 403, "Forbidden", ResponseHeaders);
    }

    private static bool ReadRange(string header, long size, out long start, out long length)
    {
        start = length = 0;
        if (size <= 0 || !header.StartsWith("bytes=", StringComparison.Ordinal)) return false;
        var range = header[6..].Split('-');
        if (range.Length != 2) return false;
        static bool Parse(string digits, out long value) =>
            long.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out value);
        if (range[0] == "")
        {
            if (!Parse(range[1], out var suffix) || suffix <= 0) return false;
            length = Math.Min(size, suffix);
            start = size - length;
            return true;
        }
        if (!Parse(range[0], out start) || start >= size) return false;
        if (range[1] == "") { length = size - start; return true; }
        if (!Parse(range[1], out var end) || end < start) return false;
        length = Math.Min(size - 1, end) - start + 1;
        return true;
    }

    private async void HandleDownload(CoreWebView2DownloadStartingEventArgs e)
    {
        // Chromium's download writer can be denied by AppContainer. Always
        // cancel that write. Only an armed same-work Blob may be copied by
        // the isolated host into its own output directory.
        var directory = armedDownload;
        armedDownload = null;
        var operation = e.DownloadOperation;
        var extension = Path.GetExtension(e.ResultFilePath).ToLowerInvariant();
        const ulong limit = 32 * 1024 * 1024;
        var uri = operation.Uri;
        var bytes = operation.TotalBytesToReceive;
        e.Cancel = e.Handled = true;
        if (directory is null || DateTime.UtcNow > downloadDeadline || copyingOutput ||
            !uri.StartsWith("blob:" + origin, StringComparison.Ordinal) ||
            extension is not (".png" or ".jpg" or ".jpeg" or ".webp" or ".txt" or ".json" or ".csv") ||
            bytes is null || bytes > limit || frameId is null)
            return;

        copyingOutput = true;
        var sequence = navigation;
        var target = Path.Combine(directory, "output" + extension);
        var complete = false;
        try
        {
            using var world = JsonDocument.Parse(await Cdp("Page.createIsolatedWorld",
                new { frameId, worldName = "EagleCloneOutput" }));
            var context = world.RootElement.GetProperty("executionContextId").GetInt32();
            var source = JsonSerializer.Serialize(uri);
            await EvaluateBlob(context, $$"""
                (async () => {
                    const response = await fetch({{source}}, {credentials:"omit"});
                    if (!response.ok || !response.body) throw new Error();
                    globalThis.eagleOutput = response.body.getReader({mode:"byob"});
                })()
                """);
            var written = 0UL;
            await using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                while (!stopping && sequence == navigation)
                {
                    using var response = JsonDocument.Parse(await EvaluateBlob(context, """
                        (async () => {
                            const {value, done} = await globalThis.eagleOutput.read(new Uint8Array(65536));
                            if (done) return null;
                            if (value.length > 262144) throw new Error();
                            let binary = "";
                            for (const byte of value) binary += String.fromCharCode(byte);
                            return btoa(binary);
                        })()
                        """));
                    var value = response.RootElement.GetProperty("result").GetProperty("value");
                    if (value.ValueKind == JsonValueKind.Null) break;
                    var block = Convert.FromBase64String(value.GetString() ?? throw new IOException());
                    written += (ulong)block.Length;
                    if (written > bytes || written > limit) throw new IOException();
                    await output.WriteAsync(block);
                }
            }
            if (!stopping && sequence == navigation && written == bytes)
            {
                finishedDownload = target;
                complete = true;
            }
        }
        catch (Exception error)
        {
#if DEBUG
            downloadProbe = error.GetType().Name + " " + error.Message;
#endif
            outputFailed = true;
        }
        finally
        {
            if (!complete)
            {
                try { File.Delete(target); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            copyingOutput = false;
        }
    }

    private async Task<string> EvaluateBlob(int contextId, string expression)
    {
        var json = await Cdp("Runtime.evaluate",
            new { contextId, expression, awaitPromise = true, returnByValue = true }).WaitAsync(TimeSpan.FromSeconds(5));
        using var reply = JsonDocument.Parse(json);
        if (reply.RootElement.TryGetProperty("exceptionDetails", out _))
            throw new IOException("Blob の読み取りに失敗しました。");
        return json;
    }

    private async Task<Reply> Dispatch(Request request)
    {
        switch (request.Op)
        {
            case "activate": await StartWork(); break;
            case "status":
                if (navigationFailure is { } loadError) return new Reply(false, loadError);
                if (outputFailed) { outputFailed = false; return new Reply(true, Event: "output-failed"); }
                if (accelerator is { } key)
                {
                    accelerator = null;
                    return new Reply(true, Event: key);
                }
                return new Reply(true, string.Join("\n", deniedResources.Take(5)), Matches: deniedResources.Count,
                    Event: chooser is not null ? "input" : finishedDownload is not null ? "output:" + Path.GetExtension(finishedDownload).TrimStart('.') : externalLink is not null ? "external-link" : null);
#if DEBUG
            case "measure":
                var timings = await core.ExecuteScriptAsync("""
                    JSON.stringify({navigation:performance.getEntriesByType('navigation')[0]?.domComplete,
                        paint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime})
                    """);
                var peaks = new Dictionary<string, long>();
                using (var host = Process.GetCurrentProcess()) peaks["Host"] = host.PeakWorkingSet64;
                foreach (var info in environment.GetProcessInfos())
                {
                    try
                    {
                        using var process = Process.GetProcessById(info.ProcessId);
                        var processKind = info.Kind.ToString();
                        peaks[processKind] = Math.Max(peaks.GetValueOrDefault(processKind), process.PeakWorkingSet64);
                    }
                    catch (ArgumentException) { }
                }
                return new Reply(true, timings, Metrics: peaks);
            case "snapshot":
                await using (var image = new FileStream(request.Text!, FileMode.CreateNew))
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
                break;
            case "test-output":
                await Cdp("Runtime.evaluate", new { expression = "document.querySelector('#probe-output').click()", userGesture = true });
                break;
            case "test-output-status":
                return new Reply(true, downloadProbe);
            case "test-input":
                await Cdp("Runtime.evaluate", new {
                    expression = request.Text == "folder"
                        ? "document.querySelector('#probe-directory').showPicker()"
                        : "document.querySelector('#probe-file').showPicker()",
                    userGesture = true
                });
                break;
            case "test-copy":
                controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
                var selectionScript = request.Text == "paragraph"
                    ? "getSelection().selectAllChildren(document.querySelectorAll('article p')[1])"
                    : "getSelection().selectAllChildren(document.body)";
                await core.ExecuteScriptAsync(selectionScript);
                foreach (var type in new[] { "keyDown", "keyUp" })
                    await Cdp("Input.dispatchKeyEvent", new { type, modifiers = 2, windowsVirtualKeyCode = 67, code = "KeyC", key = "c" });
                break;
#endif
            case "find":
                findOpen = !string.IsNullOrEmpty(request.Text);
                if (string.IsNullOrEmpty(request.Text)) core.Find.Stop();
                else if (request.Text.Length <= 512)
                {
                    var options = environment.CreateFindOptions();
                    options.FindTerm = request.Text;
                    await core.Find.StartAsync(options);
                }
                return new Reply(true, Matches: core.Find.MatchCount);
            case "find-next": core.Find.FindNext(); break;
            case "find-previous": core.Find.FindPrevious(); break;
            case "zoom": controller.ZoomFactor = Math.Clamp(request.Number, 0.5, 3.0); break;
            case "reload": await Navigate(entry); break;
            case "back": if (core.CanGoBack) { historyNavigation = true; core.GoBack(); } break;
            case "forward": if (core.CanGoForward) { historyNavigation = true; core.GoForward(); } break;
            case "input-begin":
                if (chooser is not { } offer || claimedInput is not null) return new Reply(false, "入力要求がありません。");
                claimedInput = offer;
                chooser = null;
                return new Reply(true, Ticket: offer.Ticket);
            case "input-discard":
                var discarded = chooser ?? claimedInput;
                chooser = claimedInput = null;
                if (discarded is not null && discarded.Navigation == navigation && discarded.Frame == frameId)
                    await SetInput(discarded.Node, []);
                break;
            case "input":
                var pending = claimedInput;
                if (pending?.Ticket != request.Ticket || pending is null) return new Reply(false, "入力要求が失効しました。");
                claimedInput = null;
                if (pending is { } selection && selection.Navigation == navigation && selection.Frame == frameId)
                {
                    var valid = request.Text is not null && await IsSingleInput(selection.Node) && selection.Navigation == navigation && selection.Frame == frameId;
                    await SetInput(selection.Node, valid ? [request.Text!] : []);
                    if (!valid && request.Text is not null) return new Reply(false, "入力先が変更されました。");
                }
                else if (request.Text is not null) return new Reply(false, "ファイル入力の要求は終了しています。");
                break;
            case "arm-output":
                if (copyingOutput) return new Reply(false, "生成物を受け取っています。");
                armedDownload = request.Text;
                finishedDownload = null;
                downloadDeadline = DateTime.UtcNow.AddSeconds(20);
                break;
            case "take-link":
                var target = externalLink;
                externalLink = null;
                return new Reply(target is not null, target);
            case "discard-output":
                if (finishedDownload is { } discardedOutput)
                {
                    finishedDownload = null;
                    File.Delete(discardedOutput);
                }
                break;
            case "take-output":
                var completed = finishedDownload;
                finishedDownload = null;
                return new Reply(completed is not null, completed);
            default: return new Reply(false);
        }
        return new Reply(true);
    }
}
