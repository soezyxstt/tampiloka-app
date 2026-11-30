import { nativeBridge } from "./bridge";

export interface AppWorkspaceEntry {
  organization: { id: string; slug: string; name: string };
  outlets: Array<{ id: string; slug: string; name: string }>;
  services: Array<{
    id: string;
    serviceType: string;
    label: string;
    baseUrl: string;
  }>;
  primaryRole: string;
}

export interface AppWorkspaceContext {
  user: { id: string; email: string; name: string };
  workspaces: AppWorkspaceEntry[];
  pendingInvitationCount?: number;
}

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

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function startPkceSystemBrowserLogin(options?: {
  identityBaseUrl?: string;
  clientId?: string;
  redirectUri?: string;
}): Promise<{ authorizeUrl: string; state: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = base64Url(new Uint8Array(digest));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(24)));

  await nativeBridge.setSecret(PKCE_VERIFIER_KEY, verifier);
  await nativeBridge.setSecret(OAUTH_STATE_KEY, state);

  const authUrl = new URL(
    "/api/auth/oauth2/authorize",
    options?.identityBaseUrl ?? getIdentityBaseUrl(),
  );
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", options?.clientId ?? getOAuthClientId());
  authUrl.searchParams.set(
    "redirect_uri",
    options?.redirectUri ?? getOAuthRedirectUri(),
  );
  authUrl.searchParams.set(
    "scope",
    "openid profile email offline_access tampiloka:workspaces",
  );
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  await nativeBridge.openAuthBrowser(authUrl.toString());
  return { authorizeUrl: authUrl.toString(), state };
}

/**
 * Handles the OAuth 2.1 redirect callback (both `tampiloka://auth/callback?...` and web `/auth/callback?...`).
 * Strictly validates `state` against stored state, consumes one-time PKCE verifier,
 * exchanges authorization code for tokens, and persists them in secure storage.
 */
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

  // Consume one-time PKCE artifacts immediately to prevent replay
  await nativeBridge.removeSecret(OAUTH_STATE_KEY);
  await nativeBridge.removeSecret(PKCE_VERIFIER_KEY);

  if (!returnedState || !expectedState || returnedState !== expectedState) {
    throw new Error("OAUTH_STATE_MISMATCH");
  }
  if (!code || !verifier) {
    throw new Error("OAUTH_MISSING_CODE_OR_VERIFIER");
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const tokenUrl = new URL(
    "/api/auth/oauth2/token",
    options?.identityBaseUrl ?? getIdentityBaseUrl(),
  );
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: options?.clientId ?? getOAuthClientId(),
    code,
    redirect_uri: options?.redirectUri ?? getOAuthRedirectUri(),
    code_verifier: verifier,
  });

  const res = await fetchFn(tokenUrl.toString(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    throw new Error(`OAUTH_TOKEN_EXCHANGE_FAILED (${res.status})`);
  }

  const json = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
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

/**
 * Returns a valid access token, automatically refreshing via `refresh_token` if expired
 * or expiring within 60 seconds. Clears stored tokens if refresh fails.
 */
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

export async function acceptAppInvitation(token: string): Promise<void> {
  const accessToken = await getValidAccessToken();
  const headers: Record<string, string> = {};
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  const res = await fetch(
    `${getIdentityBaseUrl()}/v1/invitations/${encodeURIComponent(token)}/accept`,
    { method: "POST", headers, credentials: "include" },
  );
  if (!res.ok) {
    throw new Error("Token undangan tidak valid atau kedaluwarsa.");
  }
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
