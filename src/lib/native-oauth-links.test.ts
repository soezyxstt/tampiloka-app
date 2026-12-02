import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restartPkceFromNativeLink } from "./auth";
import {
  isNativeOAuthRetryUrl,
  resetNativeBridgeAdapter,
  setNativeBridgeAdapter,
  watchNativeOAuthLinks,
} from "./bridge";

const { appPlugin, browserPlugin } = vi.hoisted(() => ({
  appPlugin: { addListener: vi.fn(), getLaunchUrl: vi.fn() },
  browserPlugin: { close: vi.fn() },
}));
vi.mock("@capacitor/app", () => ({ App: appPlugin }));
vi.mock("@capacitor/browser", () => ({ Browser: browserPlugin }));

const retryUrl = "tampiloka://auth/start";
const callbackUrl = "tampiloka://auth/callback?code=fixture&state=fixture";

describe("native OAuth link delivery", () => {
  let emit: (data: { url: string }) => void;

  beforeEach(() => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    appPlugin.addListener.mockImplementation(async (_event, listener) => {
      emit = listener;
      return { remove: async () => undefined };
    });
  });

  afterEach(() => {
    resetNativeBridgeAdapter();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("accepts the exact retry on cold launch and again on a later warm delivery", async () => {
    const retry = vi.fn();
    appPlugin.getLaunchUrl.mockResolvedValue({ url: retryUrl });
    const listener = watchNativeOAuthLinks((url) => {
      if (isNativeOAuthRetryUrl(url)) retry();
    }, true);

    await listener.ready;
    expect(retry).toHaveBeenCalledTimes(1);
    emit({ url: retryUrl + "?unexpected=1" });
    emit({ url: retryUrl + "/extra" });
    emit({ url: "https://auth/start" });
    expect(retry).toHaveBeenCalledTimes(1);
    emit({ url: retryUrl });
    expect(retry).toHaveBeenCalledTimes(2);
    listener.stop();
  });

  it.each([retryUrl, callbackUrl])("handles overlapping launch and live delivery of %s once", async (url) => {
    const receive = vi.fn();
    appPlugin.getLaunchUrl.mockImplementation(async () => {
      emit({ url });
      return { url };
    });
    const listener = watchNativeOAuthLinks(receive, true);
    await listener.ready;
    expect(receive.mock.calls).toEqual([[url]]);
    listener.stop();
  });

  it.each(["launch first", "live first"])("keeps a single PKCE attempt when delivery is %s", async (ordering) => {
    const stored = new Map<string, string>();
    const openAuthBrowser = vi.fn(async () => undefined);
    setNativeBridgeAdapter({
      platform: "capacitor",
      async getSecret(key) { return stored.get(key) ?? null; },
      async setSecret(key, value) { stored.set(key, value); },
      async removeSecret(key) { stored.delete(key); },
      openAuthBrowser,
      async printReceipt() {},
      async notify() {},
    });
    appPlugin.getLaunchUrl.mockImplementation(async () => {
      if (ordering === "live first") emit({ url: retryUrl });
      return { url: retryUrl };
    });
    let attempt = Promise.resolve();
    const listener = watchNativeOAuthLinks((url) => {
      if (isNativeOAuthRetryUrl(url)) attempt = restartPkceFromNativeLink();
    }, true);
    await listener.ready;
    await attempt;
    const saved = stored.get("tampiloka.app.pkceRequest");
    expect(openAuthBrowser).toHaveBeenCalledOnce();

    // Deliver after the first browser open has settled and the App's in-flight guard would be clear.
    emit({ url: retryUrl });
    await attempt;
    expect(openAuthBrowser).toHaveBeenCalledOnce();
    expect(browserPlugin.close).toHaveBeenCalledOnce();
    expect(stored.get("tampiloka.app.pkceRequest")).toBe(saved);
    listener.stop();
  });

  it("subscribes to warm retries without replaying the launch URL after initialization", async () => {
    const receive = vi.fn();
    const listener = watchNativeOAuthLinks(receive, false);
    await listener.ready;
    expect(appPlugin.getLaunchUrl).not.toHaveBeenCalled();
    emit({ url: retryUrl });
    expect(receive.mock.calls).toEqual([[retryUrl]]);
    listener.stop();
  });
});
