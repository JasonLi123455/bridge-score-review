using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new BridgeLauncher());
    }
}

internal sealed class BridgeLauncher : Form
{
    private readonly string appDirectory = AppDomain.CurrentDomain.BaseDirectory;
    private readonly object logLock = new object();
    private readonly HttpClient http = new HttpClient(new HttpClientHandler { UseProxy = false })
    {
        Timeout = TimeSpan.FromMilliseconds(900)
    };
    private readonly Label status = new Label();
    private readonly TextBox addresses = new TextBox();
    private readonly Button open = new Button();
    private readonly Button retry = new Button();
    private readonly string logPath;
    private Process ownedProcess;
    private string localUrl;
    private bool starting;
    private bool closing;
    private bool allowClose;

    internal BridgeLauncher()
    {
        logPath = Path.Combine(appDirectory, "启动日志.txt");
        Text = "桥协周常计分启动器";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(640, 354);
        MinimumSize = new Size(565, 330);
        Font = new Font("Microsoft YaHei UI", 10);
        BackColor = Color.FromArgb(244, 249, 247);
        ForeColor = Color.FromArgb(18, 60, 56);

        var layout = new TableLayoutPanel {
            Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 6, Padding = new Padding(22)
        };
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 48));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 27));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
        Controls.Add(layout);
        var title = new Label {
            Text = "桥协周常计分", Dock = DockStyle.Fill,
            Font = new Font(Font.FontFamily, 19, FontStyle.Bold)
        };
        layout.Controls.Add(title, 0, 0);
        status.Dock = DockStyle.Fill;
        status.Text = "准备启动";
        status.Font = new Font(Font, FontStyle.Bold);
        layout.Controls.Add(status, 0, 1);
        layout.Controls.Add(new Label {
            Text = "访问地址", Dock = DockStyle.Fill
        }, 0, 2);
        addresses.Multiline = true;
        addresses.ReadOnly = true;
        addresses.BackColor = Color.White;
        addresses.ScrollBars = ScrollBars.Vertical;
        addresses.Dock = DockStyle.Fill;
        layout.Controls.Add(addresses, 0, 3);
        layout.Controls.Add(new Label {
            Text = "手机需与主机处于同一网络。服务运行期间请保留此窗口。",
            TextAlign = ContentAlignment.MiddleLeft, Dock = DockStyle.Fill
        }, 0, 4);

        var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false };
        layout.Controls.Add(actions, 0, 5);
        AddButton(actions, open, "打开网页", OpenPage);
        open.BackColor = Color.FromArgb(18, 96, 79);
        open.ForeColor = Color.White;
        open.FlatStyle = FlatStyle.Flat;
        open.Enabled = false;
        AddButton(actions, retry, "重新启动", StartService);
        AddButton(actions, new Button(), "查看日志", OpenLog);
        AddButton(actions, new Button(), "退出", Close);
        Shown += delegate { StartService(); };
        FormClosing += StopService;
    }

    private static void AddButton(Control parent, Button button, string text, Action action)
    {
        button.Text = text;
        button.Size = new Size(105, 35);
        button.Margin = new Padding(0, 4, 8, 0);
        button.Click += delegate { action(); };
        parent.Controls.Add(button);
    }

    private void WriteLog(string message)
    {
        if (String.IsNullOrWhiteSpace(message)) return;
        lock (logLock)
        {
            try {
                File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") +
                    "  " + message + Environment.NewLine, Encoding.UTF8);
            } catch (IOException) {
                // Startup feedback stays visible when the application directory is read-only.
            } catch (UnauthorizedAccessException) {
            }
        }
    }

    private async Task<Dictionary<string, object>> ReadHealth(int port)
    {
        try
        {
            string json = await http.GetStringAsync(Url(port) + "api/health");
            var response = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
            object ok, app;
            if (response != null && response.TryGetValue("ok", out ok) && Object.Equals(ok, true)
                && response.TryGetValue("app", out app) && Object.Equals(app, "bridge-club-scoring"))
                return response;
        }
        catch (HttpRequestException) { }
        catch (TaskCanceledException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        return null;
    }

    private static string Url(int port)
    {
        return "http://127.0.0.1:" + port + "/";
    }

    private static bool PortAvailable(int port)
    {
        var listener = new TcpListener(IPAddress.Any, port);
        try
        {
            listener.ExclusiveAddressUse = true;
            listener.Start();
            return true;
        }
        catch (SocketException) { return false; }
        finally { listener.Stop(); }
    }

    private Process RunServer(string node, int port)
    {
        var configuration = new ProcessStartInfo(node, "server.mjs") {
            WorkingDirectory = appDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        configuration.EnvironmentVariables["BRIDGE_PORT"] = port.ToString();
        configuration.EnvironmentVariables["BRIDGE_HOST"] = "0.0.0.0";
        configuration.EnvironmentVariables["BRIDGE_OPEN_BROWSER"] = "0";
        configuration.EnvironmentVariables["BRIDGE_LAUNCHER_PIPE"] = "1";
        var process = new Process { StartInfo = configuration, EnableRaisingEvents = true };
        process.OutputDataReceived += (sender, args) => WriteLog(args.Data);
        process.ErrorDataReceived += (sender, args) => WriteLog(args.Data);
        process.Exited += delegate {
            if (IsDisposed || !IsHandleCreated) return;
            try {
                BeginInvoke(new Action(() => {
                    if (process != ownedProcess || closing || starting) return;
                    localUrl = null;
                    status.Text = "服务已退出，可查看日志或重新启动。";
                    open.Enabled = false;
                    retry.Enabled = true;
                }));
            } catch (InvalidOperationException) { }
        };
        if (!process.Start()) throw new InvalidOperationException("Windows 无法启动计分服务。");
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        return process;
    }

    private async void StartService()
    {
        if (starting || closing || localUrl != null) return;
        starting = true;
        retry.Enabled = false;
        status.Text = "正在启动计分服务…";
        addresses.Clear();
        try
        {
            await StopOwnedProcess();
            var node = Path.Combine(appDirectory, "runtime", "node.exe");
            if (!File.Exists(node) || !File.Exists(Path.Combine(appDirectory, "server.mjs"))
                || !File.Exists(Path.Combine(appDirectory, "dist", "index.html")))
                throw new FileNotFoundException("程序文件不完整。请将整个 ZIP 解压到同一文件夹。");
            var configured = Environment.GetEnvironmentVariable("BRIDGE_PORT");
            int preferred = 8787;
            if (!String.IsNullOrEmpty(configured) &&
                (!Int32.TryParse(configured, out preferred) || preferred < 1 || preferred > 65535))
                throw new InvalidOperationException("BRIDGE_PORT 必须是 1–65535 之间的端口。");

            WriteLog("启动计分服务。首选端口 " + preferred);
            for (int port = preferred; port <= Math.Min(preferred + 7, 65535) && !closing; port++)
            {
                var existing = await ReadHealth(port);
                if (closing) return;
                if (existing != null)
                {
                    ShowReady(port, existing);
                    return;
                }
                if (!PortAvailable(port))
                {
                    WriteLog("端口已占用 " + port);
                    continue;
                }

                ownedProcess = RunServer(node, port);
                for (int attempt = 0; attempt < 32 && !closing; attempt++)
                {
                    var health = await ReadHealth(port);
                    if (closing) return;
                    if (health != null)
                    {
                        ShowReady(port, health);
                        return;
                    }
                    if (ownedProcess.HasExited)
                    {
                        WriteLog("计分服务退出，错误码 " + ownedProcess.ExitCode);
                        throw new InvalidOperationException("计分服务提前退出，详情见启动日志。");
                    }
                    await Task.Delay(220);
                }
                if (closing) return;
                await StopOwnedProcess();
                throw new InvalidOperationException("等待计分服务响应超时，详情见启动日志。");
            }
            if (!closing) throw new InvalidOperationException("首选端口和备用端口均被占用。");
        }
        catch (Exception ex)
        {
            WriteLog(ex.GetType().Name + "  " + ex.Message);
            if (!closing) status.Text = ex.Message;
        }
        finally
        {
            starting = false;
            retry.Enabled = !closing && localUrl == null;
        }
    }

    private void ShowReady(int port, Dictionary<string, object> health)
    {
        localUrl = Url(port);
        var lines = new List<string> { "电脑  " + localUrl };
        object urls;
        if (health.TryGetValue("lanUrls", out urls) && urls is System.Collections.IEnumerable)
            foreach (object url in (System.Collections.IEnumerable)urls)
                if (url is string) lines.Add("手机  " + url);
        addresses.Text = String.Join(Environment.NewLine, lines);
        status.Text = "网页已启动";
        open.Enabled = true;
        WriteLog("计分网页已就绪 " + localUrl);
        if (Environment.GetEnvironmentVariable("BRIDGE_OPEN_BROWSER") != "0") OpenPage();
    }

    private void OpenPage()
    {
        if (localUrl == null) return;
        try { Process.Start(new ProcessStartInfo(localUrl) { UseShellExecute = true }); }
        catch (Exception ex)
        {
            WriteLog("打开浏览器失败 " + ex.Message);
            status.Text = "网页已启动。请将上方的电脑地址复制到浏览器。";
        }
    }

    private void OpenLog()
    {
        try
        {
            if (!File.Exists(logPath)) WriteLog("打开启动日志。");
            Process.Start(new ProcessStartInfo(logPath) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            WriteLog(ex.Message);
            status.Text = "无法打开启动日志，请检查程序文件夹的写入权限。";
        }
    }

    private async Task StopOwnedProcess()
    {
        var process = ownedProcess;
        ownedProcess = null;
        if (process == null) return;
        try
        {
            if (process.HasExited) return;
            try
            {
                process.StandardInput.WriteLine("stop");
                process.StandardInput.Flush();
            }
            catch (IOException) { }
            if (!await Task.Run(() => process.WaitForExit(95000)) && !process.HasExited)
            {
                WriteLog("等待服务退出超时。");
                process.Kill();
            }
        }
        finally { process.Dispose(); }
    }

    private async void StopService(object sender, FormClosingEventArgs eventArgs)
    {
        if (allowClose) return;
        eventArgs.Cancel = true;
        if (closing) return;
        closing = true;
        open.Enabled = false;
        retry.Enabled = false;
        status.Text = "正在关闭计分服务…";
        try { await StopOwnedProcess(); }
        catch (Exception ex) { WriteLog("关闭服务失败 " + ex.Message); }
        allowClose = true;
        BeginInvoke(new Action(Close));
    }
}
