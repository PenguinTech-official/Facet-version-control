import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'

/**
 * Icons the way Explorer shows them: from the shell's own icon list (an app's own icon, a shortcut's target, a
 * folder's desktop.ini icon), and the icons inside a file (.exe, .dll, .ico) for picking a new one. Windows' API is
 * reached through one PowerShell process that stays open while it's used (a compiled helper, nothing downloaded).
 */

const CS = String.raw`
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
public static class FacetIcons {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEINFO { public IntPtr hIcon; public int iIcon; public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SHGetFileInfo(string p, uint a, ref SHFILEINFO i, uint s, uint f);
  [DllImport("shell32.dll")] static extern int SHGetImageList(int i, ref Guid riid, out IntPtr ppv);
  [DllImport("comctl32.dll")] static extern IntPtr ImageList_GetIcon(IntPtr himl, int i, uint flags);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern uint ExtractIconEx(string f, int i, IntPtr[] large, IntPtr[] small, uint n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint PrivateExtractIcons(string f, int i, int cx, int cy, IntPtr[] icons, int[] ids, uint n, uint flags);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern void SHChangeNotify(int e, uint f, string a, IntPtr b);

  static string Png(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    try {
      using (var ico = Icon.FromHandle(h)) using (var bmp = ico.ToBitmap()) using (var ms = new MemoryStream()) {
        bmp.Save(ms, ImageFormat.Png);
        return Convert.ToBase64String(ms.ToArray());
      }
    } finally { DestroyIcon(h); }
  }

  // The shell's icon for a path, 48 px (SHIL_EXTRALARGE).
  public static string Get(string path) {
    var info = new SHFILEINFO();
    if (SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf(info), 0x4000) == IntPtr.Zero) return "";
    var iid = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
    IntPtr list;
    if (SHGetImageList(2, ref iid, out list) != 0) return "";
    return Png(ImageList_GetIcon(list, info.iIcon, 1));
  }

  // Every icon inside a file, 48 px, separated by "|".
  public static string List(string file) {
    uint count = ExtractIconEx(file, -1, null, null, 0);
    var parts = new System.Collections.Generic.List<string>();
    for (int i = 0; i < count && i < 400; i++) {
      var h = new IntPtr[1]; var ids = new int[1];
      PrivateExtractIcons(file, i, 48, 48, h, ids, 1, 0);
      parts.Add(Png(h[0]));
    }
    return string.Join("|", parts);
  }

  // Tells Explorer (and the icon cache) that an item changed.
  public static void Changed(string path) { SHChangeNotify(0x00002000, 0x0005, path, IntPtr.Zero); }
}
`

const PS = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CS}
'@ -ReferencedAssemblies System.Drawing
$shell = New-Object -ComObject WScript.Shell
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $p = $line.Split([char]9)
  $r = ''
  try {
    switch ($p[1]) {
      'get' { $r = [FacetIcons]::Get($p[2]) }
      'list' { $r = [FacetIcons]::List($p[2]) }
      'lnk' { $s = $shell.CreateShortcut($p[2]); $r = $s.IconLocation + [char]9 + $s.TargetPath }
      'setlnk' { $s = $shell.CreateShortcut($p[2]); $s.IconLocation = $p[3]; $s.Save(); [FacetIcons]::Changed($p[2]); $r = 'ok' }
      'changed' { [FacetIcons]::Changed($p[2]); $r = 'ok' }
    }
  } catch { $r = '!' + $_.Exception.Message.Replace([char]10, ' ').Replace([char]13, ' ') }
  [Console]::Out.WriteLine($p[0] + [char]9 + $r)
}
`

let proc: ChildProcessWithoutNullStreams | null = null
let ready: Promise<void> | null = null
let idleTimer: NodeJS.Timeout | null = null
let nextId = 0
const waiting = new Map<string, (v: string) => void>()

function start(): Promise<void> {
  if (ready) return ready
  const encoded = Buffer.from(PS, 'utf16le').toString('base64')
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true })
  proc = p
  ready = new Promise((resolve, reject) => {
    const rl = createInterface({ input: p.stdout })
    rl.on('line', (line) => {
      if (line === 'ready') return resolve()
      const tab = line.indexOf('\t')
      if (tab < 0) return
      const done = waiting.get(line.slice(0, tab))
      waiting.delete(line.slice(0, tab))
      done?.(line.slice(tab + 1))
    })
    p.on('error', reject)
    p.on('exit', () => {
      proc = null
      ready = null
      for (const done of waiting.values()) done('!The icon helper stopped.')
      waiting.clear()
      reject(new Error('The icon helper stopped.'))
    })
  })
  ready.catch(() => undefined)
  return ready
}

/** One request; the helper closes itself after a minute with nothing to do. */
async function ask(cmd: string, ...args: string[]): Promise<string> {
  if (process.platform !== 'win32' || args.some((a) => /[\t\r\n]/.test(a))) return '!'
  await start()
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => proc?.stdin.end(), 60_000)
  const id = String(++nextId)
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    proc!.stdin.write([id, cmd, ...args].join('\t') + '\n')
  })
}

const png = (b64: string): string | null => (b64 && !b64.startsWith('!') ? `data:image/png;base64,${b64}` : null)

/** The icon Explorer shows for this file or folder, as a data URL. */
export async function shellIcon(path: string): Promise<string | null> {
  return png(await ask('get', path).catch(() => ''))
}

/** The icons inside an .exe, .dll or .ico (for picking one). */
export async function iconsInFile(file: string): Promise<(string | null)[]> {
  const r = await ask('list', file).catch(() => '!')
  if (r.startsWith('!')) return []
  return r ? r.split('|').map(png) : []
}

/** A shortcut's icon ("C:\\x.dll,3", or "" for its target's) and target. */
export async function shortcutInfo(lnk: string): Promise<{ icon: string; target: string } | null> {
  const r = await ask('lnk', lnk).catch(() => '!')
  if (r.startsWith('!')) return null
  const [icon, target] = r.split('\t')
  return { icon: icon === ',0' ? '' : icon, target: target ?? '' }
}

/** Sets a shortcut's icon ("file,index"; ",0" puts its target's back). Returns an error message, or null. */
export async function setShortcutIcon(lnk: string, location: string): Promise<string | null> {
  const r = await ask('setlnk', lnk, location).catch((e: Error) => '!' + e.message)
  return r === 'ok' ? null : r.slice(1) || "Couldn't change the icon."
}

/** Lets Explorer know an item's icon changed. */
export function iconChanged(path: string): void {
  void ask('changed', path).catch(() => undefined)
}
