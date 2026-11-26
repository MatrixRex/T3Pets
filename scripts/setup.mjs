import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
export const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
export const xmlEscape = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");

export function macLauncher(electron, project, path) {
  return `#!/bin/sh\nexport PATH=${shellQuote(path)}\nunset ELECTRON_RUN_AS_NODE\nexec ${shellQuote(electron)} ${shellQuote(project)}\n`;
}

export function launchAgent(launcher) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.t3pets</string>
<key>ProgramArguments</key><array><string>${xmlEscape(launcher)}</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`;
}

function setupWindows(electron, startup) {
  // Values travel as JSON through the environment, never as PowerShell source.
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$settings = $env:T3PETS_SETUP | ConvertFrom-Json
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'T3Pets'
New-Item -ItemType Directory -Path $menu -Force | Out-Null
$startupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'T3Pets.lnk'
$paths = @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'T3Pets.lnk'), (Join-Path $menu 'T3Pets.lnk'))
if ($settings.startup) { $paths += $startupLink }
elseif (Test-Path -LiteralPath $startupLink) { Remove-Item -LiteralPath $startupLink }
$shell = New-Object -ComObject WScript.Shell
foreach ($path in $paths) {
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = $settings.electron
  $link.Arguments = '"' + $settings.root + '"'
  $link.WorkingDirectory = $settings.root
  $link.Description = 'T3Pets floating bubbles for T3 Code'
  $link.Save()
  Write-Output "Created $path"
}
`;
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    env: { ...process.env, T3PETS_SETUP: JSON.stringify({ root, electron, startup }) },
    stdio: "inherit",
    windowsHide: true,
  });
}

function setupMac(electron, startup) {
  const contents = join(homedir(), "Applications", "T3Pets.app", "Contents");
  const launcher = join(contents, "MacOS", "T3Pets");
  const plist = join(homedir(), "Library", "LaunchAgents", "local.t3pets.plist");
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, macLauncher(electron, root, process.env.PATH ?? "/usr/bin:/bin"), { mode: 0o755 });
  writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>T3Pets</string>
<key>CFBundleIdentifier</key><string>local.t3pets.launcher</string>
<key>CFBundleExecutable</key><string>T3Pets</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>\n`);
  if (existsSync(plist)) {
    // An unloaded job is normal; removing the plist still disables the next login.
    try { execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}`, plist], { stdio: "ignore" }); } catch {}
  }
  if (startup) {
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, launchAgent(launcher));
  } else {
    rmSync(plist, { force: true });
  }
  console.log(`Created ${dirname(contents)}\nFind T3Pets in your home Applications folder.`);
}

export function main(args = process.argv.slice(2)) {
  if (args.includes("--help")) {
    console.log("pnpm run setup [--no-startup]\nCreates launch shortcuts and enables startup at sign-in.\n--no-startup creates shortcuts and disables startup.");
    return;
  }
  if (args.some((arg) => arg !== "--no-startup")) throw new Error("Unknown option. Use --help.");
  if (!["win32", "darwin"].includes(process.platform)) throw new Error("Setup currently supports Windows and macOS.");
  if (!existsSync(join(root, "dist", "main", "index.js"))) throw new Error("Run pnpm build first.");
  const electronDir = dirname(require.resolve("electron/package.json"));
  if (!existsSync(join(electronDir, "path.txt"))) {
    execFileSync(process.execPath, [join(electronDir, "install.js")], { stdio: "inherit" });
  }
  const electron = require("electron");
  if (!existsSync(electron)) throw new Error("Electron is missing. Reinstall dependencies and try again.");
  const startup = !args.includes("--no-startup");
  if (process.platform === "win32") setupWindows(electron, startup);
  else setupMac(electron, startup);
  console.log(`Startup at sign-in ${startup ? "enabled" : "disabled"}. You can launch T3Pets without a console.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
