/**
 * Copies Gradium `phonon-tts` browser ESM + Web Worker + WebAssembly runtime files
 * from `node_modules/phonon-tts` into `public/phonon/` so Expo Web serves them
 * natively with intact `import.meta.url` resolution and proper `.wasm` MIME types.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(__dirname, "..");
const srcDir = path.join(mobileRoot, "node_modules", "phonon-tts");
const outDir = path.join(mobileRoot, "public", "phonon");

if (!fs.existsSync(srcDir)) {
  console.warn("[sync-phonon] node_modules/phonon-tts not found; skipping.");
  process.exit(0);
}

const ENTRIES = [
  "index.js",
  "worker.js",
  "hub.js",
  "fetch.js",
  "wav.js",
  "simd.js",
  "threads.js",
  "device.js",
  "gpu",
  "wasm",
  "wasm-threads",
];

fs.mkdirSync(outDir, { recursive: true });

for (const entry of ENTRIES) {
  const from = path.join(srcDir, entry);
  const to = path.join(outDir, entry);
  if (fs.existsSync(from)) {
    fs.cpSync(from, to, { recursive: true, force: true });
  }
}

const bridgeSource = `import { PhononTTS, DEFAULT_MODEL } from "./index.js";
window.__LANTERN_PHONON_TTS__ = { PhononTTS, DEFAULT_MODEL };
window.dispatchEvent(new CustomEvent("lantern:phonon-ready"));
`;

fs.writeFileSync(path.join(outDir, "bridge.mjs"), bridgeSource, "utf8");
console.log(`Synced Gradium Phonon 31M web runtime -> ${outDir}`);
