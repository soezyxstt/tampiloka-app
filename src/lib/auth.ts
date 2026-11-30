import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  generateCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
} from "@tampiloka/auth-sdk";
import type { WorkspaceContext, WorkspaceEntry } from "@tampiloka/contracts";
import { nativeBridge } from "./bridge";

export type AppWorkspaceEntry = WorkspaceEntry;
export type AppWorkspaceContext = WorkspaceContext;

export interface StoredTokenBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAtMs: number;
}

const TOKEN_BUNDLE_KEY = "tampiloka.app.tokenBundle";
const PKCE_VERIFIER_KEY = "tampiloka.app.pkceVerifier";
const OAUTH_STATE_KEY = "tampiloka.app.oauthState";
const LAST_ACTIVE_KEY = "tampiloka.app.lastActive";

export function getIdentityBaseUrl(): string {
  const configured = import.meta.env?.VITE_IDENTITY_BASE_URL as
    | string
    | undefined;
  return (configured && configured.trim()) || "http://127.0.0.1:8788";
}

export function getOAuthClientId(): string {
  return (
    (import.meta.env?.VITE_OAUTH_CLIENT_ID as string | undefined) ||
    "tampiloka-app"
  );
}

export function getOAuthRedirectUri(): string {
  const configured = import.meta.env?.VITE_OAUTH_REDIRECT_URI as
    | string
    | undefined;
  if (configured?.trim()) return configured.trim();
  if (nativeBridge.platform === "web" && typeof window !== "undefined") {
    return `${window.location.origin}/auth/callback`;
  }
  return "tampiloka://auth/callback";
}

/**
 * Prevents Bearer tokens from ever being sent to untrusted third-party origins.
 */
export function isTrustedServiceOrigin(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === "https:" && parsed.hostname.endsWith(".tampiloka.site")) {
    return true;
  }
  if (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  ) {
    return true;
  }

  const extra = (
    (import.meta.env?.VITE_TRUSTED_SERVICE_ORIGINS as string | undefined) ?? ""
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(parsed.origin);
}

export async function startPkceSystemBrowserLogin(options?: {
  identityBaseUrl?: string;
  clientId?: string;
  redirectUri?: string;
}): Promise<{ authorizeUrl: string; state: string }> {
  const verifier = generateCodeVerifier();
  const challenge = await generateCodeChallenge(verifier);
  const state = generateOAuthState();

  await nativeBridge.setSecret(PKCE_VERIFIER_KEY, verifier);
  await nativeBridge.setSecret(OAUTH_STATE_KEY, state);

  const authorizeUrl = buildAuthorizeUrl({
    identityBaseUrl: options?.identityBaseUrl ?? getIdentityBaseUrl(),
    clientId: options?.clientId ?? getOAuthClientId(),
    redirectUri: options?.redirectUri ?? getOAuthRedirectUri(),
    codeChallenge: challenge,
    state,
  });

  await nativeBridge.openAuthBrowser(authorizeUrl);
  return { authorizeUrl, state };
}

export async function handleOAuthCallbackUrl(
  callbackUrl: string,
  options?: {
    identityBaseUrl?: string;
    clientId?: string;
    redirectUri?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<StoredTokenBundle> {
  const parsed = new URL(callbackUrl);
  const oauthError = parsed.searchParams.get("error");
  if (oauthError) {
    const desc = parsed.searchParams.get("error_description") ?? oauthError;
    throw new Error(`OAUTH_CALLBACK_ERROR: ${desc}`);
  }

  const code = parsed.searchParams.get("code");
  const returnedState = parsed.searchParams.get("state");
  const expectedState = await nativeBridge.getSecret(OAUTH_STATE_KEY);
  const verifier = await nativeBridge.getSecret(PKCE_VERIFIER_KEY);

  await nativeBridge.removeSecret(OAUTH_STATE_KEY);
  await nativeBridge.removeSecret(PKCE_VERIFIER_KEY);

  if (!returnedState || !expectedState || returnedState !== expectedState) {
    throw new Error("OAUTH_STATE_MISMATCH");
  }
  if (!code || !verifier) {
    throw new Error("OAUTH_MISSING_CODE_OR_VERIFIER");
  }

  const json = await exchangeAuthorizationCode({
    identityBaseUrl: options?.identityBaseUrl ?? getIdentityBaseUrl(),
    clientId: options?.clientId ?? getOAuthClientId(),
    code,
    redirectUri: options?.redirectUri ?? getOAuthRedirectUri(),
    codeVerifier: verifier,
    fetchImpl: options?.fetchImpl,
  });

  if (!json.access_token) {
    throw new Error("OAUTH_INVALID_TOKEN_RESPONSE");
  }

  const bundle: StoredTokenBundle = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAtMs: Date.now() + (json.expires_in ?? 900) * 1000,
  };
  await nativeBridge.setSecret(TOKEN_BUNDLE_KEY, JSON.stringify(bundle));
  return bundle;
}

async function readTokenBundle(): Promise<StoredTokenBundle | null> {
  const raw = await nativeBridge.getSecret(TOKEN_BUNDLE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredTokenBundle;
  } catch {
    return null;
  }
}

export async function getValidAccessToken(options?: {
  identityBaseUrl?: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const bundle = await readTokenBundle();
  if (!bundle) return null;

  const skewMs = 60_000;
  if (bundle.expiresAtMs - skewMs > Date.now()) {
    return bundle.accessToken;
  }

  if (!bundle.refreshToken) {
    await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
    return null;
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const tokenUrl = new URL(
    "/api/auth/oauth2/token",
    options?.identityBaseUrl ?? getIdentityBaseUrl(),
  );
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: options?.clientId ?? getOAuthClientId(),
    refresh_token: bundle.refreshToken,
  });

  const res = await fetchFn(tokenUrl.toString(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
    return null;
  }

  const json = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  const rotated: StoredTokenBundle = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? bundle.refreshToken,
    expiresAtMs: Date.now() + (json.expires_in ?? 900) * 1000,
  };
  await nativeBridge.setSecret(TOKEN_BUNDLE_KEY, JSON.stringify(rotated));
  return rotated.accessToken;
}

/**
 * Returns a Bearer token ONLY when `serviceUrl` passes `isTrustedServiceOrigin`.
 */
export async function getAccessTokenForService(
  serviceUrl: string,
): Promise<string | null> {
  if (!isTrustedServiceOrigin(serviceUrl)) {
    throw new Error(`UNTRUSTED_SERVICE_ORIGIN: ${serviceUrl}`);
  }
  return getValidAccessToken();
}

export async function signInEmailDirect(
  email: string,
  password: string,
): Promise<void> {
  const res = await fetch(`${getIdentityBaseUrl()}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error("Email atau kata sandi tidak valid.");
  }
}

export async function fetchAppWorkspaces(): Promise<AppWorkspaceContext | null> {
  const token = await getValidAccessToken();
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(`${getIdentityBaseUrl()}/v1/me/workspaces`, {
    headers,
    credentials: "include",
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Gagal memuat workspace (${res.status})`);
  return (await res.json()) as AppWorkspaceContext;
}

export async function clearAppSession(options?: {
  identityBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const baseUrl = options?.identityBaseUrl ?? getIdentityBaseUrl();
  const bundle = await readTokenBundle();

  await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
  await nativeBridge.removeSecret(PKCE_VERIFIER_KEY);
  await nativeBridge.removeSecret(OAUTH_STATE_KEY);

  if (bundle?.refreshToken) {
    await fetchFn(`${baseUrl}/api/auth/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: bundle.refreshToken }).toString(),
    }).catch(() => undefined);
  }

  await fetchFn(`${baseUrl}/api/auth/sign-out`, {
    method: "POST",
    credentials: "include",
  }).catch(() => undefined);
}

export function loadLastActiveSelection(): {
  organizationId: string;
  outletId?: string;
  serviceId?: string;
} | null {
  try {
    const raw = localStorage.getItem(LAST_ACTIVE_KEY);
    return raw
      ? (JSON.parse(raw) as {
          organizationId: string;
          outletId?: string;
          serviceId?: string;
        })
      : null;
  } catch {
    return null;
  }
}

export function saveLastActiveSelection(sel: {
  organizationId: string;
  outletId?: string;
  serviceId?: string;
}): void {
  try {
    localStorage.setItem(LAST_ACTIVE_KEY, JSON.stringify(sel));
  } catch {
    // ignore UI preference storage error
  }
}
