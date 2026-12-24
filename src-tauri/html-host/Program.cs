using System.IO.Pipes;
using System.Text.Json;
using System.Runtime.InteropServices;

namespace EagleClone.Html;

internal record Resource(string Key, string Mime, long Handle, long Length);
internal record Start(string Origin, string Entry, string Profile, Resource[] Resources, bool DeferNavigation = false,
    int ProtocolVersion = 0, string? ExpectedRuntime = null
#if DEBUG
    , bool TraceLoopback = false, string? NetLog = null
#endif
);
internal record Request(string Op, string? Text = null, double Number = 0, long Window = 0,
    int X = 0, int Y = 0, int Width = 0, int Height = 0, string? Ticket = null);
internal record Reply(bool Ok, string? Text = null, long Window = 0, int Matches = 0, string? Event = null,
#if DEBUG
    object? Metrics = null,
#endif
    string? Ticket = null);

internal static class Protocol
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    { UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow };
    public static async Task<T?> Read<T>(StreamReader input)
    {
        var line = await input.ReadLineAsync();
        if (line is null) return default;
        if (line.Length > 2_000_000) throw new InvalidDataException();
        return JsonSerializer.Deserialize<T>(line, Json);
    }

    public static Task Send<T>(StreamWriter output, T value) =>
        output.WriteLineAsync(JsonSerializer.Serialize(value, Json));
}

internal static class Program
{
    [DllImport("kernel32.dll")]
    private static extern bool SetDefaultDllDirectories(uint flags);

    [STAThread]
    private static void Main(string[] args)
    {
        if (!SetDefaultDllDirectories(0x1000)) { Environment.ExitCode = 1; return; }
        ApplicationConfiguration.Initialize();
        if (args is ["--guest", var input, var output])
        {
            // Also verify here. Launching this mode directly cannot render content.
            if (!Isolation.IsRestrictedProcess()) return;
            using var commands = new StreamReader(new AnonymousPipeClientStream(PipeDirection.In, input));
            using var replies = new StreamWriter(new AnonymousPipeClientStream(PipeDirection.Out, output)) { AutoFlush = true };
            Application.Run(new Guest(commands, replies));
        }
        else if (args is ["--reap", var workspace])
        {
            try { Environment.ExitCode = SessionRecovery.Recover(workspace) ? 0 : 1; }
            catch { Environment.ExitCode = 1; }
        }
        else if (args is [var operation, var appDirectory] && (operation == "--bundled-broker"
#if DEBUG
            || operation == "--broker"
#endif
            ))
        {
            using var commands = new StreamReader(Console.OpenStandardInput());
            using var replies = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
            try
            {
                HostPackage? package = null;
                if (operation == "--bundled-broker")
                {
                    package = Protocol.Read<HostPackage>(commands).GetAwaiter().GetResult() ?? throw new IOException();
                    try { package.Verify(AppContext.BaseDirectory); }
                    catch { Protocol.Send(replies, new Reply(false, "同梱 HTML ホストを確認できません。")).GetAwaiter().GetResult(); return; }
                    try { package.CheckRuntime(); }
                    catch { Protocol.Send(replies, new Reply(false, "この WebView2 または .NET の版は隔離検証の対象外です。")).GetAwaiter().GetResult(); return; }
                    Protocol.Send(replies, new Reply(true, package.BuildId)).GetAwaiter().GetResult();
                }
                Broker.Run(commands, replies, appDirectory, package).GetAwaiter().GetResult();
            }
            catch (Exception error)
            {
#if DEBUG
                Console.Error.WriteLine(error);
#endif
                if (operation == "--bundled-broker")
                {
                    try
                    {
                        Protocol.Send(replies, new Reply(false,
                            $"同梱 HTML ホストの起動処理に失敗しました（{error.GetType().Name}, 0x{error.HResult:X8}）。"))
                            .GetAwaiter().GetResult();
                    }
                    catch (IOException) { }
                }
                Environment.ExitCode = 1;
            }
        }
    }
}
