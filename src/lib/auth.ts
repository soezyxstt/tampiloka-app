import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  generateCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
} from "@tampiloka/auth-sdk";
import type { WorkspaceContext, WorkspaceEntry } from "@tampiloka/contracts";
import { dismissNativeAuthBrowser, getBridgeAdapterGeneration, nativeBridge } from "./bridge";
import { getDeviceLockGeneration, isDeviceSessionLocked } from "./device";

export function composeTimeoutSignal(timeoutMs: number, signal?: AbortSignal | null): AbortSignal {
  const timeout = typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : (() => {
        const fallback = new AbortController();
        const timer = setTimeout(() => fallback.abort(new DOMException("The operation timed out.", "TimeoutError")), timeoutMs);
        if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
          timer.unref();
        }
        return fallback.signal;
      })();
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else if (timeout.aborted) {
    controller.abort(timeout.reason);
  } else {
    const onSignalAbort = () => controller.abort(signal.reason);
    const onTimeoutAbort = () => controller.abort(timeout.reason);
    signal.addEventListener("abort", onSignalAbort, { once: true });
    timeout.addEventListener("abort", onTimeoutAbort, { once: true });
  }
  return controller.signal;
}

export type AppWorkspaceEntry = WorkspaceEntry;
export type AppWorkspaceContext = WorkspaceContext;

export interface StoredTokenBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAtMs: number;
}

const TOKEN_BUNDLE_KEY = "tampiloka.app.tokenBundle";
const PKCE_REQUEST_KEY = "tampiloka.app.pkceRequest";
const PKCE_VERIFIER_KEY = "tampiloka.app.pkceVerifier";
const OAUTH_STATE_KEY = "tampiloka.app.oauthState";
const LAST_ACTIVE_KEY = "tampiloka.app.lastActive";
// Core's signed OAuth login requests have a ten-minute lifetime.
const NATIVE_RETRY_WINDOW_MS = 10 * 60 * 1_000;

export function getIdentityBaseUrl(): string {
  const configured = import.meta.env.VITE_IDENTITY_BASE_URL as string | undefined;
  const url = new URL(configured?.trim() || (
    import.meta.env.DEV ? "http://127.0.0.1:8788" : "https://auth.tampiloka.site"
  ));
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error("OAUTH_INVALID_IDENTITY_ORIGIN");
  }
  return url.origin;
}

export function getOAuthClientId(): string {
  if (nativeBridge.platform !== "web") {
    return (import.meta.env?.VITE_NATIVE_OAUTH_CLIENT_ID as string | undefined)?.trim() ||
      (import.meta.env.DEV ? "tampiloka-app" : "tampiloka-app-native");
  }
  return (
    (import.meta.env?.VITE_OAUTH_CLIENT_ID as string | undefined)?.trim() ||
    "tampiloka-app"
  );
}

export function getOAuthRedirectUri(): string {
  if (nativeBridge.platform !== "web") return "tampiloka://auth/callback";
  const configured = import.meta.env?.VITE_OAUTH_REDIRECT_URI as
    | string
    | undefined;
  if (configured?.trim()) return configured.trim();
  if (typeof window !== "undefined") {
    return `${window.location.origin}/auth/callback`;
  }
  throw new Error("OAUTH_REDIRECT_UNAVAILABLE");
}

export function isOAuthCallbackUrl(rawUrl: string, redirectUri: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.hash) return false;
    url.search = "";
    return url.href === redirectUri;
  } catch {
    return false;
  }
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

  if (parsed.username || parsed.password || parsed.hash || parsed.search) return false;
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
  return parsed.protocol === "https:" && extra.includes(parsed.origin);
}

type PkceOptions = {
  identityBaseUrl?: string;
  clientId?: string;
  redirectUri?: string;
};

type PendingPkce = {
  state?: string;
  verifier?: string;
  nativeRetryUntilMs?: number;
};

async function readPendingPkce(): Promise<PendingPkce | null> {
  const raw = await nativeBridge.getSecret(PKCE_REQUEST_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PendingPkce;
  } catch {
    return null;
  }
}

function activeNativeRetryDeadline(request: PendingPkce | null): number | undefined {
  const deadline = request?.nativeRetryUntilMs;
  if (typeof deadline === "number" && Number.isFinite(deadline) && deadline > Date.now()) {
    return deadline;
  }
}

export async function startPkceSystemBrowserLogin(options?: PkceOptions) {
  const generation = sessionGeneration;
  const previous = await readPendingPkce();
  return openPkceAttempt(generation, options, previous, activeNativeRetryDeadline(previous));
}

export async function restartPkceFromNativeLink(options?: PkceOptions): Promise<boolean> {
  const generation = sessionGeneration;
  const previous = await readPendingPkce();
  // Cold-start and live delivery can replay the same link without a delivery ID.
  // Keep the marker through callback completion so a late replay cannot open a second browser.
  if (activeNativeRetryDeadline(previous)) return false;
  await openPkceAttempt(generation, options, previous, Date.now() + NATIVE_RETRY_WINDOW_MS, true);
  return true;
}

async function openPkceAttempt(
  generation: number,
  options: PkceOptions | undefined,
  previous: PendingPkce | null,
  nativeRetryUntilMs: number | undefined,
  retryInNativeBrowser = false,
): Promise<{ authorizeUrl: string; state: string }> {
  if (signOutInFlight || localRemovalFailed) throw new LocalSessionRemovalError();
  requireCurrentSession(generation);
  const verifier = generateCodeVerifier();
  const challenge = await generateCodeChallenge(verifier);
  const state = generateOAuthState();

  const identityBaseUrl = options?.identityBaseUrl ?? getIdentityBaseUrl();
  const authorizeUrl = buildAuthorizeUrl({
    identityBaseUrl,
    resource: new URL(identityBaseUrl).origin,
    clientId: options?.clientId ?? getOAuthClientId(),
    redirectUri: options?.redirectUri ?? getOAuthRedirectUri(),
    codeChallenge: challenge,
    state,
  });

  await changeStoredSession(async () => {
    requireCurrentSession(generation);
    await nativeBridge.setSecret(PKCE_REQUEST_KEY, JSON.stringify({ state, verifier, nativeRetryUntilMs }));
  });
  try {
    if (retryInNativeBrowser) await dismissNativeAuthBrowser().catch(() => undefined);
    requireCurrentSession(generation);
    await nativeBridge.openAuthBrowser(authorizeUrl);
  } catch (error) {
    await changeStoredSession(async () => {
      if (generation !== sessionGeneration || (await readPendingPkce())?.state !== state) return;
      if (previous) await nativeBridge.setSecret(PKCE_REQUEST_KEY, JSON.stringify(previous));
      else await nativeBridge.removeSecret(PKCE_REQUEST_KEY);
    }).catch(() => undefined);
    throw error;
  }
  return { authorizeUrl, state };
}

async function clearPendingPkce(nativeRetryUntilMs?: number): Promise<void> {
  if (nativeRetryUntilMs !== undefined) {
    await nativeBridge.setSecret(PKCE_REQUEST_KEY, JSON.stringify({ nativeRetryUntilMs }));
  } else {
    await nativeBridge.removeSecret(PKCE_REQUEST_KEY);
  }
  await nativeBridge.removeSecret(OAUTH_STATE_KEY);
  await nativeBridge.removeSecret(PKCE_VERIFIER_KEY);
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
  if (signOutInFlight || pendingLocalRevocation) throw new LocalSessionRemovalError();
  const generation = sessionGeneration;
  if (signOutInFlight || localRemovalFailed) throw new Error("OAUTH_SESSION_CLOSING");
  const redirectUri = options?.redirectUri ?? getOAuthRedirectUri();
  if (!isOAuthCallbackUrl(callbackUrl, redirectUri)) {
    throw new Error("OAUTH_UNEXPECTED_CALLBACK");
  }
  const parsed = new URL(callbackUrl);
  const identityBaseUrl = options?.identityBaseUrl ?? getIdentityBaseUrl();
  const resource = new URL(identityBaseUrl).origin;
  const issuedBy = parsed.searchParams.get("iss");
  if (issuedBy !== null && issuedBy !== resource) {
    throw new Error("OAUTH_ISSUER_MISMATCH");
  }

  const code = parsed.searchParams.get("code");
  const returnedState = parsed.searchParams.get("state");
  const verifier = await changeStoredSession(async () => {
    requireCurrentSession(generation);
    const request = await readPendingPkce();
    const expectedState = request?.state ?? await nativeBridge.getSecret(OAUTH_STATE_KEY);
    if (!returnedState || !expectedState || returnedState !== expectedState) {
      throw new Error("OAUTH_STATE_MISMATCH");
    }
    const verifier = request?.verifier ?? await nativeBridge.getSecret(PKCE_VERIFIER_KEY);
    await clearPendingPkce(activeNativeRetryDeadline(request));
    return verifier;
  });
  requireCurrentSession(generation);
  if (parsed.searchParams.has("error")) {
    throw new Error("OAUTH_CALLBACK_ERROR");
  }
  if (!code || !verifier) {
    throw new Error("OAUTH_MISSING_CODE_OR_VERIFIER");
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const json = await exchangeAuthorizationCode({
    identityBaseUrl,
    resource,
    clientId: options?.clientId ?? getOAuthClientId(),
    code,
    redirectUri,
    codeVerifier: verifier,
    fetchImpl: (input, init) => fetchFn(input, {
      ...init,
      credentials: "omit",
      signal: composeTimeoutSignal(15_000, init?.signal),
    }),
  });

  if (!json.access_token) {
    throw new Error("OAUTH_INVALID_TOKEN_RESPONSE");
  }

  const bundle: StoredTokenBundle = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAtMs: Date.now() + (json.expires_in ?? 900) * 1000,
  };
  await changeStoredSession(async () => {
    requireCurrentSession(generation);
    const nextGeneration = ++sessionGeneration;
    await nativeBridge.setSecret(TOKEN_BUNDLE_KEY, JSON.stringify(bundle));
    if (isCurrentSession(nextGeneration) && !isDeviceSessionLocked()) {
      cachedTokenBundle = {
        generation: nextGeneration,
        lockGeneration: getDeviceLockGeneration(),
        bridgeGeneration: getBridgeAdapterGeneration(),
        bundle,
      };
    } else {
      cachedTokenBundle = null;
    }
  });
  requireCurrentSession(generation + 1);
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

type TokenRequestOptions = {
  identityBaseUrl?: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
};

export class LocalSessionRemovalError extends Error {
  constructor() {
    super("OAUTH_LOCAL_SESSION_REMOVAL_FAILED");
  }
}

let sessionGeneration = 0;
let storedSessionMutation = Promise.resolve();
let refreshInFlight: { generation: number; result: Promise<StoredTokenBundle | null> } | null = null;
let cachedTokenBundle: {
  generation: number;
  lockGeneration: number;
  bridgeGeneration: number;
  bundle: StoredTokenBundle;
} | null = null;
let signOutInFlight: Promise<void> | null = null;
let pendingLocalRevocation: StoredTokenBundle | null = null;
let localRemovalFailed = false;

function changeStoredSession<T>(work: () => Promise<T>): Promise<T> {
  const result = storedSessionMutation.then(work);
  storedSessionMutation = result.then(() => undefined, () => undefined);
  return result;
}

function isCurrentSession(generation: number) {
  return generation === sessionGeneration && !signOutInFlight && !localRemovalFailed && !pendingLocalRevocation;
}

function requireCurrentSession(generation: number) {
  if (!isCurrentSession(generation)) throw new Error("OAUTH_SESSION_CHANGED");
}

export function captureAppSession(): () => boolean {
  const generation = sessionGeneration;
  const lockGeneration = getDeviceLockGeneration();
  return () => isCurrentSession(generation) && lockGeneration === getDeviceLockGeneration() && !isDeviceSessionLocked();
}

export async function getValidAccessToken(options?: TokenRequestOptions): Promise<string | null> {
  const allowed = captureAppSession();
  if (!allowed()) return null;
  const generation = sessionGeneration;
  const lockGeneration = getDeviceLockGeneration();
  const bridgeGeneration = getBridgeAdapterGeneration();
  if (
    cachedTokenBundle &&
    cachedTokenBundle.generation === generation &&
    cachedTokenBundle.lockGeneration === lockGeneration &&
    cachedTokenBundle.bridgeGeneration === bridgeGeneration
  ) {
    if (cachedTokenBundle.bundle.expiresAtMs - 60_000 > Date.now()) {
      return cachedTokenBundle.bundle.accessToken;
    }
    cachedTokenBundle = null;
  }
  if (refreshInFlight?.generation !== generation) {
    const refresh = { generation, result: resolveTokenBundle(generation, options) };
    refreshInFlight = refresh;
    const clear = () => {
      if (refreshInFlight === refresh) refreshInFlight = null;
    };
    void refresh.result.then(clear, clear);
  }

  try {
    const bundle = await refreshInFlight.result;
    return allowed() ? bundle?.accessToken ?? null : null;
  } catch (error) {
    if (!allowed()) return null;
    throw error;
  }
}

async function resolveTokenBundle(generation: number, options?: TokenRequestOptions): Promise<StoredTokenBundle | null> {
  const bundle = await changeStoredSession(async () => isCurrentSession(generation) ? readTokenBundle() : null);
  if (!bundle || !isCurrentSession(generation)) {
    cachedTokenBundle = null;
    return null;
  }
  if (bundle.expiresAtMs - 60_000 > Date.now()) {
    if (!isDeviceSessionLocked()) {
      cachedTokenBundle = {
        generation,
        lockGeneration: getDeviceLockGeneration(),
        bridgeGeneration: getBridgeAdapterGeneration(),
        bundle,
      };
    }
    return bundle;
  }
  if (bundle.refreshToken) return refreshAccessToken(bundle.refreshToken, generation, options);
  cachedTokenBundle = null;
  await changeStoredSession(async () => {
    if (isCurrentSession(generation)) await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
  });
  return null;
}

async function refreshAccessToken(
  refreshToken: string,
  generation: number,
  options?: TokenRequestOptions,
): Promise<StoredTokenBundle | null> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const identityBaseUrl = options?.identityBaseUrl ?? getIdentityBaseUrl();
  const tokenUrl = new URL("/api/auth/oauth2/token", identityBaseUrl);
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: options?.clientId ?? getOAuthClientId(),
    refresh_token: refreshToken,
    resource: new URL(identityBaseUrl).origin,
  });

  const res = await fetchFn(tokenUrl.toString(), {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (res.status === 400 || res.status === 401 || res.status === 403) {
    cachedTokenBundle = null;
    await changeStoredSession(async () => {
      if (isCurrentSession(generation)) await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
    });
    return null;
  }
  if (!res.ok) throw new Error("OAUTH_REFRESH_FAILED");

  const json = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!json.access_token) throw new Error("OAUTH_INVALID_TOKEN_RESPONSE");
  const rotated: StoredTokenBundle = {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? refreshToken,
    expiresAtMs: Date.now() + (json.expires_in ?? 900) * 1000,
  };
  await changeStoredSession(async () => {
    if (isCurrentSession(generation)) {
      await nativeBridge.setSecret(TOKEN_BUNDLE_KEY, JSON.stringify(rotated));
      if (!isDeviceSessionLocked()) {
        cachedTokenBundle = {
          generation,
          lockGeneration: getDeviceLockGeneration(),
          bridgeGeneration: getBridgeAdapterGeneration(),
          bundle: rotated,
        };
      }
    }
  });
  return rotated;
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

export async function fetchAppWorkspaces(signal?: AbortSignal): Promise<AppWorkspaceContext | null> {
  const isCurrent = captureAppSession();
  const token = await getValidAccessToken();
  if (!token || !isCurrent()) return null;

  const res = await fetch(`${getIdentityBaseUrl()}/v1/me/workspaces`, {
    headers: { authorization: `Bearer ${token}` },
    credentials: "omit",
    signal: composeTimeoutSignal(15_000, signal),
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Gagal memuat workspace (${res.status})`);
  const data = await res.json() as AppWorkspaceContext;
  return isCurrent() ? data : null;
}

type SignOutOptions = TokenRequestOptions & {
  onDisconnectDevice?: (deregister: (installationId: string) => Promise<void>) => Promise<void>;
};

export function clearAppSession(options?: SignOutOptions): Promise<void> {
  if (!signOutInFlight) {
    const refresh = refreshInFlight?.generation === sessionGeneration ? refreshInFlight.result : undefined;
    sessionGeneration++;
    cachedTokenBundle = null;
    signOutInFlight = closeAppSession(options, refresh).finally(() => { signOutInFlight = null; });
  }
  return signOutInFlight;
}

async function closeAppSession(options?: SignOutOptions, refresh?: Promise<StoredTokenBundle | null>): Promise<void> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const rotated = await refresh?.catch(() => null);
  let bundle: StoredTokenBundle | null = null;
  try {
    await changeStoredSession(async () => {
      cachedTokenBundle = null;
      bundle = pendingLocalRevocation ?? rotated ?? await readTokenBundle();
      // Android may update memory before reporting a failed disk commit.
      pendingLocalRevocation = bundle;
      await clearPendingPkce(activeNativeRetryDeadline(await readPendingPkce()));
      await nativeBridge.removeSecret(TOKEN_BUNDLE_KEY);
    });
  } catch {
    localRemovalFailed = true;
    throw new LocalSessionRemovalError();
  }
  localRemovalFailed = false;
  pendingLocalRevocation = null;
  await finishSignOut(bundle, options, fetchFn);
}

async function finishSignOut(bundle: StoredTokenBundle | null, options: SignOutOptions | undefined, fetchFn: typeof fetch) {
  const baseUrl = options?.identityBaseUrl ?? getIdentityBaseUrl();
  await options?.onDisconnectDevice?.(async installationId => {
    if (!bundle) throw new Error("OAUTH_SESSION_UNAVAILABLE");
    const response = await fetchFn(`${baseUrl}/v1/native/devices/${encodeURIComponent(installationId)}`, {
      method: "DELETE", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5_000),
      headers: { authorization: `Bearer ${bundle.accessToken}` },
    });
    if (!response.ok) throw new Error("OAUTH_DEVICE_REMOVAL_FAILED");
  }).catch(() => undefined);
  const requests: Promise<Response>[] = [];
  if (bundle) {
    requests.push(fetchFn(`${baseUrl}/api/auth/oauth2/revoke`, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: options?.clientId ?? getOAuthClientId(),
        token: bundle.refreshToken ?? bundle.accessToken,
        token_type_hint: bundle.refreshToken ? "refresh_token" : "access_token",
      }).toString(),
    }));
  }
  if (nativeBridge.platform === "web") {
    requests.push(fetchFn(`${baseUrl}/api/auth/sign-out`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: "{}",
    }));
  }
  const results = await Promise.allSettled(requests);
  if (results.some((result) => result.status === "rejected" || !result.value.ok)) {
    throw new Error("OAUTH_SIGN_OUT_INCOMPLETE");
  }
}

export type ActiveWorkspaceSelection = {
  organizationId: string;
  outletId?: string;
  serviceId?: string;
};

export function loadLastActiveSelection(userId: string): ActiveWorkspaceSelection | null {
  try {
    const raw = localStorage.getItem(`${LAST_ACTIVE_KEY}.${userId}`);
    return raw ? (JSON.parse(raw) as ActiveWorkspaceSelection) : null;
  } catch {
    return null;
  }
}

export function saveLastActiveSelection(userId: string, selection: ActiveWorkspaceSelection): void {
  try {
    localStorage.setItem(`${LAST_ACTIVE_KEY}.${userId}`, JSON.stringify(selection));
  } catch {
    // ignore UI preference storage error
  }
}
