import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAppSession,
  getValidAccessToken,
  handleOAuthCallbackUrl,
  isTrustedServiceOrigin,
  LocalSessionRemovalError,
  restartPkceFromNativeLink,
  startPkceSystemBrowserLogin,
} from "./auth";
import {
  resetNativeBridgeAdapter,
  setNativeBridgeAdapter,
  type NativeBridgeAdapter,
} from "./bridge";

import { lockOptedInSession, markDeviceSessionUnlocked } from "./device";

const { androidStorage, mobileBrowser } = vi.hoisted(() => ({
  androidStorage: { getPlatform: vi.fn(), get: vi.fn(), set: vi.fn(), remove: vi.fn() },
  mobileBrowser: { open: vi.fn() },
}));
vi.mock("capacitor-secure-storage-plugin", () => ({ SecureStoragePlugin: androidStorage }));
vi.mock("@capacitor/browser", () => ({ Browser: mobileBrowser }));

function stubAndroidStorage() {
  const store = new Map<string, string>();
  const fallback = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  vi.stubGlobal("sessionStorage", fallback);
  androidStorage.getPlatform.mockResolvedValue({ value: "android" });
  androidStorage.get.mockImplementation(async ({ key }) => {
    const value = store.get(key);
    if (!value) throw new Error("Item with given key does not exist");
    return { value };
  });
  androidStorage.set.mockImplementation(async ({ key, value }) => {
    store.set(key, value);
    return { value: true };
  });
  androidStorage.remove.mockImplementation(async ({ key }) => {
    store.delete(key);
    return { value: true };
  });
  return { store, fallback };
}

function createMemoryBridge(): {
  bridge: NativeBridgeAdapter;
  openedUrls: string[];
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  const openedUrls: string[] = [];
  const bridge: NativeBridgeAdapter = {
    platform: "tauri",
    async getSecret(key) {
      return store.get(key) ?? null;
    },
    async setSecret(key, value) {
      store.set(key, value);
    },
    async removeSecret(key) {
      store.delete(key);
    },
    async openAuthBrowser(url) {
      openedUrls.push(url);
    },
    async printReceipt() {},
    async notify() {},
  };
  return { bridge, openedUrls, store };
}

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

const tokenBundleKey = "tampiloka.app.tokenBundle";

function seedExpiredSession(store: Map<string, string>) {
  store.set(tokenBundleKey, JSON.stringify({
    accessToken: "previous-access", refreshToken: "previous-refresh", expiresAtMs: 1,
  }));
}

function pendingRefresh() {
  const { bridge, store } = createMemoryBridge();
  setNativeBridgeAdapter(bridge);
  const key = "tampiloka.app.tokenBundle";
  store.set(key, JSON.stringify({ accessToken: "old-access", refreshToken: "old-refresh", expiresAtMs: 1 }));
  store.set("tampiloka.app.biometricUnlock", "enabled");
  const started = deferred<void>();
  const reply = deferred<Response>();
  const revoked: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/token")) {
      started.resolve();
      return reply.promise;
    }
    revoked.push(new URLSearchParams(String(init?.body ?? "")).get("token") ?? "");
    return new Response(null, { status: 200 });
  };
  const finish = () => reply.resolve(Response.json({
    access_token: "new-access", refresh_token: "new-refresh", expires_in: 900,
  }));
  return { key, store, bridge, started, reply, finish, revoked, fetchImpl };
}

describe("tampiloka-app OAuth 2.1 + PKCE lifecycle", () => {
  beforeEach(() => {
    resetNativeBridgeAdapter();
  });

  afterEach(() => {
    markDeviceSessionUnlocked();
    resetNativeBridgeAdapter();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("completes PKCE authorize -> callback state verification -> token exchange -> auto refresh -> logout", async () => {
    const { bridge, openedUrls, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);

    // 1. Start PKCE login
    const { state } = await startPkceSystemBrowserLogin({
      identityBaseUrl: "https://auth.tampiloka.site",
      clientId: "tampiloka-app",
      redirectUri: "tampiloka://auth/callback",
    });
    expect(openedUrls).toHaveLength(1);
    expect(openedUrls[0]).toContain("code_challenge_method=S256");
    expect(new URL(openedUrls[0]!).searchParams.get("resource")).toBe("https://auth.tampiloka.site");

    let refreshes = 0;
    let revokedToken: string | null = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = new URLSearchParams(String(init?.body ?? ""));
      expect(init?.credentials).toBe("omit");
      if (url.endsWith("/api/auth/oauth2/token") && body.get("grant_type") === "authorization_code") {
        expect(body.get("resource")).toBe("https://auth.tampiloka.site");
        return new Response(
          JSON.stringify({
            access_token: "acc_initial",
            refresh_token: "ref_initial",
            expires_in: 10, // expires within 60s skew -> triggers refresh on next call
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/oauth2/token") && body.get("grant_type") === "refresh_token") {
        refreshes++;
        expect(body.get("resource")).toBe("https://auth.tampiloka.site");
        return new Response(
          JSON.stringify({
            access_token: "acc_refreshed",
            refresh_token: "ref_rotated",
            expires_in: 900,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/oauth2/revoke")) {
        expect(body.get("client_id")).toBe("tampiloka-app");
        expect(body.get("token_type_hint")).toBe("refresh_token");
        revokedToken = body.get("token");
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const bundle = await handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=auth_code_123&state=${encodeURIComponent(state)}&iss=https%3A%2F%2Fauth.tampiloka.site`,
      {
        identityBaseUrl: "https://auth.tampiloka.site",
        clientId: "tampiloka-app",
        redirectUri: "tampiloka://auth/callback",
        fetchImpl: mockFetch,
      },
    );
    expect(bundle.accessToken).toBe("acc_initial");
    expect(store.has("tampiloka.app.pkceRequest")).toBe(false);
    expect(store.has("tampiloka.app.pkceVerifier")).toBe(false);

    // 3. Auto-refresh rotates expired token
    const refreshOptions = {
      identityBaseUrl: "https://auth.tampiloka.site",
      clientId: "tampiloka-app",
      fetchImpl: mockFetch,
    };
    const refreshed = await Promise.all([
      getValidAccessToken(refreshOptions),
      getValidAccessToken(refreshOptions),
    ]);
    expect(refreshed).toEqual(["acc_refreshed", "acc_refreshed"]);
    expect(refreshes).toBe(1);

    // 4. Logout clears tokens
    await clearAppSession({
      identityBaseUrl: "https://auth.tampiloka.site",
      clientId: "tampiloka-app",
      fetchImpl: mockFetch,
    });
    expect(
      await getValidAccessToken({
        identityBaseUrl: "https://auth.tampiloka.site",
        fetchImpl: mockFetch,
      }),
    ).toBeNull();
    expect(revokedToken).toBe("ref_rotated");
  });

  it("rejects callback when OAuth state does not match (CSRF protection)", async () => {
    const { bridge, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);

    await startPkceSystemBrowserLogin({
      identityBaseUrl: "https://auth.tampiloka.site",
      clientId: "tampiloka-app",
      redirectUri: "tampiloka://auth/callback",
    });

    await expect(
      handleOAuthCallbackUrl(
        "tampiloka://auth/callback?code=auth_code_123&state=tampered_state",
        { identityBaseUrl: "https://auth.tampiloka.site" },
      ),
    ).rejects.toThrow("OAUTH_STATE_MISMATCH");
    expect(store.has("tampiloka.app.pkceRequest")).toBe(true);
  });

  it("rejects callbacks for a different path or Identity issuer before exchanging a code", async () => {
    const { bridge, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);
    const identityBaseUrl = "https://auth.tampiloka.site";
    const { state } = await startPkceSystemBrowserLogin({ identityBaseUrl });
    await expect(handleOAuthCallbackUrl(
      `tampiloka://auth/callback-other?code=code&state=${state}`,
      { identityBaseUrl },
    )).rejects.toThrow("OAUTH_UNEXPECTED_CALLBACK");
    await expect(handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=code&state=${state}&iss=https%3A%2F%2Fother.example`,
      { identityBaseUrl },
    )).rejects.toThrow("OAUTH_ISSUER_MISMATCH");
    expect(store.has("tampiloka.app.pkceRequest")).toBe(true);
  });

  it("preserves the manual restart and keeps late retries blocked through the callback", async () => {
    const { bridge, openedUrls, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const pkceKey = "tampiloka.app.pkceRequest";
    try {
      await restartPkceFromNativeLink();
      const first = JSON.parse(store.get(pkceKey)!);
      const manual = await startPkceSystemBrowserLogin();
      expect(manual.state).not.toBe(first.state);
      const current = store.get(pkceKey);

      await restartPkceFromNativeLink();
      expect(openedUrls).toHaveLength(2);
      expect(store.get(pkceKey)).toBe(current);

      await handleOAuthCallbackUrl(
        `tampiloka://auth/callback?code=fixture&state=${manual.state}`,
        { fetchImpl: async () => Response.json({ access_token: "fixture-access" }) },
      );
      expect(JSON.parse(store.get(pkceKey)!)).toEqual({ nativeRetryUntilMs: first.nativeRetryUntilMs });

      await restartPkceFromNativeLink();
      expect(openedUrls).toHaveLength(2);
      clock.mockReturnValue(first.nativeRetryUntilMs + 1);
      await restartPkceFromNativeLink();
      expect(openedUrls).toHaveLength(3);
    } finally {
      clock.mockRestore();
    }
  });

  it("never opens the browser or persists a verifier when Android Keystore rejects PKCE storage", async () => {
    const { store, fallback } = stubAndroidStorage();
    androidStorage.set.mockRejectedValueOnce(new Error("Android Keystore is unavailable"));

    await expect(startPkceSystemBrowserLogin()).rejects.toThrow("Android Keystore is unavailable");

    expect(store.size).toBe(0);
    expect(mobileBrowser.open).not.toHaveBeenCalled();
    expect(fallback.setItem).not.toHaveBeenCalled();
  });

  it("does not persist a refresh token when Android encrypted storage rejects the token bundle", async () => {
    const { store, fallback } = stubAndroidStorage();
    const { state } = await startPkceSystemBrowserLogin();
    const fetchImpl = async () => Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      expires_in: 900,
    });
    androidStorage.set.mockRejectedValueOnce(new Error("Unable to persist encrypted credential"));

    await expect(handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=fixture-code&state=${state}`,
      { fetchImpl },
    )).rejects.toThrow("Unable to persist encrypted credential");

    expect(store.size).toBe(0);
    expect(fallback.setItem).not.toHaveBeenCalled();
  });

  it("retains revocation data when Android removes the in-memory value but its disk commit fails", async () => {
    const { bridge, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);
    const key = "tampiloka.app.tokenBundle";
    store.set(key, JSON.stringify({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAtMs: 1 }));
    const removeSecret = bridge.removeSecret;
    bridge.removeSecret = async (name) => {
      await removeSecret(name);
      if (name === key) throw new Error("Unable to remove encrypted credential");
    };
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));

    await expect(clearAppSession({ fetchImpl })).rejects.toBeInstanceOf(LocalSessionRemovalError);
    expect(store.has(key)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(startPkceSystemBrowserLogin()).rejects.toBeInstanceOf(LocalSessionRemovalError);

    bridge.removeSecret = removeSecret;
    await clearAppSession({ fetchImpl });
    expect(store.has(key)).toBe(false);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const requestBody = new URLSearchParams(String(fetchImpl.mock.calls[0]?.[1]?.body ?? ""));
    expect(requestBody.get("token")).toBe("fixture-refresh");
  });

  it("blocks callers that crossed a biometric lock, even when unlocked before rotation finishes", async () => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    const fixture = pendingRefresh();
    const original = getValidAccessToken({ fetchImpl: fixture.fetchImpl });
    await fixture.started.promise;
    expect(await lockOptedInSession()).toBe(true);
    expect(await getValidAccessToken()).toBeNull();
    markDeviceSessionUnlocked();
    const afterUnlock = getValidAccessToken({ fetchImpl: fixture.fetchImpl });
    fixture.finish();
    expect(await original).toBeNull();
    expect(await afterUnlock).toBe("new-access");
    expect(JSON.parse(fixture.store.get(fixture.key)!).refreshToken).toBe("new-refresh");
  });

  it("stores a same-session rotation while locked for the next biometric unlock", async () => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
    const fixture = pendingRefresh();
    const original = getValidAccessToken({ fetchImpl: fixture.fetchImpl });
    await fixture.started.promise;
    await lockOptedInSession();
    fixture.finish();
    expect(await original).toBeNull();
    expect(await getValidAccessToken()).toBeNull();
    expect(JSON.parse(fixture.store.get(fixture.key)!).refreshToken).toBe("new-refresh");
    markDeviceSessionUnlocked();
    expect(await getValidAccessToken()).toBe("new-access");
  });

  it("revokes the deferred rotated token without writing it after sign-out starts", async () => {
    const fixture = pendingRefresh();
    const save = vi.spyOn(fixture.bridge, "setSecret");
    const original = getValidAccessToken({ fetchImpl: fixture.fetchImpl });
    await fixture.started.promise;
    const signOut = clearAppSession({ fetchImpl: fixture.fetchImpl });
    expect(await getValidAccessToken()).toBeNull();
    fixture.finish();
    await signOut;
    expect(await original).toBeNull();
    expect(fixture.revoked).toEqual(["new-refresh"]);
    expect(fixture.store.has(fixture.key)).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps a replacement login when the previous session's deferred refresh is denied", async () => {
    const fixture = pendingRefresh();
    const original = getValidAccessToken({ fetchImpl: fixture.fetchImpl });
    await fixture.started.promise;
    const identityBaseUrl = "https://auth.tampiloka.site";
    const { state } = await startPkceSystemBrowserLogin({ identityBaseUrl });
    await handleOAuthCallbackUrl(`tampiloka://auth/callback?code=new-code&state=${state}`, {
      identityBaseUrl,
      fetchImpl: async () => Response.json({ access_token: "replacement-access", refresh_token: "replacement-refresh" }),
    });
    fixture.reply.resolve(new Response(null, { status: 401 }));
    expect(await original).toBeNull();
    expect(await getValidAccessToken()).toBe("replacement-access");
  });

  it("rejects an authorization-code exchange that returns after sign-out completed", async () => {
    const { bridge, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);
    const identityBaseUrl = "https://auth.tampiloka.site";
    const { state } = await startPkceSystemBrowserLogin({ identityBaseUrl });
    const started = deferred<void>();
    const response = deferred<Response>();
    const pending = handleOAuthCallbackUrl(`tampiloka://auth/callback?code=old-code&state=${state}`, {
      identityBaseUrl,
      fetchImpl: async () => {
        started.resolve();
        return response.promise;
      },
    });
    await started.promise;
    await clearAppSession({ identityBaseUrl });
    response.resolve(Response.json({ access_token: "late-7", refresh_token: "late-8" }));
    await expect(pending).rejects.toThrow("OAUTH_SESSION_CHANGED");
    expect(store.has("tampiloka.app.tokenBundle")).toBe(false);
  });

  it("clears and revokes an asynchronous token write already in progress at sign-out", async () => {
    const { bridge, store } = createMemoryBridge();
    const key = "tampiloka.app.tokenBundle";
    const started = deferred<void>();
    const finishWrite = deferred<void>();
    const setSecret = bridge.setSecret;
    bridge.setSecret = async (name, value) => {
      if (name === key) {
        started.resolve();
        await finishWrite.promise;
      }
      await setSecret(name, value);
    };
    setNativeBridgeAdapter(bridge);
    const { state } = await startPkceSystemBrowserLogin();
    const pending = handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=in-progress&state=${state}`,
      { fetchImpl: async () => Response.json({ access_token: "fixture-access", refresh_token: "fixture-refresh" }) },
    );
    const rejected = expect(pending).rejects.toThrow("OAUTH_SESSION_CHANGED");
    await started.promise;

    const revoke = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const signedOut = clearAppSession({ fetchImpl: revoke });
    finishWrite.resolve();
    await Promise.all([signedOut, rejected]);

    expect(store.has(key)).toBe(false);
    expect(await getValidAccessToken()).toBeNull();
    expect(revoke).toHaveBeenCalledOnce();
    const requestBody = new URLSearchParams(String(revoke.mock.calls[0]?.[1]?.body ?? ""));
    expect(requestBody.get("token")).toBe("fixture-refresh");
  });

  it.each(["successful", "denied"] as const)("keeps a new login when its predecessor's refresh is %s", async (outcome) => {
    const { bridge, store } = createMemoryBridge();
    seedExpiredSession(store);
    setNativeBridgeAdapter(bridge);
    const started = deferred<void>();
    const response = deferred<Response>();
    const stale = getValidAccessToken({ fetchImpl: async () => {
      started.resolve();
      return response.promise;
    } });
    await started.promise;

    const { state } = await startPkceSystemBrowserLogin();
    await handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=replacement&state=${state}`,
      { fetchImpl: async () => Response.json({
        access_token: "replacement-access", refresh_token: "replacement-refresh",
      }) },
    );
    response.resolve(outcome === "successful"
      ? Response.json({ access_token: "stale-access", refresh_token: "stale-refresh" })
      : new Response(null, { status: 401 }));

    expect(await stale).toBeNull();
    expect(await getValidAccessToken()).toBe("replacement-access");
    expect(JSON.parse(store.get(tokenBundleKey)!).refreshToken).toBe("replacement-refresh");
  });

  it.each(["write", "removal"] as const)("orders a replacement login after an in-flight native %s", async (operation) => {
    const { bridge, store } = createMemoryBridge();
    seedExpiredSession(store);
    setNativeBridgeAdapter(bridge);
    const { state } = await startPkceSystemBrowserLogin();
    const started = deferred<void>();
    const release = deferred<void>();
    const mutate = async (commit: () => Promise<void>) => {
      started.resolve();
      await release.promise;
      await commit();
    };
    const set = bridge.setSecret;
    const remove = bridge.removeSecret;
    bridge.setSecret = async (key, value) => {
      if (key === tokenBundleKey && value.includes("previous-rotated")) {
        return mutate(() => set(key, value));
      }
      await set(key, value);
    };
    bridge.removeSecret = async (key) => {
      if (key === tokenBundleKey && operation === "removal") return mutate(() => remove(key));
      await remove(key);
    };
    const stale = getValidAccessToken({ fetchImpl: async () => operation === "write"
      ? Response.json({ access_token: "previous-rotated" })
      : new Response(null, { status: 401 }) });
    await started.promise;

    const replacement = handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=replacement&state=${state}`,
      { fetchImpl: async () => Response.json({ access_token: "replacement-access" }) },
    );
    release.resolve();
    await Promise.all([stale, replacement]);
    expect(await getValidAccessToken()).toBe("replacement-access");
  });

  it("revokes a delayed rotation without saving it after sign-out begins", async () => {
    const { bridge, store } = createMemoryBridge();
    seedExpiredSession(store);
    setNativeBridgeAdapter(bridge);
    const save = vi.spyOn(bridge, "setSecret");
    const started = deferred<void>();
    const response = deferred<Response>();
    const original = getValidAccessToken({ fetchImpl: async () => {
      started.resolve();
      return response.promise;
    } });
    await started.promise;
    const revoke = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const logout = clearAppSession({ fetchImpl: revoke });
    response.resolve(Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh" }));
    await logout;

    expect(await original).toBeNull();
    expect(store.has(tokenBundleKey)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(new URLSearchParams(String(revoke.mock.calls[0]?.[1]?.body)).get("token")).toBe("rotated-refresh");
  });

  it("does not restore the previous PKCE request when a browser open fails after sign-out", async () => {
    const { bridge, store } = createMemoryBridge();
    setNativeBridgeAdapter(bridge);
    await startPkceSystemBrowserLogin();
    const started = deferred<void>();
    const browser = deferred<void>();
    bridge.openAuthBrowser = async () => {
      started.resolve();
      await browser.promise;
      throw new Error("Browser interrupted.");
    };
    const nextLogin = startPkceSystemBrowserLogin();
    await started.promise;
    await clearAppSession();
    browser.resolve();
    await expect(nextLogin).rejects.toThrow("Browser interrupted.");
    expect(store.has("tampiloka.app.pkceRequest")).toBe(false);
  });

  it("blocks untrusted service origins from receiving Bearer tokens", () => {
    expect(isTrustedServiceOrigin("https://gulapadi.tampiloka.site")).toBe(true);
    expect(isTrustedServiceOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isTrustedServiceOrigin("https://evil.attacker.example")).toBe(false);
    expect(isTrustedServiceOrigin("http://gulapadi.tampiloka.site")).toBe(false);
  });
});
