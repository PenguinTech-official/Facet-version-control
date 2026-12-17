import { spawn } from 'node:child_process'
import type { ShellDialog } from '@shared/fs'

/**
 * Windows' own dialogs that have no Electron API: Format and the Properties sheet (Security, Details, Previous
 * versions). Each opens from a hidden PowerShell that lives until its dialog
 * closes, since the shell hosts those dialogs in the process that asked for them. The path goes in through an environment
 * variable, never into the script's text.
 */

const NATIVE = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FacetShell {
  [DllImport("shell32.dll")] public static extern uint SHFormatDrive(IntPtr hwnd, uint drive, uint fmtID, uint options);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern bool SHObjectProperties(IntPtr hwnd, uint type, string name, string page);
  public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  /** True while this process shows a window (the dialog it opened). */
  public static bool HasWindow() {
    uint me = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    bool found = false;
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (pid == me && IsWindowVisible(h)) { found = true; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  /** Waits for the dialog to appear (up to 15 s), then for it to close (up to 2 h). */
  public static void WaitForDialog() {
    for (int i = 0; i < 150 && !HasWindow(); i++) System.Threading.Thread.Sleep(100);
    for (int i = 0; i < 14400 && HasWindow(); i++) System.Threading.Thread.Sleep(500);
  }
}
"@
$p = $env:FACET_SHELL_PATH
`

const SCRIPTS: Record<ShellDialog, string> = {
  // Drive index: A: is 0. SHFORMAT_ID_DEFAULT, no options; the call returns when the dialog closes.
  format: `${NATIVE}
[void][FacetShell]::SHFormatDrive([IntPtr]::Zero, [uint32]([int][char]$p.ToUpper()[0] - 65), 0xFFFF, 0)`,
  // SHOP_FILEPATH
  properties: `${NATIVE}
if ([FacetShell]::SHObjectProperties([IntPtr]::Zero, 2, $p, $null)) { [FacetShell]::WaitForDialog() }`
}

/** Opens the dialog and returns at once; the helper exits when the dialog closes. */
export function openShellDialog(kind: ShellDialog, path: string): void {
  if (process.platform !== 'win32') return
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPTS[kind], 'utf16le').toString('base64')], {
    env: { ...process.env, FACET_SHELL_PATH: path },
    windowsHide: true,
    detached: true,
    stdio: 'ignore'
  })
  child.on('error', () => undefined)
  child.unref()
}
