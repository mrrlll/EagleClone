using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

internal sealed class Isolation : IDisposable
{
    private readonly string name;
    internal static string NewName() => "EagleCloneHtml" + Guid.NewGuid().ToString("N");
    private nint sid;
    private nint job;
    private nint process;
    internal uint ProcessId { get; private set; }
    internal SecurityIdentifier Sid => new(sid);

    internal Isolation(string name)
    {
        this.name = name;
        CheckHResult(CreateAppContainerProfile(name, name, name, 0, 0, out sid));
    }

    internal void Launch(string executable, string directory, string input, string output, nint[] handles)
    {
        // The worker needs Windows and .NET locations, never the app's
        // inherited tokens, IPC variables or WebView2 environment overrides.
        var variables = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["EAGLECLONE_HTML_GUEST_SID"] = Sid.Value
        };
        foreach (var key in new[] { "SystemRoot", "WINDIR", "SystemDrive", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "USERPROFILE", "LOCALAPPDATA", "APPDATA" })
        {
            if (Environment.GetEnvironmentVariable(key) is { } value) variables[key] = value;
        }
        var environment = Marshal.StringToHGlobalUni(string.Join('\0', variables.Select(pair => pair.Key + "=" + pair.Value)) + "\0");
        var security = new SecurityCapabilities { Sid = sid };
        var capabilities = Marshal.AllocHGlobal(Marshal.SizeOf<SecurityCapabilities>());
        Marshal.StructureToPtr(security, capabilities, false);
        var list = Marshal.AllocHGlobal(handles.Length * IntPtr.Size);
        Marshal.Copy(handles, 0, list, handles.Length);
        var jobList = Marshal.AllocHGlobal(IntPtr.Size);
        nuint size = 0;
        InitializeProcThreadAttributeList(0, 3, 0, ref size);
        var attributes = Marshal.AllocHGlobal((nint)size);
        var initialized = false;
        try
        {
            job = CreateJobObjectW(0, null);
            Require(job != 0);
            var limits = new ExtendedLimits { Flags = 0x00002000 }; // KILL_ON_JOB_CLOSE
            Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf<ExtendedLimits>()));
            Marshal.WriteIntPtr(jobList, job);
            Require(InitializeProcThreadAttributeList(attributes, 3, 0, ref size));
            initialized = true;
            Require(UpdateProcThreadAttribute(attributes, 0, 0x00020009, capabilities,
                (nuint)Marshal.SizeOf<SecurityCapabilities>(), 0, 0));
            Require(UpdateProcThreadAttribute(attributes, 0, 0x00020002, list,
                (nuint)(handles.Length * IntPtr.Size), 0, 0));
            Require(UpdateProcThreadAttribute(attributes, 0, 0x0002000D, jobList, (nuint)IntPtr.Size, 0, 0));
            var startup = new StartupInfoEx { Size = Marshal.SizeOf<StartupInfoEx>(), Attributes = attributes };
            var args = new System.Text.StringBuilder($"\"{executable}\" --guest {input} {output}");
            const uint ExtendedStartupInfoPresent = 0x00080000;
            const uint CreateSuspended = 0x00000004;
            const uint CreateUnicodeEnvironment = 0x00000400;
            Require(CreateProcessW(executable, args, 0, 0, true, ExtendedStartupInfoPresent | CreateSuspended | CreateUnicodeEnvironment,
                environment, directory, ref startup, out var child));
            process = child.Process;
            ProcessId = child.ProcessId;
            try
            {
                if (!IsRestrictedProcess(process, Sid))
                    throw new InvalidOperationException("AppContainer token verification failed.");
                Require(ResumeThread(child.Thread) != uint.MaxValue);
            }
            catch
            {
                TerminateProcess(process, 1);
                throw;
            }
            finally { CloseHandle(child.Thread); }
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(jobList);
            Marshal.FreeHGlobal(list);
            Marshal.FreeHGlobal(capabilities);
            Marshal.FreeHGlobal(environment);
        }
    }

    internal static bool IsRestrictedProcess() => IsRestrictedProcess(GetCurrentProcess());

    internal static bool CheckChild(uint id, SecurityIdentifier expected)
    {
        var handle = OpenProcess(0x1000, false, id);
        if (handle == 0) return false;
        try { return IsRestrictedProcess(handle, expected); }
        finally { CloseHandle(handle); }
    }

    private static bool IsRestrictedProcess(nint process, SecurityIdentifier? expected = null)
    {
        if (!OpenProcessToken(process, 0x0008, out var token)) return false;
        using (token)
        {
            bool Read(int kind, Func<nint, bool> check)
            {
                GetTokenInformation(token, kind, 0, 0, out var bytes);
                if (bytes == 0 || bytes > 65536) return false;
                var buffer = Marshal.AllocHGlobal((int)bytes);
                try { return GetTokenInformation(token, kind, buffer, bytes, out _) && check(buffer); }
                finally { Marshal.FreeHGlobal(buffer); }
            }

            return Read(29, value => Marshal.ReadInt32(value) == 1)
                && Read(30, value => Marshal.ReadInt32(value) == 0)
                && (expected is null || Read(31, value =>
                    Marshal.ReadIntPtr(value) != 0 && new SecurityIdentifier(Marshal.ReadIntPtr(value)).Equals(expected)));
        }
    }

    internal void Grant(string directory, FileSystemRights rights)
    {
        var info = new DirectoryInfo(directory);
        var security = info.GetAccessControl();
        security.AddAccessRule(new FileSystemAccessRule(Sid, rights,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        info.SetAccessControl(security);
    }

    internal void Revoke(string directory)
    {
        Revoke(directory, Sid);
    }

    private static void Revoke(string directory, SecurityIdentifier target)
    {
        var info = new DirectoryInfo(directory);
        var security = info.GetAccessControl();
        security.PurgeAccessRules(target);
        info.SetAccessControl(security);
    }

    internal void WaitForExit() { if (process != 0) WaitForSingleObject(process, 5000); }

    internal void Stop()
    {
        CancelJob();
        if (process != 0 && WaitForSingleObject(process, 5000) != 0) throw new IOException("HTML job did not stop in time.");
    }

    internal void CancelJob()
    {
        var owned = Interlocked.Exchange(ref job, 0);
        if (owned != 0) CloseHandle(owned);
    }

    public void Dispose()
    {
        CancelJob();
        if (process != 0)
        {
            WaitForSingleObject(process, 5000);
            CloseHandle(process);
        }
        if (sid == 0) return;
        FreeSid(sid);
        sid = 0;
        for (int attempt = 0; attempt < 12; ++attempt)
        {
            if (Recover(name)) return;
            Thread.Sleep(250);
        }
    }

    private static bool ValidName(string name) => name.StartsWith("EagleCloneHtml", StringComparison.Ordinal)
        && Guid.TryParseExact(name["EagleCloneHtml".Length..], "N", out _);

    internal static bool Recover(string name)
    {
        if (!ValidName(name)) return false;
        var status = DeleteAppContainerProfile(name);
        return status is 0 or unchecked((int)0x80070490) or unchecked((int)0x80070002);
    }

    internal static void RestoreProfileAcl(string name, string directory)
    {
        if (!ValidName(name)) throw new IOException("Invalid AppContainer name.");
        if (DeriveAppContainerSidFromAppContainerName(name, out var derived) != 0) throw new IOException("Unable to derive the AppContainer SID.");
        try { Revoke(directory, new SecurityIdentifier(derived)); }
        finally { FreeSid(derived); }
    }

    private static void Require(bool ok) { if (!ok) throw new Win32Exception(); }
    private static void CheckHResult(int status) => Marshal.ThrowExceptionForHR(status);

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities { internal nint Sid, Capabilities; internal uint Count, Reserved; }
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        internal int Size;
        internal nint Reserved, Desktop, Title;
        internal int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        internal short ShowWindow, ReservedSize;
        internal nint ReservedBytes, Input, Output, Error, Attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation { internal nint Process, Thread; internal uint ProcessId, ThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        internal long ProcessTime, JobTime;
        internal uint Flags;
        internal nuint MinimumWorkingSet, MaximumWorkingSet;
        internal uint ActiveProcessLimit;
        internal nuint Affinity;
        internal uint Priority, Scheduling;
        internal ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        internal nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("userenv", CharSet=CharSet.Unicode)]
    private static extern int CreateAppContainerProfile(string name, string display, string description, nint capabilities, uint count, out nint sid);
    [DllImport("userenv", CharSet=CharSet.Unicode)]
    private static extern int DeleteAppContainerProfile(string name);
    [DllImport("userenv", CharSet=CharSet.Unicode)]
    private static extern int DeriveAppContainerSidFromAppContainerName(string name, out nint sid);
    [DllImport("advapi32")]
    private static extern nint FreeSid(nint sid);
    [DllImport("kernel32", SetLastError=true)]
    private static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nuint size);
    [DllImport("kernel32", SetLastError=true)]
    private static extern bool UpdateProcThreadAttribute(nint list, uint flags, nuint attribute, nint value, nuint size, nint previous, nint resultSize);
    [DllImport("kernel32")]
    private static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern bool CreateProcessW(string application, System.Text.StringBuilder arguments, nint processAttributes,
        nint threadAttributes, bool inherit, uint flags, nint environment, string directory, ref StartupInfoEx startup,
        out ProcessInformation process);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern nint CreateJobObjectW(nint attributes, string? name);
    [DllImport("kernel32", SetLastError=true)]
    private static extern bool SetInformationJobObject(nint job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32", SetLastError=true)]
    private static extern uint ResumeThread(nint thread);
    [DllImport("kernel32")]
    private static extern bool TerminateProcess(nint process, uint code);
    [DllImport("kernel32")]
    private static extern uint WaitForSingleObject(nint handle, uint milliseconds);
    [DllImport("kernel32")]
    private static extern bool CloseHandle(nint handle);
    [DllImport("kernel32")]
    private static extern nint GetCurrentProcess();
    [DllImport("kernel32")]
    private static extern nint OpenProcess(uint access, bool inherit, uint process);
    [DllImport("advapi32")]
    private static extern bool OpenProcessToken(nint process, uint access, out SafeAccessTokenHandle token);
    [DllImport("advapi32")]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int kind, nint buffer, uint size, out uint returned);
}
