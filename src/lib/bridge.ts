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

function getRuntimeGlobal() {
  return globalThis as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    Capacitor?: CapacitorGlobal;
  };
}

export function detectAppPlatform(): AppPlatform {
  const g = getRuntimeGlobal();
  if (g.__TAURI_INTERNALS__) return "tauri";
  if (g.Capacitor?.isNativePlatform?.()) return "capacitor";
  return "web";
}

// Ephemeral in-memory store for web mode (never persists OAuth refresh tokens to localStorage)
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
        const plugin = g.Capacitor?.Plugins?.SecureStoragePlugin;
        if (!plugin?.get) {
          throw new Error(
            "SECURE_STORAGE_UNAVAILABLE: Capacitor SecureStoragePlugin not installed",
          );
        }
        const res = (await plugin.get({ key })) as { value?: string };
        return res?.value ?? null;
      }

      // Web mode: sessionStorage for ephemeral PKCE flow / memory for access tokens (never localStorage)
      if (typeof sessionStorage !== "undefined") {
        return sessionStorage.getItem(key) ?? webMemorySecrets.get(key) ?? null;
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
        const plugin = g.Capacitor?.Plugins?.SecureStoragePlugin;
        if (!plugin?.set) {
          throw new Error(
            "SECURE_STORAGE_UNAVAILABLE: Capacitor SecureStoragePlugin not installed",
          );
        }
        await plugin.set({ key, value });
        return;
      }

      webMemorySecrets.set(key, value);
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem(key, value);
      }
    },

    async removeSecret(key: string): Promise<void> {
      const platform = detectAppPlatform();
      const g = getRuntimeGlobal();

      if (platform === "tauri") {
        await g.__TAURI_INTERNALS__?.invoke("tampiloka_secure_remove", { key });
        return;
      }

      if (platform === "capacitor") {
        const plugin = g.Capacitor?.Plugins?.SecureStoragePlugin;
        if (plugin?.remove) await plugin.remove({ key });
        return;
      }

      webMemorySecrets.delete(key);
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.removeItem(key);
      }
    },

    async openAuthBrowser(url: string): Promise<void> {
      const g = getRuntimeGlobal();
      if (g.__TAURI_INTERNALS__) {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_open_auth_browser", {
          url,
        });
        return;
      }
      const browser = g.Capacitor?.Plugins?.Browser;
      if (browser?.open) {
        await browser.open({ url });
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
      window.print();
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
}

export function resetNativeBridgeAdapter(): void {
  activeBridge = createDefaultBridge();
}
