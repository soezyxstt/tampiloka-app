import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Command resolution for `tauri build` via pnpm — without ever passing a
 * Windows binary to Node as a script.
 *
 * Bug history: on Windows `pnpm/action-setup` sets `npm_execpath` to
 * `...pnpm.exe`. Passing that path as the first argument to
 * `process.execPath` (Node) crashed with
 * `ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".exe"`.
 *
 * Resolution (all with `shell: false`, secrets stay in `env`, never argv):
 * - `.js` / `.cjs` / `.mjs` (case-insensitive): run the pnpm entry with
 *   Node — `{ file: execPath, args: [npmExecPath, "exec", "tauri", ...] }`.
 * - `.exe` (Windows standalone pnpm binary): run it directly —
 *   `{ file: npmExecPath, args: ["exec", "tauri", ...] }`.
 * - `.cmd` / `.bat` (Windows batch wrapper): batch files cannot be spawned
 *   reliably with `shell: false`, so go through `cmd.exe`
 *   (`%ComSpec%` or `cmd.exe`) with `/d /s /c` and a single quoted command
 *   string (no unescaped shell metacharacters from user input).
 * - anything else (extensionless shims such as `/usr/local/bin/pnpm`,
 *   unknown extensions): treat `npmExecPath` as a directly executable
 *   binary — `{ file: npmExecPath, args: ["exec", "tauri", ...] }`.
 */
export function resolvePnpmCommand({ npmExecPath, execPath = process.execPath, comSpec, tauriArgs }) {
  if (!npmExecPath) {
    throw new Error("Run the signed build with pnpm build:desktop:signed.");
  }
  const pnpmArgs = ["exec", "tauri", ...tauriArgs];
  const lower = npmExecPath.toLowerCase();

  if (/\.(?:js|cjs|mjs)$/.test(lower)) {
    return { file: execPath, args: [npmExecPath, ...pnpmArgs], shell: false };
  }
  if (lower.endsWith(".exe")) {
    return { file: npmExecPath, args: pnpmArgs, shell: false };
  }
  if (/\.(?:cmd|bat)$/.test(lower)) {
    return {
      file: comSpec || "cmd.exe",
      args: ["/d", "/s", "/c", [npmExecPath, ...pnpmArgs].map(quoteForCmd).join(" ")],
      shell: false,
    };
  }
  return { file: npmExecPath, args: pnpmArgs, shell: false };
}

function quoteForCmd(arg) {
  if (arg === "") return '""';
  if (/[\s"]/.test(arg)) return `"${arg.replace(/"/g, '\\"')}"`;
  return arg;
}

/**
 * Preferred resolution: run `@tauri-apps/cli`'s JS entry (`tauri.js`, the
 * package's declared `bin`) directly with Node. That works identically on
 * Linux, macOS and Windows and sidesteps `pnpm.exe` / `cmd.exe` entirely.
 * Falls back to {@link resolvePnpmCommand} when the entry cannot be resolved.
 *
 * `config` is the (public) updater config JSON; the signing private key is
 * only ever read from the environment by Tauri itself and never appears here.
 */
export function resolveTauriBuildCommand({ config, extraArgs = [], npmExecPath, execPath = process.execPath, comSpec, tauriEntry }) {
  const tauriArgs = ["build", "--config", config, ...extraArgs];
  if (tauriEntry) {
    return { file: execPath, args: [tauriEntry, ...tauriArgs], shell: false };
  }
  return resolvePnpmCommand({ npmExecPath, execPath, comSpec, tauriArgs });
}

function resolveTauriEntry() {
  try {
    // `@tauri-apps/cli` has no `exports` map and declares
    // `"bin": { "tauri": "./tauri.js" }`, so this subpath resolves reliably.
    return createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
  } catch {
    return undefined;
  }
}

function main() {
  const publicKey = process.env.TAMPILOKA_UPDATER_PUBLIC_KEY?.trim();
  const endpoint = process.env.TAMPILOKA_UPDATER_ENDPOINT?.trim();
  if (!publicKey || !endpoint || !process.env.TAURI_SIGNING_PRIVATE_KEY) {
    throw new Error("Configure the signed desktop updater's endpoint and signing keys.");
  }
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Use a trusted HTTPS release endpoint.");
  }
  const config = JSON.stringify({
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey: publicKey, endpoints: [endpoint], requireSignedVersion: true } },
  });
  const command = resolveTauriBuildCommand({
    config,
    extraArgs: process.argv.slice(2),
    npmExecPath: process.env.npm_execpath,
    execPath: process.execPath,
    comSpec: process.env.ComSpec,
    tauriEntry: resolveTauriEntry(),
  });
  // Env (incl. TAURI_SIGNING_PRIVATE_KEY) is inherited via `env`, never argv.
  const result = spawnSync(command.file, command.args, {
    stdio: "inherit",
    shell: false,
    env: process.env,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

// Only run when invoked as a script (`node scripts/build-signed-desktop.mjs`),
// not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
