// Hosts one process inside a Windows pseudo console (ConPTY) and relays it over stdio.
//
//   ctermhost.exe run <cols> <rows> <cwd> <command line>
//     stdin  : framed messages  [type:1][length:4 LE][payload]
//              type 0 = input bytes, 1 = resize (cols:2 LE, rows:2 LE), 2 = close
//     stdout : raw UTF-8 output of the pseudo console
//     exit   : the child's exit code
//
//   ctermhost.exe hook
//     Forwards a Claude Code hook payload (stdin) to the terminal app, using the
//     CLAUDE_TERM_PORT / CLAUDE_TERM_TOKEN / CLAUDE_TERM_PANE environment variables.
//     Prints nothing and always exits 0, so it can never block or alter Claude.

using System;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

static class Native
{
    [StructLayout(LayoutKind.Sequential)]
    public struct COORD { public short X; public short Y; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb;
        public string lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    public const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    public const int STARTF_USESTDHANDLES = 0x00000100;
    public static readonly IntPtr PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = (IntPtr)0x00020016;
    public const uint INFINITE = 0xFFFFFFFF;

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern int CreatePseudoConsole(COORD size, SafeFileHandle hInput, SafeFileHandle hOutput, uint dwFlags, out IntPtr phPC);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern int ResizePseudoConsole(IntPtr hPC, COORD size);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern void ClosePseudoConsole(IntPtr hPC);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CreatePipe(out SafeFileHandle hReadPipe, out SafeFileHandle hWritePipe, IntPtr lpPipeAttributes, int nSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
        bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);
}

static class Program
{
    static IntPtr hPC = IntPtr.Zero;
    static readonly object pcLock = new object();
    static bool pcClosed;
    static FileStream ptyIn;

    static int Main(string[] args)
    {
        if (args.Length >= 1 && args[0] == "hook") return Hook();
        if (args.Length == 5 && args[0] == "run")
        {
            try { return Run(short.Parse(args[1]), short.Parse(args[2]), args[3], args[4]); }
            catch (Exception e) { Fail(e.Message); return 1; }
        }
        Fail("usage: ctermhost run <cols> <rows> <cwd> <command line> | ctermhost hook");
        return 2;
    }

    static void Fail(string message)
    {
        try
        {
            var err = Console.OpenStandardError();
            var bytes = Encoding.UTF8.GetBytes("ctermhost: " + message + "\n");
            err.Write(bytes, 0, bytes.Length);
            err.Flush();
        }
        catch { }
    }

    static int Run(short cols, short rows, string cwd, string commandLine)
    {
        SafeFileHandle inRead, inWrite, outRead, outWrite;
        if (!Native.CreatePipe(out inRead, out inWrite, IntPtr.Zero, 0) || !Native.CreatePipe(out outRead, out outWrite, IntPtr.Zero, 0))
            throw new Exception("CreatePipe failed: " + Marshal.GetLastWin32Error());

        var size = new Native.COORD { X = Math.Max((short)2, cols), Y = Math.Max((short)1, rows) };
        int hr = Native.CreatePseudoConsole(size, inRead, outWrite, 0, out hPC);
        if (hr != 0) throw new Exception("CreatePseudoConsole failed: 0x" + hr.ToString("X8"));

        var si = new Native.STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(Native.STARTUPINFOEX));
        // Without this the child inherits this host's redirected stdio pipes instead of the pseudo console.
        si.StartupInfo.dwFlags = Native.STARTF_USESTDHANDLES;
        IntPtr attrSize = IntPtr.Zero;
        Native.InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
        si.lpAttributeList = Marshal.AllocHGlobal(attrSize);
        if (!Native.InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, ref attrSize))
            throw new Exception("InitializeProcThreadAttributeList failed: " + Marshal.GetLastWin32Error());
        if (!Native.UpdateProcThreadAttribute(si.lpAttributeList, 0, Native.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hPC, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
            throw new Exception("UpdateProcThreadAttribute failed: " + Marshal.GetLastWin32Error());

        Native.PROCESS_INFORMATION pi;
        string dir = Directory.Exists(cwd) ? cwd : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!Native.CreateProcessW(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false,
                Native.EXTENDED_STARTUPINFO_PRESENT, IntPtr.Zero, dir, ref si, out pi))
        {
            int err = Marshal.GetLastWin32Error();
            ClosePc();
            throw new Exception("Could not start \"" + commandLine + "\" (Win32 error " + err + ")");
        }
        Native.CloseHandle(pi.hThread);

        // The pseudo console holds its own copies; ours must go so the output pipe reaches EOF.
        inRead.Dispose();
        outWrite.Dispose();

        ptyIn = new FileStream(inWrite, FileAccess.Write, 1, false);
        var stdout = Console.OpenStandardOutput();

        var outputThread = new Thread(() =>
        {
            var reader = new FileStream(outRead, FileAccess.Read, 1, false);
            var buf = new byte[65536];
            try
            {
                int n;
                while ((n = reader.Read(buf, 0, buf.Length)) > 0)
                {
                    stdout.Write(buf, 0, n);
                    stdout.Flush();
                }
            }
            catch { }
        });
        outputThread.IsBackground = true;
        outputThread.Start();

        var inputThread = new Thread(() => InputLoop());
        inputThread.IsBackground = true;
        inputThread.Start();

        Native.WaitForSingleObject(pi.hProcess, Native.INFINITE);
        uint code;
        Native.GetExitCodeProcess(pi.hProcess, out code);

        // ClosePseudoConsole flushes the final frame and needs the output pipe drained, which the output thread keeps doing.
        var closer = new Thread(() => ClosePc());
        closer.IsBackground = true;
        closer.Start();
        closer.Join(5000);
        outputThread.Join(3000);
        try { stdout.Flush(); } catch { }

        Native.CloseHandle(pi.hProcess);
        Native.DeleteProcThreadAttributeList(si.lpAttributeList);
        Marshal.FreeHGlobal(si.lpAttributeList);
        return (int)code;
    }

    static void ClosePc()
    {
        lock (pcLock)
        {
            if (pcClosed || hPC == IntPtr.Zero) return;
            pcClosed = true;
        }
        Native.ClosePseudoConsole(hPC);
    }

    static bool ReadExact(Stream s, byte[] buf, int count)
    {
        int off = 0;
        while (off < count)
        {
            int n = s.Read(buf, off, count - off);
            if (n <= 0) return false;
            off += n;
        }
        return true;
    }

    static void InputLoop()
    {
        var stdin = Console.OpenStandardInput();
        var header = new byte[5];
        try
        {
            while (ReadExact(stdin, header, 5))
            {
                int type = header[0];
                int len = BitConverter.ToInt32(header, 1);
                if (len < 0 || len > 16 * 1024 * 1024) break;
                var payload = new byte[len];
                if (!ReadExact(stdin, payload, len)) break;

                if (type == 0)
                {
                    ptyIn.Write(payload, 0, len);
                    ptyIn.Flush();
                }
                else if (type == 1 && len >= 4)
                {
                    var size = new Native.COORD
                    {
                        X = Math.Max((short)2, BitConverter.ToInt16(payload, 0)),
                        Y = Math.Max((short)1, BitConverter.ToInt16(payload, 2))
                    };
                    lock (pcLock) { if (!pcClosed) Native.ResizePseudoConsole(hPC, size); }
                }
                else if (type == 2) break;
            }
        }
        catch { }
        // The app closed the pane or went away: closing the pseudo console ends its processes like closing a console window.
        ClosePc();
    }

    static int Hook()
    {
        try
        {
            string body;
            using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
                body = reader.ReadToEnd();
            string port = Environment.GetEnvironmentVariable("CLAUDE_TERM_PORT");
            string token = Environment.GetEnvironmentVariable("CLAUDE_TERM_TOKEN");
            string pane = Environment.GetEnvironmentVariable("CLAUDE_TERM_PANE");
            if (string.IsNullOrEmpty(port) || string.IsNullOrEmpty(token) || string.IsNullOrEmpty(pane)) return 0;

            var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/hook");
            request.Method = "POST";
            request.Proxy = null;
            request.Timeout = 2000;
            request.ReadWriteTimeout = 2000;
            request.ContentType = "application/json";
            request.Headers["X-Token"] = token;
            request.Headers["X-Pane"] = pane;
            var bytes = Encoding.UTF8.GetBytes(body);
            request.ContentLength = bytes.Length;
            using (var s = request.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
            using (request.GetResponse()) { }
        }
        catch { }
        return 0;
    }
}
