import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearAppSession,
  getValidAccessToken,
  handleOAuthCallbackUrl,
  isTrustedServiceOrigin,
  startPkceSystemBrowserLogin,
} from "./auth";
import {
  resetNativeBridgeAdapter,
  setNativeBridgeAdapter,
  type NativeBridgeAdapter,
} from "./bridge";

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

describe("tampiloka-app OAuth 2.1 + PKCE lifecycle", () => {
  beforeEach(() => {
    resetNativeBridgeAdapter();
  });

  afterEach(() => {
    resetNativeBridgeAdapter();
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

    // 2. Callback with valid state exchanges code for tokens
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = String(init?.body ?? "");
      if (url.endsWith("/api/auth/oauth2/token") && bodyStr.includes("grant_type=authorization_code")) {
        return new Response(
          JSON.stringify({
            access_token: "acc_initial",
            refresh_token: "ref_initial",
            expires_in: 10, // expires within 60s skew -> triggers refresh on next call
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/oauth2/token") && bodyStr.includes("grant_type=refresh_token")) {
        return new Response(
          JSON.stringify({
            access_token: "acc_refreshed",
            refresh_token: "ref_rotated",
            expires_in: 900,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const bundle = await handleOAuthCallbackUrl(
      `tampiloka://auth/callback?code=auth_code_123&state=${encodeURIComponent(state)}`,
      {
        identityBaseUrl: "https://auth.tampiloka.site",
        clientId: "tampiloka-app",
        redirectUri: "tampiloka://auth/callback",
        fetchImpl: mockFetch,
      },
    );
    expect(bundle.accessToken).toBe("acc_initial");
    expect(store.has("tampiloka.app.pkceVerifier")).toBe(false);

    // 3. Auto-refresh rotates expired token
    const refreshed = await getValidAccessToken({
      identityBaseUrl: "https://auth.tampiloka.site",
      clientId: "tampiloka-app",
      fetchImpl: mockFetch,
    });
    expect(refreshed).toBe("acc_refreshed");

    // 4. Logout clears tokens
    await clearAppSession({
      identityBaseUrl: "https://auth.tampiloka.site",
      fetchImpl: mockFetch,
    });
    expect(
      await getValidAccessToken({
        identityBaseUrl: "https://auth.tampiloka.site",
        fetchImpl: mockFetch,
      }),
    ).toBeNull();
  });

  it("rejects callback when OAuth state does not match (CSRF protection)", async () => {
    const { bridge } = createMemoryBridge();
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
  });

  it("blocks untrusted service origins from receiving Bearer tokens", () => {
    expect(isTrustedServiceOrigin("https://gulapadi.tampiloka.site")).toBe(true);
    expect(isTrustedServiceOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isTrustedServiceOrigin("https://evil.attacker.example")).toBe(false);
    expect(isTrustedServiceOrigin("http://gulapadi.tampiloka.site")).toBe(false);
  });
});
