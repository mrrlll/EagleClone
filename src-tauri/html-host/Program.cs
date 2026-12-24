using System.IO.Pipes;
using System.Text.Json;

namespace EagleClone.Html;

internal record Resource(string Key, string Mime, long Handle, long Length);
internal record Start(string Origin, string Entry, string Profile, Resource[] Resources, bool DeferNavigation = false, bool TraceLoopback = false, string? NetLog = null);
internal record Request(string Op, string? Text = null, double Number = 0, long Window = 0,
    int X = 0, int Y = 0, int Width = 0, int Height = 0, string? Ticket = null);
internal record Reply(bool Ok, string? Text = null, long Window = 0, int Matches = 0, string? Event = null, object? Metrics = null, string? Ticket = null);

internal static class Protocol
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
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
    [STAThread]
    private static void Main(string[] args)
    {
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
        else if (args is ["--broker", var appDirectory])
        {
            using var commands = new StreamReader(Console.OpenStandardInput());
            using var replies = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
            try { Broker.Run(commands, replies, appDirectory).GetAwaiter().GetResult(); }
            catch (Exception error)
            {
#if DEBUG
                Console.Error.WriteLine(error);
#endif
                Environment.ExitCode = 1;
            }
        }
    }
}
