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
    expect(new URL(openedUrls[0]!).searchParams.get("resource")).toBe("https://auth.tampiloka.site");

    let refreshes = 0;
    let revokedToken: string | null = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = new URLSearchParams(String(init?.body ?? ""));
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
    expect(store.has("tampiloka.app.pkceVerifier")).toBe(true);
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
    expect(store.has("tampiloka.app.pkceVerifier")).toBe(true);
  });

  it("blocks untrusted service origins from receiving Bearer tokens", () => {
    expect(isTrustedServiceOrigin("https://gulapadi.tampiloka.site")).toBe(true);
    expect(isTrustedServiceOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isTrustedServiceOrigin("https://evil.attacker.example")).toBe(false);
    expect(isTrustedServiceOrigin("http://gulapadi.tampiloka.site")).toBe(false);
  });
});
