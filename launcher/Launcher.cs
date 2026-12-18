// Klådan installer, launcher, updater and uninstaller in one exe.
//
//   KladanSetup.exe [--yes]     run from anywhere else: installs for the current user, then starts the app
//   Klådan.exe [folder]        the installed copy: moves to the latest GitHub release, then starts the app
//   Klådan.exe --uninstall [--yes]
//
// For testing, CLAUDE_TERM_INSTALL_DIR and CLAUDE_TERM_REPO override the install folder and the repository;
// with an install folder override nothing is registered in Windows.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Kl\u00e5dan")]
[assembly: AssemblyProduct("Kl\u00e5dan")]
[assembly: AssemblyCompany("Tenstar Simulation")]
[assembly: AssemblyDescription("Kl\u00e5dan")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

static class Launcher
{
    const string DefaultRepo = "https://github.com/markusohlen/kl-dan.git";
    const string UserAgent = "Kladan-Launcher";
    const int ReleaseLookupTimeoutMs = 30000;
    const string Title = "Kl\u00e5dan";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Kladan";

    static string installDir, appDir, runtimeDir, exePath, logPath, repoUrl;
    static bool testMode, unattended;

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string overrideDir = Environment.GetEnvironmentVariable("CLAUDE_TERM_INSTALL_DIR");
        testMode = !string.IsNullOrEmpty(overrideDir);
        installDir = testMode
            ? Path.GetFullPath(overrideDir)
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Title);
        appDir = Path.Combine(installDir, "app");
        runtimeDir = Path.Combine(installDir, "runtime");
        exePath = Path.Combine(installDir, Title + ".exe");
        logPath = Path.Combine(installDir, "launcher.log");
        repoUrl = Environment.GetEnvironmentVariable("CLAUDE_TERM_REPO");
        if (string.IsNullOrEmpty(repoUrl)) repoUrl = DefaultRepo;
        unattended = args.Contains("--yes");
        string[] passArgs = args.Where(a => a != "--yes" && a != "--uninstall").ToArray();

        try
        {
            if (args.Contains("--uninstall")) return Uninstall();
            bool isInstalledCopy = string.Equals(Path.GetFullPath(Application.ExecutablePath), exePath, StringComparison.OrdinalIgnoreCase);
            if (!isInstalledCopy && !Install()) return 1;
            return Launch(passArgs, isInstalledCopy);
        }
        catch (Exception e)
        {
            Log("fatal: " + e);
            Error("Something went wrong:\n\n" + e.Message);
            return 1;
        }
    }

    // ------------------------------------------------------------------ install / uninstall

    static bool Install()
    {
        bool repaired = File.Exists(exePath) && Directory.Exists(Path.Combine(appDir, ".git"));
        if (!repaired && !unattended)
        {
            var answer = MessageBox.Show(
                "Install Kl\u00e5dan for " + Environment.UserName + "?\n\n" +
                "It is installed in " + installDir + " (no admin rights needed) and keeps itself up to date " +
                "with the releases of kl-dan on GitHub.\n\n" +
                "Requires Git for Windows, access to the repository, and Claude Code.",
                Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
            if (answer != DialogResult.OK) return false;
        }
        string git = FindGit();
        if (git == null) { Error("Git for Windows is required. Install it from https://git-scm.com and run the setup again."); return false; }
        if (repaired && AppRunning()) { Error("Kl\u00e5dan is running. Close it and run the setup again."); return false; }

        Directory.CreateDirectory(installDir);
        string failure = null;
        RunWithProgress("Installing Kl\u00e5dan…", 0, ui =>
        {
            if (!Directory.Exists(Path.Combine(appDir, ".git")))
            {
                ui.Status("Finding the latest release…");
                string tag;
                try { tag = LatestReleaseTag(ReleaseLookupTimeoutMs); }
                catch (Exception e) { failure = "Could not find the latest release of " + repoUrl + ":\n\n" + e.Message; return; }
                ui.Status("Downloading Kl\u00e5dan " + tag + " from GitHub…");
                if (Directory.Exists(appDir)) Directory.Delete(appDir, true);
                var clone = Git(git, null, 0, true, "-c", "advice.detachedHead=false", "clone", "--quiet", "--branch", tag, "--single-branch", repoUrl, appDir);
                if (clone.Code != 0) { failure = "Could not download the repository " + repoUrl + ":\n\n" + clone.Output.Trim(); return; }
            }
            else
            {
                Update(git, ui, 60000);
            }
            ui.Status("Setting up…");
            File.Copy(Application.ExecutablePath, exePath, true);
            failure = EnsureRuntime(ui);
        });
        if (failure != null) { Error(failure); return false; }
        if (!testMode)
        {
            Register();
            CreateShortcut();
        }
        Log("installed from " + repoUrl);
        return true;
    }

    static void Register()
    {
        using (var k = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            k.SetValue("DisplayName", Title);
            k.SetValue("DisplayIcon", exePath + ",0");
            k.SetValue("UninstallString", Quote(exePath) + " --uninstall");
            k.SetValue("QuietUninstallString", Quote(exePath) + " --uninstall --yes");
            k.SetValue("InstallLocation", installDir);
            k.SetValue("Publisher", "Tenstar Simulation");
            k.SetValue("DisplayVersion", "1.0");
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    // The app adds its AppUserModelID and toast activator CLSID to this shortcut on first start; notifications need those.
    static void CreateShortcut()
    {
        try
        {
            string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title + ".lnk");
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            object sc = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
            Type t = sc.GetType();
            t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { exePath });
            // An existing shortcut keeps its old arguments unless they are cleared.
            t.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { "" });
            t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { installDir });
            t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { exePath + ",0" });
            t.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "Terminal built for Claude Code" });
            t.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
        }
        catch (Exception e)
        {
            Log("shortcut failed: " + e.Message);
        }
    }

    static int Uninstall()
    {
        if (!unattended)
        {
            var answer = MessageBox.Show(
                "Uninstall Kl\u00e5dan?\n\nYour settings and tabs in %APPDATA%\\Kl\u00e5dan are kept.",
                Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Question);
            if (answer != DialogResult.OK) return 1;
        }
        if (AppRunning()) { Error("Close Kl\u00e5dan first, then uninstall again."); return 1; }
        if (!testMode)
        {
            string lnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title + ".lnk");
            try { if (File.Exists(lnk)) File.Delete(lnk); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }
        }
        // This exe lives inside the folder, so cmd removes the folder once this process has exited.
        var psi = new ProcessStartInfo("cmd.exe", "/d /c ping -n 3 127.0.0.1 >nul & rmdir /s /q " + Quote(installDir));
        psi.CreateNoWindow = true;
        psi.UseShellExecute = false;
        psi.WorkingDirectory = Path.GetTempPath();
        Process.Start(psi);
        return 0;
    }

    // ------------------------------------------------------------------ launch / update

    static int Launch(string[] args, bool checkUpdates)
    {
        bool running = AppRunning();
        string fetch = "skipped";
        string git = FindGit();
        if (checkUpdates && !running && git != null && Directory.Exists(Path.Combine(appDir, ".git")))
        {
            RunWithProgress("Checking for updates…", 1200, ui => { fetch = Update(git, ui, 8000) ? "ok" : "failed"; });
        }
        if (!running)
        {
            string failure = null;
            RunWithProgress("Updating Kl\u00e5dan…", 800, ui => { failure = EnsureRuntime(ui); });
            if (failure != null)
            {
                Log(failure);
                if (RuntimeExe() == null) { Error(failure); return 1; }
            }
        }
        string electron = RuntimeExe();
        if (electron == null) { Error("The Electron runtime is missing. Run the setup again."); return 1; }

        var psi = new ProcessStartInfo(electron, string.Join(" ", new[] { appDir }.Concat(args).Select(Quote)));
        psi.UseShellExecute = false;
        psi.WorkingDirectory = appDir;
        psi.EnvironmentVariables["CLAUDE_TERM_LAUNCHER"] = exePath;
        psi.EnvironmentVariables["CLAUDE_TERM_FETCH"] = fetch;
        Process.Start(psi);
        return 0;
    }

    // Returns whether the check succeeded. The installed copy never has local work, so it is reset to the latest
    // release, even an older one than it runs: whatever GitHub marks as Latest is what should run.
    static bool Update(string git, Ui ui, int timeoutMs)
    {
        string tag;
        try { tag = LatestReleaseTag(timeoutMs); }
        catch (Exception e) { Log("release check failed: " + e.Message); return false; }
        string tagRef = "refs/tags/" + tag;
        var fetch = Git(git, appDir, timeoutMs, false, "fetch", "--quiet", "--no-tags", "origin", "+" + tagRef + ":" + tagRef);
        if (fetch.Code != 0) { Log("fetch of " + tag + " failed (" + fetch.Code + "): " + fetch.Output.Trim()); return false; }
        string head = Git(git, appDir, 15000, false, "rev-parse", "HEAD").Output.Trim();
        string release = Git(git, appDir, 15000, false, "rev-parse", tagRef + "^{commit}").Output.Trim();
        if (release.Length == 40 && head != release)
        {
            ui.Status("Updating Kl\u00e5dan to " + tag + "…");
            var reset = Git(git, appDir, 60000, false, "reset", "--hard", "--quiet", tagRef);
            Log(reset.Code == 0 ? "updated " + head + " -> " + tag + " (" + release + ")" : "reset failed: " + reset.Output.Trim());
        }
        return true;
    }

    // The release GitHub marks as Latest; drafts and pre-releases never are. src/releases.js does the same lookup.
    static string LatestReleaseTag(int timeoutMs)
    {
        var repo = Regex.Match(repoUrl.Trim(), @"github\.com[/:]([^/]+)/([^/]+?)(?:\.git)?/?$", RegexOptions.IgnoreCase);
        if (!repo.Success) throw new InvalidOperationException(repoUrl + " is not a GitHub repository, so it has no releases.");
        string url = "https://api.github.com/repos/" + repo.Groups[1].Value + "/" + repo.Groups[2].Value + "/releases/latest";
        ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        var request = (HttpWebRequest)WebRequest.Create(url);
        request.UserAgent = UserAgent;
        request.Accept = "application/vnd.github+json";
        request.Timeout = timeoutMs;
        request.ReadWriteTimeout = timeoutMs;
        try
        {
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                var tag = Regex.Match(reader.ReadToEnd(), "\"tag_name\"\\s*:\\s*\"([^\"]+)\"");
                if (!tag.Success) throw new InvalidDataException("GitHub's latest release names no tag.");
                return tag.Groups[1].Value;
            }
        }
        catch (WebException e)
        {
            var response = e.Response as HttpWebResponse;
            if (response != null && response.StatusCode == HttpStatusCode.NotFound) throw new InvalidOperationException("The repository has no published release yet.");
            throw;
        }
    }

    static bool ReadRuntimeSpec(out string version, out string sha256)
    {
        version = sha256 = null;
        string file = Path.Combine(appDir, "runtime.json");
        if (!File.Exists(file)) return false;
        string json = File.ReadAllText(file);
        var v = Regex.Match(json, "\"electron\"\\s*:\\s*\"([0-9][0-9A-Za-z.\\-]*)\"");
        var s = Regex.Match(json, "\"sha256\"\\s*:\\s*\"([0-9a-fA-F]{64})\"");
        if (!v.Success || !s.Success) return false;
        version = v.Groups[1].Value;
        sha256 = s.Groups[1].Value.ToLowerInvariant();
        return true;
    }

    static string RuntimeExe()
    {
        string version, sha;
        if (ReadRuntimeSpec(out version, out sha))
        {
            string exe = Path.Combine(runtimeDir, version, "electron.exe");
            if (File.Exists(exe) && File.Exists(Path.Combine(runtimeDir, version, ".complete"))) return exe;
        }
        if (!Directory.Exists(runtimeDir)) return null;
        return Directory.GetDirectories(runtimeDir)
            .Where(d => File.Exists(Path.Combine(d, ".complete")) && File.Exists(Path.Combine(d, "electron.exe")))
            .OrderByDescending(d => File.GetLastWriteTimeUtc(Path.Combine(d, ".complete")))
            .Select(d => Path.Combine(d, "electron.exe"))
            .FirstOrDefault();
    }

    // Returns an error message, or null when the runtime named in app\runtime.json is in place.
    static string EnsureRuntime(Ui ui)
    {
        string version, sha;
        if (!ReadRuntimeSpec(out version, out sha)) return "app\\runtime.json is missing or invalid.";
        string dir = Path.Combine(runtimeDir, version);
        if (File.Exists(Path.Combine(dir, "electron.exe")) && File.Exists(Path.Combine(dir, ".complete")))
        {
            RemoveOtherRuntimes(version);
            return null;
        }
        Directory.CreateDirectory(runtimeDir);
        string zip = Path.Combine(runtimeDir, "electron-v" + version + ".zip.part");
        string tmp = dir + ".tmp";
        try
        {
            ui.Status("Downloading Electron " + version + "…");
            Download("https://github.com/electron/electron/releases/download/v" + version + "/electron-v" + version + "-win32-x64.zip", zip, ui);
            ui.Status("Verifying the download…");
            ui.Progress(-1);
            if (Sha256(zip) != sha) return "The Electron " + version + " download did not match its published checksum.";
            ui.Status("Unpacking…");
            if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
            ZipFile.ExtractToDirectory(zip, tmp);
            File.WriteAllText(Path.Combine(tmp, ".complete"), sha);
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
            Directory.Move(tmp, dir);
            Log("runtime " + version + " installed");
        }
        catch (Exception e)
        {
            return "Could not download Electron " + version + ":\n\n" + e.Message;
        }
        finally
        {
            try { if (File.Exists(zip)) File.Delete(zip); } catch { }
            try { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); } catch { }
        }
        RemoveOtherRuntimes(version);
        return null;
    }

    static void RemoveOtherRuntimes(string keep)
    {
        if (!Directory.Exists(runtimeDir)) return;
        foreach (string d in Directory.GetDirectories(runtimeDir))
        {
            if (string.Equals(Path.GetFileName(d), keep, StringComparison.OrdinalIgnoreCase)) continue;
            try { Directory.Delete(d, true); } catch { }
        }
    }

    static void Download(string url, string file, Ui ui)
    {
        ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072;
        var request = (HttpWebRequest)WebRequest.Create(url);
        request.UserAgent = UserAgent;
        request.Timeout = 30000;
        request.ReadWriteTimeout = 60000;
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var input = response.GetResponseStream())
        using (var output = File.Create(file))
        {
            long total = response.ContentLength, done = 0;
            var buf = new byte[1 << 16];
            int n;
            while ((n = input.Read(buf, 0, buf.Length)) > 0)
            {
                output.Write(buf, 0, n);
                done += n;
                if (total > 0) ui.Progress((int)(done * 100 / total));
            }
            if (total > 0 && done != total) throw new IOException("The download was cut off.");
        }
    }

    static string Sha256(string file)
    {
        using (var sha = SHA256.Create())
        using (var s = File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
    }

    static bool AppRunning()
    {
        string prefix = runtimeDir + Path.DirectorySeparatorChar;
        foreach (var p in Process.GetProcessesByName("electron"))
        {
            try { if (p.MainModule.FileName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true; }
            catch { }
        }
        return false;
    }

    // ------------------------------------------------------------------ git

    class Result { public int Code; public string Output; }

    static string FindGit()
    {
        foreach (string dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                string p = Path.Combine(dir.Trim().Trim('"'), "git.exe");
                if (dir.Trim().Length > 0 && File.Exists(p)) return p;
            }
            catch { }
        }
        foreach (var root in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) + "\\Programs" })
        {
            string p = Path.Combine(root, "Git", "cmd", "git.exe");
            if (File.Exists(p)) return p;
        }
        return null;
    }

    static Result Git(string git, string cwd, int timeoutMs, bool interactive, params string[] args)
    {
        var psi = new ProcessStartInfo(git, string.Join(" ", (cwd != null ? new[] { "-C", cwd } : new string[0]).Concat(args).Select(Quote)));
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";
        if (!interactive) psi.EnvironmentVariables["GCM_INTERACTIVE"] = "Never";
        var output = new StringBuilder();
        using (var p = new Process())
        {
            p.StartInfo = psi;
            p.OutputDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            if (!p.WaitForExit(timeoutMs > 0 ? timeoutMs : int.MaxValue))
            {
                try { p.Kill(); } catch { }
                return new Result { Code = -1, Output = "timed out" };
            }
            p.WaitForExit();
            lock (output) return new Result { Code = p.ExitCode, Output = output.ToString() };
        }
    }

    // ------------------------------------------------------------------ helpers

    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        var sb = new StringBuilder("\"");
        int bs = 0;
        foreach (char c in a)
        {
            if (c == '\\') { bs++; continue; }
            if (c == '"') { sb.Append('\\', bs * 2 + 1).Append('"'); bs = 0; continue; }
            sb.Append('\\', bs).Append(c);
            bs = 0;
        }
        return sb.Append('\\', bs * 2).Append('"').ToString();
    }

    static void Log(string line)
    {
        try
        {
            Directory.CreateDirectory(installDir);
            if (File.Exists(logPath) && new FileInfo(logPath).Length > 512 * 1024) File.Delete(logPath);
            File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine);
        }
        catch { }
    }

    static void Error(string message)
    {
        Log("error: " + message);
        if (!unattended) MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    // ------------------------------------------------------------------ progress window

    class Ui
    {
        volatile string status = "";
        volatile int progress = -1;
        public void Status(string s) { status = s; progress = -1; }
        public void Progress(int p) { progress = p; }
        public string StatusText { get { return status; } }
        public int Percent { get { return progress; } }
    }

    // Runs work on a background thread; the window only appears if it takes longer than showAfterMs.
    static void RunWithProgress(string title, int showAfterMs, Action<Ui> work)
    {
        var ui = new Ui();
        ui.Status(title);
        Exception error = null;
        var thread = new Thread(() => { try { work(ui); } catch (Exception e) { error = e; } });
        thread.IsBackground = true;
        thread.Start();
        if (!thread.Join(showAfterMs))
        {
            using (var form = new Form())
            {
                form.Text = Title;
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.ControlBox = false;
                form.StartPosition = FormStartPosition.CenterScreen;
                form.ClientSize = new Size(420, 96);
                form.ShowInTaskbar = true;
                try { form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
                var label = new Label { Left = 18, Top = 18, Width = 384, Height = 22, Text = ui.StatusText };
                var bar = new ProgressBar { Left = 18, Top = 50, Width = 384, Height = 18, Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30 };
                form.Controls.Add(label);
                form.Controls.Add(bar);
                var timer = new System.Windows.Forms.Timer { Interval = 100 };
                timer.Tick += (s, e) =>
                {
                    label.Text = ui.StatusText;
                    int p = ui.Percent;
                    if (p < 0) { if (bar.Style != ProgressBarStyle.Marquee) bar.Style = ProgressBarStyle.Marquee; }
                    else { if (bar.Style != ProgressBarStyle.Continuous) bar.Style = ProgressBarStyle.Continuous; bar.Value = Math.Max(0, Math.Min(100, p)); }
                    if (!thread.IsAlive) { timer.Stop(); form.Close(); }
                };
                form.Shown += (s, e) => timer.Start();
                Application.Run(form);
            }
            thread.Join();
        }
        if (error != null) throw new Exception(error.Message, error);
    }
}
