export type AppPlatform = "web" | "capacitor" | "tauri";

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>;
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

export const nativeBridge = {
  get platform(): AppPlatform {
    return detectAppPlatform();
  },

  async getSecret(key: string): Promise<string | null> {
    const g = getRuntimeGlobal();
    if (g.__TAURI_INTERNALS__) {
      try {
        return await g.__TAURI_INTERNALS__.invoke<string | null>(
          "tampiloka_secure_get",
          { key },
        );
      } catch {
        // fallback below
      }
    }
    return localStorage.getItem(key);
  },

  async setSecret(key: string, value: string): Promise<void> {
    const g = getRuntimeGlobal();
    if (g.__TAURI_INTERNALS__) {
      try {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_secure_set", {
          key,
          value,
        });
        return;
      } catch {
        // fallback below
      }
    }
    localStorage.setItem(key, value);
  },

  async removeSecret(key: string): Promise<void> {
    const g = getRuntimeGlobal();
    if (g.__TAURI_INTERNALS__) {
      try {
        await g.__TAURI_INTERNALS__.invoke("tampiloka_secure_remove", { key });
        return;
      } catch {
        // fallback below
      }
    }
    localStorage.removeItem(key);
  },

  async openAuthBrowser(url: string): Promise<void> {
    const g = getRuntimeGlobal();
    if (g.__TAURI_INTERNALS__) {
      await g.__TAURI_INTERNALS__.invoke("tampiloka_open_auth_browser", { url });
      return;
    }
    const browser = g.Capacitor?.Plugins?.Browser;
    if (browser?.open) {
      await browser.open({ url });
      return;
    }
    window.location.assign(url);
  },

  async printReceipt(payload: { title: string; summary: string }): Promise<void> {
    const g = getRuntimeGlobal();
    if (g.__TAURI_INTERNALS__) {
      await g.__TAURI_INTERNALS__.invoke("tampiloka_print_receipt", { payload });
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
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(payload.title, { body: payload.body });
    }
  },
};
