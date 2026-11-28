// Native folder picker.
//
// A web page cannot hand you an absolute path: the browser's folder input
// exposes file handles, never the path, and stays inside a sandbox. Because this
// server runs on the same machine as the browser, it can open the operating
// system's own dialog instead and return the chosen path as plain text.
//
// Each platform is best effort. When no dialog is available the caller is told
// so, and the interface falls back to typing the path.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DIALOG_TIMEOUT_MS = 5 * 60_000;

const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms | Out-Null

# A FolderBrowserDialog owned by nothing opens behind the browser, which looks
# exactly like a hang. A tiny topmost owner form forces it to the foreground.
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.SetBounds(0, 0, 1, 1)
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$owner.Show()

$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose the folder that holds your videos'
$dialog.ShowNewFolderButton = $false

$result = $dialog.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dialog.SelectedPath
}
`;

/** Which dialog strategy this platform has, if any. */
export function nativePickerKind(platform = process.platform) {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  if (platform === "linux") return "linux";
  return null;
}

export function canPickNatively(platform = process.platform) {
  return nativePickerKind(platform) !== null;
}

/**
 * Opens the system folder dialog and resolves to the chosen path, or null when
 * the user cancels. Throws `PICKER_UNAVAILABLE` when the platform has no dialog
 * or the helper is missing, so the interface can say what to do instead.
 */
export async function pickFolder({ platform = process.platform, run = execFileAsync } = {}) {
  const kind = nativePickerKind(platform);
  const unavailable = (cause) =>
    Object.assign(new Error("no native folder dialog is available on this system"), {
      code: "PICKER_UNAVAILABLE",
      cause,
    });

  try {
    if (kind === "windows") {
      // -STA is required: the WinForms dialog refuses to open otherwise.
      const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", WINDOWS_SCRIPT], {
        timeout: DIALOG_TIMEOUT_MS,
        windowsHide: true,
      });
      return firstLine(stdout);
    }

    if (kind === "macos") {
      const { stdout } = await run("osascript", ["-e", 'POSIX path of (choose folder with prompt "Choose the folder that holds your videos")'], {
        timeout: DIALOG_TIMEOUT_MS,
      });
      return firstLine(stdout);
    }

    if (kind === "linux") {
      // zenity on GNOME, kdialog on KDE; whichever exists wins.
      for (const [command, args] of [
        ["zenity", ["--file-selection", "--directory", "--title=Choose the folder that holds your videos"]],
        ["kdialog", ["--getexistingdirectory", ".", "--title", "Choose the folder that holds your videos"]],
      ]) {
        try {
          const { stdout } = await run(command, args, { timeout: DIALOG_TIMEOUT_MS });
          const path = firstLine(stdout);
          if (path !== null) return path;
        } catch (error) {
          if (error.code === "ENOENT") continue; // try the next helper
          if (typeof error.code === "number") return null; // dialog closed by the user
          throw error;
        }
      }
      throw unavailable();
    }

    throw unavailable();
  } catch (error) {
    if (error.code === "PICKER_UNAVAILABLE") throw error;
    if (error.code === "ENOENT") throw unavailable(error);
    // A non-zero exit usually means the user cancelled the dialog.
    if (typeof error.code === "number") return null;
    throw error;
  }
}

function firstLine(stdout) {
  if (typeof stdout !== "string") return null;
  const line = stdout.split(/\r?\n/).find((entry) => entry.trim() !== "");
  return line === undefined ? null : line.trim();
}
