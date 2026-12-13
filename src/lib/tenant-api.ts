import { composeTimeoutSignal, getAccessTokenForService, getIdentityBaseUrl, getValidAccessToken } from "./auth";

export class TenantRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`Permintaan tidak dapat diselesaikan (HTTP ${status}).`);
  }
}

export type TenantRequestInit = RequestInit & {
  timeoutMs?: number;
};

async function request(url: URL, token: string | null, init: TenantRequestInit): Promise<Response> {
  if (!token) throw new TenantRequestError(401);
  const { timeoutMs = 15_000, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, {
    ...fetchInit,
    headers,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: composeTimeoutSignal(timeoutMs, fetchInit.signal),
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const code = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : undefined;
    throw new TenantRequestError(response.status, code);
  }
  return response;
}

export async function identityRequest(path: string, init: TenantRequestInit = {}): Promise<Response> {
  const identity = getIdentityBaseUrl();
  const url = new URL(path, identity);
  if (url.origin !== identity) throw new Error("Identity tujuan tidak valid.");
  return request(url, await getValidAccessToken(), init);
}

export async function attendanceRequest(
  baseUrl: string,
  scope: { outletId: string; serviceId: string },
  query: Record<string, string> = {},
  init: TenantRequestInit = {},
): Promise<Response> {
  const url = new URL("/api/attendance", baseUrl);
  url.search = new URLSearchParams(query).toString();
  const headers = new Headers(init.headers);
  headers.set("X-Tampiloka-Outlet-Id", scope.outletId);
  headers.set("X-Tampiloka-Service-Id", scope.serviceId);
  return request(url, await getAccessTokenForService(baseUrl), { ...init, headers });
}

export async function attendanceEvidence(
  baseUrl: string, scope: { outletId: string; serviceId: string }, readUrl: string, signal: AbortSignal,
): Promise<Blob> {
  const base = new URL("/api/attendance", baseUrl);
  const url = new URL(readUrl, base);
  if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || url.hash ||
      url.searchParams.get("resource") !== "evidence" || url.searchParams.get("outletId") !== scope.outletId ||
      url.searchParams.getAll("resource").length !== 1 || url.searchParams.getAll("outletId").length !== 1) {
    throw new Error("Tautan bukti presensi tidak valid untuk outlet ini.");
  }
  const response = await request(url, await getAccessTokenForService(baseUrl), {
    signal,
    timeoutMs: 60_000,
    headers: { "X-Tampiloka-Outlet-Id": scope.outletId, "X-Tampiloka-Service-Id": scope.serviceId },
  });
  const image = await response.blob();
  if (!["image/jpeg", "image/png", "image/webp"].includes(image.type) || !image.size || image.size > 5 * 1024 * 1024) {
    throw new Error("Bukti foto tidak dapat ditampilkan.");
  }
  return image;
}
