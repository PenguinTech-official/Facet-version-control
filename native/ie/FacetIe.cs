// Internet Explorer mode for one Auralis tab: hosts Windows' own IE engine (32-bit, as camera plug-ins are) in a child
// window of Auralis. One process per tab, so a plug-in that hangs or crashes takes only its tab with it.
// Auralis talks to it in JSON lines: commands on stdin, events on stdout. It ends when stdin closes.
// Built by scripts/build-ie.mjs with Windows' own C# compiler (C# 5).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
    static StreamWriter _out;
    static readonly object Gate = new object();

    public static void Send(string type, params object[] pairs)
    {
        var d = new Dictionary<string, object>();
        d["type"] = type;
        for (int i = 0; i + 1 < pairs.Length; i += 2) d[(string)pairs[i]] = pairs[i + 1];
        lock (Gate)
        {
            try { _out.WriteLine(new JavaScriptSerializer().Serialize(d)); }
            catch (IOException) { Environment.Exit(0); }
        }
    }

    [STAThread]
    static void Main()
    {
        var utf8 = new UTF8Encoding(false);
        _out = new StreamWriter(Console.OpenStandardOutput(), utf8);
        _out.AutoFlush = true;
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        Application.EnableVisualStyles();
        Features();

        var first = input.ReadLine();
        if (first == null) return;
        var open = Parse(first);
        var hosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var h in (System.Collections.IEnumerable)open["hosts"]) hosts.Add((string)h);
        var host = new HostWindow(new IntPtr(long.Parse((string)open["parent"])), hosts);
        host.Place(open);
        host.Navigate((string)open["url"]);

        var reader = new Thread(delegate()
        {
            string line;
            while ((line = input.ReadLine()) != null)
            {
                var cmd = Parse(line);
                try { host.BeginInvoke(new Action(delegate { host.Run(cmd); })); }
                catch (InvalidOperationException) { break; }
            }
            Environment.Exit(0);
        });
        reader.IsBackground = true;
        reader.Start();
        Application.AddMessageFilter(new Keys2());
        Application.Run();
    }

    static Dictionary<string, object> Parse(string line)
    {
        return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line);
    }

    /// <summary>How IE's engine behaves in this program only (per user, by file name): IE 11, with IE's own protections on.</summary>
    static void Features()
    {
        var on = new Dictionary<string, int> {
            { "FEATURE_BROWSER_EMULATION", 11000 },
            { "FEATURE_ADDON_MANAGEMENT", 1 },
            { "FEATURE_SAFE_BINDTOOBJECT", 1 },
            { "FEATURE_LOCALMACHINE_LOCKDOWN", 1 },
            { "FEATURE_BLOCK_LMZ_OBJECT", 1 },
            { "FEATURE_BLOCK_LMZ_SCRIPT", 1 },
            { "FEATURE_ZONE_ELEVATION", 1 },
            { "FEATURE_WINDOW_RESTRICTIONS", 1 },
            { "FEATURE_HTTP_USERNAME_PASSWORD_DISABLE", 1 },
            { "FEATURE_SSLUX", 1 },
            { "FEATURE_DISABLE_NAVIGATION_SOUNDS", 1 }
        };
        foreach (var f in on)
            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Internet Explorer\Main\FeatureControl\" + f.Key))
                if (!f.Value.Equals(k.GetValue("FacetIe.exe"))) k.SetValue("FacetIe.exe", f.Value, RegistryValueKind.DWord);
    }
}

/// <summary>Auralis's own shortcuts go back to Auralis, also while the page has the keyboard.</summary>
sealed class Keys2 : IMessageFilter
{
    public bool PreFilterMessage(ref Message m)
    {
        if (m.Msg != 0x100 && m.Msg != 0x104) return false; // WM_KEYDOWN, WM_SYSKEYDOWN
        var k = (Keys)(int)m.WParam;
        var mod = Control.ModifierKeys;
        bool ctrl = (mod & Keys.Control) != 0, shift = (mod & Keys.Shift) != 0, alt = (mod & Keys.Alt) != 0;
        string key = null;
        if (ctrl && !alt)
        {
            if (k == Keys.Tab) key = "Tab";
            else if (k == Keys.Oemcomma) key = ",";
            else if ("TWKLRDNHJ".IndexOf((char)k) >= 0 && k >= Keys.A && k <= Keys.Z) key = ((char)k).ToString().ToLowerInvariant();
            else if (k >= Keys.D1 && k <= Keys.D9) key = ((char)k).ToString();
        }
        else if (k == Keys.F5 || k == Keys.F6) key = k.ToString();
        else if (alt && !ctrl && (k == Keys.Left || k == Keys.Right)) key = "Arrow" + k;
        if (key == null) return false;
        Program.Send("key", "key", key, "ctrlKey", ctrl, "shiftKey", shift, "altKey", alt);
        return true;
    }
}

/// <summary>A child window of Auralis's window, over the tab's page area.</summary>
sealed class HostWindow : ContainerControl
{
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr w, uint key, byte alpha, uint flags);

    readonly IntPtr _parent;
    readonly HashSet<string> _hosts;
    readonly Browser _web;
    string _told;

    public HostWindow(IntPtr parent, HashSet<string> hosts)
    {
        _parent = parent;
        _hosts = hosts;
        BackColor = Color.White;
        _web = new Browser { Dock = DockStyle.Fill, AllowWebBrowserDrop = false, IsWebBrowserContextMenuEnabled = true };
        _web.Navigating += delegate(object s, WebBrowserNavigatingEventArgs e)
        {
            if (Allowed(e.Url)) return;
            e.Cancel = true;
            Program.Send("blocked", "url", e.Url.ToString());
        };
        _web.Navigated += delegate
        {
            State();
            try { _web.Document.Window.Error += delegate(object s, HtmlElementErrorEventArgs e) { e.Handled = true; }; }
            catch (Exception) { }
        };
        _web.DocumentCompleted += delegate { State(); };
        _web.CanGoBackChanged += delegate { State(); };
        _web.CanGoForwardChanged += delegate { State(); };
        _web.DocumentTitleChanged += delegate { Program.Send("title", "title", _web.DocumentTitle); };
        _web.Opening += delegate(string url)
        {
            Uri u;
            if (Uri.TryCreate(url, UriKind.Absolute, out u)) Program.Send(Allowed(u) ? "newtab" : "blocked", "url", url);
        };
        // A page stopped half-way doesn't say it's done: look now and then.
        var watch = new System.Windows.Forms.Timer { Interval = 700 };
        watch.Tick += delegate { State(); };
        watch.Start();
        Controls.Add(_web);
        CreateControl();
        SetLayeredWindowAttributes(Handle, 0, 255, 2);
        HandleDestroyed += delegate { Environment.Exit(0); };
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            p.Parent = _parent;
            // Layered: Windows gives it a surface of its own. Without one it shares Auralis's, which paints over it.
            p.ExStyle |= 0x00080000;
            p.Style = unchecked((int)0x46000000); // WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN
            return p;
        }
    }

    /// <summary>Only the sites allowed in Auralis: nothing else may run plug-ins here, not in a frame either.</summary>
    bool Allowed(Uri u)
    {
        if (u.Scheme == "http" || u.Scheme == "https") return _hosts.Contains(u.Host);
        return u.ToString() == "about:blank" || u.Scheme == "javascript" || u.Scheme == "res";
    }

    void State()
    {
        var url = _web.Url == null ? "" : _web.Url.ToString();
        bool loading = _web.IsBusy && _web.ReadyState != WebBrowserReadyState.Complete && _web.ReadyState != WebBrowserReadyState.Interactive;
        var now = url + " " + _web.CanGoBack + _web.CanGoForward + loading;
        if (now == _told) return;
        _told = now;
        Program.Send("state", "url", url, "back", _web.CanGoBack, "forward", _web.CanGoForward, "loading", loading);
    }

    public void Navigate(string url) { _web.Navigate(url); }

    public void Place(Dictionary<string, object> c)
    {
        bool show = (bool)c["show"];
        // On top of its siblings (Auralis draws its page in one), without taking the keyboard.
        SetWindowPos(Handle, IntPtr.Zero, Convert.ToInt32(c["x"]), Convert.ToInt32(c["y"]), Convert.ToInt32(c["w"]), Convert.ToInt32(c["h"]),
            0x0010u | (show ? 0x0040u : 0x0080u));
    }

    public void Run(Dictionary<string, object> c)
    {
        switch ((string)c["cmd"])
        {
            case "place": Place(c); break;
            case "go": Navigate((string)c["url"]); break;
            case "back": _web.GoBack(); break;
            case "forward": _web.GoForward(); break;
            case "reload": _web.Refresh(WebBrowserRefreshOption.Completely); break;
            case "stop": _web.Stop(); State(); break;
            case "fill": Fill((string)c["host"], (string)c["user"], (string)c["pass"]); break;
        }
    }

    /// <summary>Puts a sign-in into the page's own boxes, once. Many devices build their page late, so it waits a while.</summary>
    void Fill(string host, string user, string pass)
    {
        int tries = 0;
        var timer = new System.Windows.Forms.Timer { Interval = 500 };
        timer.Tick += delegate
        {
            bool done = false;
            try { done = _web.Url != null && string.Equals(_web.Url.Host, host, StringComparison.OrdinalIgnoreCase) && _web.Document != null && FillIn(_web.Document, user, pass, 0); }
            catch (Exception) { } // the page is changing: next time
            if (!done && ++tries < 120) return;
            timer.Dispose();
            user = pass = null;
            Program.Send("filled", "ok", done);
        };
        timer.Start();
    }

    static bool FillIn(HtmlDocument doc, string user, string pass, int depth)
    {
        HtmlElement name = null;
        foreach (HtmlElement e in doc.GetElementsByTagName("input"))
        {
            var type = (e.GetAttribute("type") ?? "").ToLowerInvariant();
            if (e.OffsetRectangle.Width <= 0 || e.OffsetRectangle.Height <= 0) continue;
            if (type == "password")
            {
                if (name != null && !string.IsNullOrEmpty(user)) Set(doc, name, user);
                Set(doc, e, pass);
                return true;
            }
            if (type == "" || type == "text" || type == "email") name = e;
        }
        if (depth < 3 && doc.Window != null && doc.Window.Frames != null)
            foreach (HtmlWindow f in doc.Window.Frames)
            {
                try { if (FillIn(f.Document, user, pass, depth + 1)) return true; }
                catch (UnauthorizedAccessException) { } // a frame of another site: never
            }
        return false;
    }

    static void Set(HtmlDocument doc, HtmlElement e, string value)
    {
        dynamic el = e.DomElement;
        el.value = value;
        dynamic d = doc.DomDocument;
        foreach (var name in new[] { "input", "change" })
        {
            try
            {
                dynamic ev = d.createEvent("HTMLEvents");
                ev.initEvent(name, true, false);
                el.dispatchEvent(ev);
            }
            catch (Exception) // pages in an old document mode
            {
                try { if (name == "change") el.fireEvent("onchange"); } catch (Exception) { }
            }
        }
    }
}

/// <summary>The WebBrowser control, plus the address of windows a page wants to open.</summary>
sealed class Browser : WebBrowser
{
    public event Action<string> Opening;
    AxHost.ConnectionPointCookie _cookie;

    protected override void CreateSink()
    {
        base.CreateSink();
        _cookie = new AxHost.ConnectionPointCookie(ActiveXInstance, new Sink(this), typeof(IEvents));
    }

    protected override void DetachSink()
    {
        if (_cookie != null) _cookie.Disconnect();
        _cookie = null;
        base.DetachSink();
    }

    [ComImport, Guid("34A715A0-6587-11D0-924A-0020AFC7AC4D"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    interface IEvents
    {
        [DispId(273)]
        void NewWindow3([In, Out, MarshalAs(UnmanagedType.IDispatch)] ref object window, [In, Out] ref bool cancel, [In] uint flags,
            [In, MarshalAs(UnmanagedType.BStr)] string context, [In, MarshalAs(UnmanagedType.BStr)] string url);
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class Sink : StandardOleMarshalObject, IEvents
    {
        readonly Browser _owner;
        public Sink(Browser owner) { _owner = owner; }
        public void NewWindow3(ref object window, ref bool cancel, uint flags, string context, string url)
        {
            cancel = true;
            if (_owner.Opening != null) _owner.Opening(url);
        }
    }
}
