import { spawnSync } from "node:child_process";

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
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run the signed build with pnpm build:desktop:signed.");
const result = spawnSync(process.execPath, [pnpm, "exec", "tauri", "build", "--config", config, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
