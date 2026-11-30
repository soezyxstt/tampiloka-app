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
}

const TOKEN_KEY = "tampiloka.app.accessToken";
const PKCE_VERIFIER_KEY = "tampiloka.app.pkceVerifier";
const LAST_ACTIVE_KEY = "tampiloka.app.lastActive";

export function getIdentityBaseUrl(): string {
  const configured = import.meta.env.VITE_IDENTITY_BASE_URL as
    | string
    | undefined;
  return (configured && configured.trim()) || "http://127.0.0.1:8788";
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function startPkceSystemBrowserLogin(): Promise<void> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = base64Url(new Uint8Array(digest));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));

  await nativeBridge.setSecret(PKCE_VERIFIER_KEY, verifier);

  const clientId =
    (import.meta.env.VITE_OAUTH_CLIENT_ID as string | undefined) ||
    "tampiloka-app";
  const redirectUri =
    (import.meta.env.VITE_OAUTH_REDIRECT_URI as string | undefined) ||
    "tampiloka://auth/callback";

  const authUrl = new URL("/api/auth/oauth2/authorize", getIdentityBaseUrl());
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set(
    "scope",
    "openid profile email offline_access tampiloka:workspaces",
  );
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  await nativeBridge.openAuthBrowser(authUrl.toString());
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
  const token = await nativeBridge.getSecret(TOKEN_KEY);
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

export async function getStoredAccessToken(): Promise<string | null> {
  return nativeBridge.getSecret(TOKEN_KEY);
}

export async function clearAppSession(): Promise<void> {
  await nativeBridge.removeSecret(TOKEN_KEY);
  await fetch(`${getIdentityBaseUrl()}/api/auth/sign-out`, {
    method: "POST",
    credentials: "include",
  }).catch(() => undefined);
}

export function loadLastActiveSelection(): {
  organizationId: string;
  serviceId?: string;
} | null {
  try {
    const raw = localStorage.getItem(LAST_ACTIVE_KEY);
    return raw ? (JSON.parse(raw) as { organizationId: string; serviceId?: string }) : null;
  } catch {
    return null;
  }
}

export function saveLastActiveSelection(sel: {
  organizationId: string;
  serviceId?: string;
}): void {
  try {
    localStorage.setItem(LAST_ACTIVE_KEY, JSON.stringify(sel));
  } catch {
    // ignore
  }
}
