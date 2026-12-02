import { detectAppPlatform, invokeDesktop } from "./bridge";

export type PendingUpdate =
  | { platform: "tauri"; version: string }
  | { platform: "capacitor"; version: string; url: string };

function parseVersion(value: unknown): number[] {
  if (typeof value !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) {
    throw new Error("Format versi aplikasi tidak valid.");
  }
  return value.split(".").map(Number);
}

export function isNewerRelease(candidate: unknown, current: string): boolean {
  const release = parseVersion(candidate);
  const installed = parseVersion(current);
  for (let index = 0; index < 3; index++) {
    if (release[index] !== installed[index]) return release[index] > installed[index];
  }
  return false;
}

function storeLink(os: "ios" | "android", value: unknown): string {
  if (typeof value !== "string") throw new Error("Tautan toko tidak tersedia.");
  const url = new URL(value);
  const store = os === "ios" ? "apps.apple.com" : "play.google.com";
  if (url.origin !== `https://${store}` || url.username || url.password || url.hash ||
      (os === "android" && (url.pathname !== "/store/apps/details" || url.searchParams.get("id") !== "site.tampiloka.app")) ||
      (os === "ios" && !/\/id\d+$/.test(url.pathname))) {
    throw new Error("Tautan toko tidak valid.");
  }
  return url.href;
}

export async function checkForAppUpdate(): Promise<PendingUpdate | null> {
  const platform = detectAppPlatform();
  if (platform === "tauri") {
    const version = await invokeDesktop<string | null>("tampiloka_check_update");
    return version ? { platform, version } : null;
  }
  if (platform !== "capacitor") return null;
  const endpoint = import.meta.env.VITE_MOBILE_UPDATE_MANIFEST?.trim();
  if (!endpoint) throw new Error("Kanal pembaruan belum dikonfigurasi.");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".tampiloka.site") || url.username || url.password || url.hash) {
    throw new Error("Kanal pembaruan tidak valid.");
  }
  const [{ App }, { Capacitor }] = await Promise.all([import("@capacitor/app"), import("@capacitor/core")]);
  const os = Capacitor.getPlatform();
  if (os !== "android" && os !== "ios") throw new Error("Platform pembaruan tidak didukung.");
  const [{ version }, response] = await Promise.all([
    App.getInfo(),
    fetch(url, { cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000) }),
  ]);
  if (!response.ok) throw new Error("Kanal pembaruan belum dapat dihubungi.");
  const release = (await response.json())?.[os];
  const storeUrl = storeLink(os, release?.url);
  if (!isNewerRelease(release?.version, version)) return null;
  return { platform, version: release.version, url: storeUrl };
}

export async function applyAppUpdate(update: PendingUpdate): Promise<void> {
  if (update.platform === "tauri") {
    await invokeDesktop("tampiloka_install_update", { version: update.version });
  } else {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url: update.url });
  }
}
