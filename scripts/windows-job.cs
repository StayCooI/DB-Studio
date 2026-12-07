using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text;

public static class DbStudioJob
{
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION layout on Windows x64.
    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    private delegate bool ConsoleHandler(uint signal);
    private static readonly ManualResetEvent Stopped = new ManualResetEvent(false);
    private static readonly ConsoleHandler OnConsole = HandleConsole;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, IntPtr name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetConsoleCtrlHandler(ConsoleHandler handler, bool add);

    [DllImport("kernel32.dll")]
    private static extern uint GetACP();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetShortPathName(string path, StringBuilder shortPath, uint size);

    public static string MysqlPath(string path)
    {
        if (GetACP() == 65001) return path;
        var buffer = new StringBuilder(32768);
        var length = GetShortPathName(path, buffer, (uint)buffer.Capacity);
        if (length == 0 || length >= buffer.Capacity) throw new Win32Exception();
        var shortPath = buffer.ToString();
        foreach (var character in shortPath)
            if (character > 127) throw new NotSupportedException("MySQL path needs an ASCII alias on this Windows code page.");
        return shortPath;
    }

    private static bool HandleConsole(uint signal)
    {
        // Node in the same console receives Ctrl+C/close independently.
        if (signal == 0) return true;
        if (signal == 2) Stopped.WaitOne(4000);
        return false;
    }

    public static int Run(string node, string appDir)
    {
        return RunEntry(node, appDir, "scripts/release-launcher.mjs");
    }

    public static int RunEntry(string node, string appDir, string entryArgs)
    {
        if (IntPtr.Size != 8) throw new PlatformNotSupportedException("Windows x64 required.");
        if (entryArgs != "scripts/release-launcher.mjs" && !entryArgs.StartsWith("scripts/setup-wizard.mjs ", StringComparison.Ordinal))
        {
            throw new ArgumentException("Unsupported DB Studio entry target.");
        }
        var job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
        if (job == IntPtr.Zero) throw new Win32Exception();
        var limits = new JobLimits { LimitFlags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))) ||
            !AssignProcessToJobObject(job, GetCurrentProcess()) || !SetConsoleCtrlHandler(OnConsole, true))
            throw new Win32Exception();

        // Keep the non-inheritable job handle until this launcher process exits.
        var start = new ProcessStartInfo(node, entryArgs) {
            UseShellExecute = false, WorkingDirectory = appDir
        };
        start.EnvironmentVariables["DBSTUDIO_WINDOWS_JOB"] = "1";
        try
        {
            using (var child = Process.Start(start))
            {
                if (child == null) throw new InvalidOperationException("Could not start Node.js.");
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        finally
        {
            Stopped.Set();
        }
    }
}
