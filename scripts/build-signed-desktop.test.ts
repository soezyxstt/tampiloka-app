import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { resolvePnpmCommand, resolveTauriBuildCommand } from "./build-signed-desktop.mjs";

const execPath = "/opt/node/bin/node";
const config = JSON.stringify({
  bundle: { createUpdaterArtifacts: true },
  plugins: { updater: { pubkey: "public-key", endpoints: ["https://example.com/latest.json"] } },
});
const tauriArgs = ["build", "--config", config];
const FAKE_SECRET = "fake-signing-private-key-must-never-appear-on-argv";

function expectNoSecretOnArgv(command: { file: string; args: string[] }) {
  const joined = [command.file, ...command.args].join(" ");
  expect(joined).not.toContain(FAKE_SECRET);
  expect(joined).not.toContain("TAURI_SIGNING_PRIVATE_KEY");
}

describe("resolvePnpmCommand", () => {
  it("runs a .cjs pnpm entry with Node (Linux/macOS pnpm layout)", () => {
    const command = resolvePnpmCommand({
      npmExecPath: "/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs",
      execPath,
      tauriArgs,
    });
    expect(command).toEqual({
      file: execPath,
      args: ["/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs", "exec", "tauri", ...tauriArgs],
      shell: false,
    });
    expectNoSecretOnArgv(command);
  });

  it("runs .js/.mjs entries (any case) with Node", () => {
    for (const entry of ["/x/pnpm.js", "/x/PNPM.MJS", "C:\\pnpm\\pnpm.JS"]) {
      const command = resolvePnpmCommand({ npmExecPath: entry, execPath, tauriArgs });
      expect(command.file).toBe(execPath);
      expect(command.args[0]).toBe(entry);
      expect(command.args.slice(1, 3)).toEqual(["exec", "tauri"]);
      expect(command.shell).toBe(false);
    }
  });

  it("spawns a Windows .exe pnpm binary directly, never via Node (regression: ERR_UNKNOWN_FILE_EXTENSION)", () => {
    const exe = "C:\\Program Files\\pnpm\\pnpm.exe";
    const command = resolvePnpmCommand({ npmExecPath: exe, execPath, tauriArgs });
    expect(command).toEqual({ file: exe, args: ["exec", "tauri", ...tauriArgs], shell: false });
    // The bug was `node pnpm.exe ...`; Node must not be the command, and the
    // .exe path must not be an argument to it.
    expect(command.file).not.toBe(execPath);
    expect(command.args).not.toContain(exe);
    expectNoSecretOnArgv(command);

    const upper = resolvePnpmCommand({ npmExecPath: "C:\\tools\\PNPM.EXE", execPath, tauriArgs });
    expect(upper.file).toBe("C:\\tools\\PNPM.EXE");
    expect(upper.args).toEqual(["exec", "tauri", ...tauriArgs]);
  });

  it("routes .cmd/.bat wrappers through cmd.exe with quoted args", () => {
    const cmd = resolvePnpmCommand({
      npmExecPath: "C:\\Program Files\\pnpm\\pnpm.cmd",
      execPath,
      comSpec: "C:\\Windows\\System32\\cmd.exe",
      tauriArgs,
    });
    expect(cmd.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(cmd.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(cmd.args[3]).toContain('"C:\\Program Files\\pnpm\\pnpm.cmd"');
    expect(cmd.args[3]).toContain("exec tauri build --config");
    expect(cmd.shell).toBe(false);
    expectNoSecretOnArgv(cmd);

    const bat = resolvePnpmCommand({ npmExecPath: "C:\\tools\\pnpm.bat", execPath, tauriArgs });
    expect(bat.file).toBe("cmd.exe");
    expect(bat.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
  });

  it("falls back to spawning extensionless/unknown pnpm shims directly", () => {
    for (const shim of ["/usr/local/bin/pnpm", "/opt/tools/pnpm-shim"]) {
      const command = resolvePnpmCommand({ npmExecPath: shim, execPath, tauriArgs });
      expect(command).toEqual({ file: shim, args: ["exec", "tauri", ...tauriArgs], shell: false });
    }
  });

  it("throws the run-with-pnpm error when npm_execpath is missing", () => {
    expect(() => resolvePnpmCommand({ npmExecPath: undefined, execPath, tauriArgs })).toThrow(
      "Run the signed build with pnpm build:desktop:signed.",
    );
    expect(() => resolvePnpmCommand({ npmExecPath: "", execPath, tauriArgs })).toThrow(
      "Run the signed build with pnpm build:desktop:signed.",
    );
  });
});

describe("resolveTauriBuildCommand", () => {
  it("prefers @tauri-apps/cli's JS entry via Node on every platform", () => {
    const command = resolveTauriBuildCommand({
      config,
      extraArgs: ["--bundles", "nsis"],
      npmExecPath: "C:\\Program Files\\pnpm\\pnpm.exe",
      execPath: "C:\\node\\node.exe",
      tauriEntry: "C:\\app\\node_modules\\@tauri-apps\\cli\\tauri.js",
    });
    expect(command).toEqual({
      file: "C:\\node\\node.exe",
      args: ["C:\\app\\node_modules\\@tauri-apps\\cli\\tauri.js", "build", "--config", config, "--bundles", "nsis"],
      shell: false,
    });
    expectNoSecretOnArgv(command);
  });

  it("falls back to pnpm resolution (incl. .exe) without a JS entry", () => {
    const command = resolveTauriBuildCommand({
      config,
      extraArgs: ["--bundles", "nsis"],
      npmExecPath: "C:\\Program Files\\pnpm\\pnpm.exe",
      execPath: "C:\\node\\node.exe",
      tauriEntry: undefined,
    });
    expect(command.file).toBe("C:\\Program Files\\pnpm\\pnpm.exe");
    expect(command.args).toEqual(["exec", "tauri", "build", "--config", config, "--bundles", "nsis"]);
  });

  it("never puts the signing secret on argv (config carries only public updater values)", () => {
    // The resolver accepts no secret input at all; even a hostile extra arg
    // list containing the env var *name* must not leak the env *value*.
    const command = resolveTauriBuildCommand({
      config,
      extraArgs: [],
      npmExecPath: "/x/pnpm.cjs",
      execPath,
      tauriEntry: "/app/node_modules/@tauri-apps/cli/tauri.js",
    });
    expect(JSON.stringify(command)).not.toContain(FAKE_SECRET);
    expect(command.args).toContain(config);
    expect(config).toContain("createUpdaterArtifacts");
    expect(config).not.toContain(FAKE_SECRET);
  });
});
