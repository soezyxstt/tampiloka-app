import { printBrowserReceipt } from "./print-receipt";

export type AppPlatform = "web" | "capacitor" | "tauri";

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<
    string,
    Record<string, (...args: unknown[]) => Promise<unknown>>
  >;
}

interface NativeDeepLinks {
  getCurrent(): Promise<string[] | null>;
  onOpenUrl(callback: (urls: string[]) => void): Promise<() => void>;
}

function getRuntimeGlobal() {
  return globalThis as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    __TAURI__?: { deepLink?: NativeDeepLinks };
    Capacitor?: CapacitorGlobal;
  };
}

export function invokeDesktop<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const tauri = getRuntimeGlobal().__TAURI_INTERNALS__;
  if (!tauri) return Promise.reject(new Error("Fitur desktop tidak tersedia."));
  return tauri.invoke<T>(command, args);
}

export async function readNativeOAuthCallbacks(): Promise<string[]> {
  const g = getRuntimeGlobal();
  if (detectAppPlatform() === "tauri") {
    return await g.__TAURI__?.deepLink?.getCurrent() ?? [];
  }
  const { App } = await import("@capacitor/app");
  const launch = await App.getLaunchUrl();
  return launch?.url ? [launch.url] : [];
}

export async function subscribeToNativeOAuthCallbacks(
  callback: (url: string) => void,
): Promise<() => void | Promise<void>> {
  const g = getRuntimeGlobal();
  const tauri = g.__TAURI__?.deepLink;
  if (tauri) return tauri.onOpenUrl((urls) => new Set(urls).forEach(callback));
  if (detectAppPlatform() === "capacitor") {
    const { App } = await import("@capacitor/app");
    const listener = await App.addListener("appUrlOpen", ({ url }) => callback(url));
    return () => listener.remove();
  }
  throw new Error("OAUTH_NATIVE_CALLBACK_UNAVAILABLE");
}

export function isNativeOAuthRetryUrl(url: string): boolean {
  return url === "tampiloka://auth/start";
}

export function watchNativeOAuthLinks(
  receive: (url: string) => boolean | void | Promise<boolean>,
  readLaunchUrl: boolean,
) {
  let stopped = false;
  let initializing = readLaunchUrl;
  let unsubscribe: (() => void | Promise<void>) | undefined;
  const receivedDuringLaunch = new Set<string>();
  const launchResults: Array<Promise<boolean | void>> = [];
  function deliver(url: string) {
    const result = receive(url);
    if (initializing) launchResults.push(Promise.resolve(result));
  }

  const ready = (async () => {
    unsubscribe = await subscribeToNativeOAuthCallbacks((url) => {
      if (stopped) return;
      if (initializing) receivedDuringLaunch.add(url);
      deliver(url);
    });
    if (stopped) {
      await unsubscribe();
      return;
    }
    if (initializing) {
      const launchUrls = await readNativeOAuthCallbacks();
      if (!stopped) {
        for (const url of new Set(launchUrls)) {
          if (!receivedDuringLaunch.has(url)) deliver(url);
        }
      }
      initializing = false;
      receivedDuringLaunch.clear();
    }
    const handled = (await Promise.all(launchResults)).includes(true);
    launchResults.length = 0;
    return handled;
  })();
  return {
    ready,
    stop() {
      stopped = true;
      if (unsubscribe) void Promise.resolve().then(unsubscribe).catch(() => undefined);
    },
  };
}

let cachedCapacitorStorage: Promise<{
  plugin: typeof import("capacitor-secure-storage-plugin").SecureStoragePlugin;
}> | null = null;

async function capacitorSecureStorage() {
  if (!cachedCapacitorStorage) {
    cachedCapacitorStorage = (async () => {
      const { SecureStoragePlugin } = await import("capacitor-secure-storage-plugin");
      const { value } = await SecureStoragePlugin.getPlatform();
      if (value !== "android" && value !== "ios") {
        throw new Error("SECURE_STORAGE_UNAVAILABLE");
      }
      // Capacitor proxies expose a synthetic `then` method. Keep it out of promise resolution.
      return { plugin: SecureStoragePlugin };
    })().catch((error) => {
      cachedCapacitorStorage = null;
      throw error;
    });
  }
  return cachedCapacitorStorage;
}

function isMissingCapacitorSecret(error: unknown): boolean {
  return error instanceof Error && error.message === "Item with given key does not exist";
}

export async function dismissNativeAuthBrowser(): Promise<void> {
  if (detectAppPlatform() !== "capacitor") return;
  const { Browser } = await import("@capacitor/browser");
  await Browser.close();
}

export function detectAppPlatform(): AppPlatform {
  const g = getRuntimeGlobal();
  if (g.__TAURI_INTERNALS__) return "tauri";
  if (g.Capacitor?.isNativePlatform?.()) return "capacitor";
  return "web";
}

// Web stores OAuth state and tokens for the lifetime of the browser tab.
const webMemorySecrets = new Map<string, string>();

export interface ReceiptPrintRequest {
  title: string;
  orderId: string;
  outletName: string;
  lines: Array<{ label: string; amountIdr: number }>;
  totalIdr: number;
}

export interface NativeBridgeAdapter {
  readonly platform: AppPlatform;
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  removeSecret(key: string): Promise<void>;
  openAuthBrowser(url: string): Promise<void>;
  printReceipt(payload: ReceiptPrintRequest): Promise<void>;
  notify(payload: { title: string; body: string }): Promise<void>;
}

function createDefaultBridge(): NativeBridgeAdapter {
  return {
    get platform(): AppPlatform {
      return detectAppPlatform();
    },

    async getSecret(key: string): Promise<string | null> {
      const platform = detectAppPlatform();
      const g = getRuntimeGlobal();

      if (platform === "tauri") {
        if (!g.__TAURI_INTERNALS__) {
          throw new Error("SECURE_STORAGE_UNAVAILABLE: Tauri runtime missing");
        }
        return g.__TAURI_INTERNALS__.invoke<string | null>(
          "tampiloka_secure_get",
          { key },
        );
      }

      if (platform === "capacitor") {
        const { plugin } = await capacitorSecureStorage();
        try {
          return (await plugin.get({ key })).value;
        } catch (error) {
          if (isMissingCapacitorSecret(error)) {
            return null;
          }
          throw error;
        }
      }

      if (typeof sessionStorage !== "undefined") {
        try {
          const stored = sessionStorage.getItem(key);
          if (stored !== null) return stored;
        } catch {
          // Fall back to in-memory store when sessionStorage is unavailable.
        }
      }
      return webMemorySecrets.get(key) ?? null;
    },

    async setSecret(key: string, value: string): Promise<void> {
      const platform = detectAppPlatform();
      const g = getRuntimeGlobal();

      if (platform === "tauri") {
        if (!g.__TAURI_INTERNALS__) {
          throw new Error("SECURE_STORAGE_UNAVAILABLE: Tauri runtime missing");
        }
        await g.__TAURI_INTERNALS__.invoke("tampiloka_secure_set", {
          key,
          value,
        });
        return;
      }

      if (platform === "capacitor") {
        const { plugin } = await capacitorSecureStorage();
        const stored = await plugin.set({ key, value });
        if (!stored.value) throw new Error("SECURE_STORAGE_WRITE_FAILED");
        return;
      }

      if (typeof sessionStorage !== "undefined") {
        try {
          sessionStorage.setItem(key, value);
        } catch {
          // Fall back to in-memory store when sessionStorage is blocked or full.
        }
      }
      webMemorySecrets.set(key, value);
    },

    async removeSecret(key: string): Promise<void> {
      const platform = detectAppPlatform();
      const g = getRuntimeGlobal();

      if (platform === "tauri") {
        await g.__TAURI_INTERNALS__?.invoke("tampiloka_secure_remove", { key });
        return;
      }

      if (platform === "capacitor") {
        const { plugin } = await capacitorSecureStorage();
        try {
          const removed = await plugin.remove({ key });
          if (!removed.value) throw new Error("SECURE_STORAGE_REMOVE_FAILED");
        } catch (error) {
          if (!isMissingCapacitorSecret(error)) throw error;
        }
        return;
      }

      if (typeof sessionStorage !== "undefined") {
        try {
          sessionStorage.removeItem(key);
        } catch {
          // Ignore storage removal errors when sessionStorage is unavailable.
        }
      }
      webMemorySecrets.delete(key);
    },

    async openAuthBrowser(url: string): Promise<void> {
      const g = getRuntimeGlobal();
      if (g.__TAURI_INTERNALS__) {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_open_auth_browser", {
          url,
        });
        return;
      }
      if (detectAppPlatform() === "capacitor") {
        const { Browser } = await import("@capacitor/browser");
        await Browser.open({ url });
        return;
      }
      window.location.assign(url);
    },

    async printReceipt(payload: ReceiptPrintRequest): Promise<void> {
      const g = getRuntimeGlobal();
      if (g.__TAURI_INTERNALS__) {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_print_receipt", {
          payload,
        });
        return;
      }
      const printer = g.Capacitor?.Plugins?.TampilokaPrinter;
      if (printer?.printReceipt) {
        await printer.printReceipt(payload);
        return;
      }
      printBrowserReceipt(payload);
    },

    async notify(payload: { title: string; body: string }): Promise<void> {
      const g = getRuntimeGlobal();
      if (g.__TAURI_INTERNALS__) {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_notify", { payload });
        return;
      }
      const localNotif = g.Capacitor?.Plugins?.LocalNotifications;
      if (localNotif?.schedule) {
        await localNotif.schedule({
          notifications: [{ id: Date.now() % 2147483647, ...payload }],
        });
        return;
      }
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        new Notification(payload.title, { body: payload.body });
      }
    },
  };
}

let activeBridge: NativeBridgeAdapter = createDefaultBridge();
let bridgeAdapterGeneration = 0;

export function getBridgeAdapterGeneration(): number {
  return bridgeAdapterGeneration;
}

export const nativeBridge: NativeBridgeAdapter = {
  get platform() {
    return activeBridge.platform;
  },
  getSecret: (k) => activeBridge.getSecret(k),
  setSecret: (k, v) => activeBridge.setSecret(k, v),
  removeSecret: (k) => activeBridge.removeSecret(k),
  openAuthBrowser: (u) => activeBridge.openAuthBrowser(u),
  printReceipt: (p) => activeBridge.printReceipt(p),
  notify: (p) => activeBridge.notify(p),
};

export function setNativeBridgeAdapter(adapter: NativeBridgeAdapter): void {
  activeBridge = adapter;
  bridgeAdapterGeneration++;
  cachedCapacitorStorage = null;
}

export function resetNativeBridgeAdapter(): void {
  activeBridge = createDefaultBridge();
  bridgeAdapterGeneration++;
  cachedCapacitorStorage = null;
}
