import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const electronPkgDir = dirname(require.resolve("electron/package.json"));
if (!existsSync(join(electronPkgDir, "path.txt"))) {
  execFileSync(process.execPath, [join(electronPkgDir, "install.js")], {
    stdio: "inherit",
  });
}

const electronPath = require("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ["."], {
  stdio: "inherit",
  env,
  windowsHide: false,
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
