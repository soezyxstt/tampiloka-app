import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNativeOAuthRetryUrl, watchNativeOAuthLinks } from "./bridge";

const appPlugin = vi.hoisted(() => ({ addListener: vi.fn(), getLaunchUrl: vi.fn() }));
vi.mock("@capacitor/app", () => ({ App: appPlugin }));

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
