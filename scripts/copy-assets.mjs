import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const srcRenderer = join(root, "src", "renderer");
const distRenderer = join(root, "dist", "renderer");
const srcAssets = join(root, "assets");
const distAssets = join(root, "dist", "assets");

mkdirSync(distRenderer, { recursive: true });
cpSync(srcRenderer, distRenderer, {
  recursive: true,
  filter: (src) => !src.endsWith(".ts"),
});

const markedUmd = join(root, "node_modules", "marked", "lib", "marked.umd.js");
if (existsSync(markedUmd)) {
  const vendorDir = join(distRenderer, "vendor");
  mkdirSync(vendorDir, { recursive: true });
  cpSync(markedUmd, join(vendorDir, "marked.umd.js"));
}

try {
  mkdirSync(distAssets, { recursive: true });
  cpSync(srcAssets, distAssets, { recursive: true });
} catch {
  // assets folder optional
}
