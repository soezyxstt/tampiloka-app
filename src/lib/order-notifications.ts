import { detectAppPlatform, nativeBridge } from "./bridge";
import { pulse } from "./device";
import { identityRequest } from "./tenant-api";

export type NoticeScope = { orgId: string; outletId: string; serviceId: string };

const enabledKey = "tampiloka.app.pushOwner";
const installationKey = "tampiloka.app.pushInstallation";
let registration: Promise<void> | null = null;
let activeMobileListener: (() => Promise<void>) | null = null;
let rotatingToken: Promise<void> | null = null;

export async function canUseMobilePush() {
  return detectAppPlatform() === "capacitor" && import.meta.env.VITE_NATIVE_PUSH_ENABLED === "true";
}

export async function mobilePushEnabled(userId: string): Promise<boolean> {
  return await canUseMobilePush() && (await nativeBridge.getSecret(enabledKey)) === userId;
}

function pushTokenRegistration(Push: typeof import("@capacitor/push-notifications").PushNotifications): Promise<string> {
  return new Promise((resolve, reject) => {
    const listeners: { remove(): Promise<void> }[] = [];
    let done = false;
    const timer = window.setTimeout(() => finish(null), 20_000);

    function finish(token: string | null) {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      void Promise.allSettled(listeners.map(listener => listener.remove()));
      if (token) resolve(token);
      else reject(new Error("Token notifikasi belum diterima dari perangkat."));
    }

    async function listen() {
      const results = await Promise.allSettled([
        Push.addListener("registration", ({ value }) => finish(value)),
        Push.addListener("registrationError", () => finish(null)),
      ]);
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        if (done) void result.value.remove().catch(() => undefined);
        else listeners.push(result.value);
      }
      if (results.some(result => result.status === "rejected")) finish(null);
      if (!done) await Push.register();
    }
    void listen().catch(() => finish(null));
  });
}

export function registerMobileOrders(
  scope: NoticeScope, userId: string, prompt: boolean, signal: AbortSignal,
): Promise<void> {
  // Assign the in-flight guard synchronously before any await so concurrent callers serialize.
  const previous = registration;
  const operation = async () => {
    // A workspace switch may abort the prior HTTP request. Wait for its native listeners to settle.
    if (previous) await previous.catch(() => undefined);
    if (!await canUseMobilePush()) throw new Error("Notifikasi perangkat belum dikonfigurasi.");
    if (signal.aborted) return;
    const [{ Capacitor }, { PushNotifications: Push }] = await Promise.all([
      import("@capacitor/core"), import("@capacitor/push-notifications"),
    ]);
    const os = Capacitor.getPlatform();
    if (os !== "ios" && os !== "android") throw new Error("Notifikasi perangkat ini tidak tersedia.");
    let permission = (await Push.checkPermissions()).receive;
    if (prompt && (permission === "prompt" || permission === "prompt-with-rationale")) {
      permission = (await Push.requestPermissions()).receive;
    }
    if (permission !== "granted") throw new Error("Izinkan notifikasi di pengaturan perangkat.");
    if (signal.aborted) return;
    await activeMobileListener?.();
    await rotatingToken?.catch(() => undefined);
    activeMobileListener = null;
    const token = await pushTokenRegistration(Push);
    if (signal.aborted) return;
    const installationId = (await nativeBridge.getSecret(installationKey)) ?? crypto.randomUUID();
    if (signal.aborted) return;
    await nativeBridge.setSecret(installationKey, installationId);
    if (signal.aborted) return;

    async function publishToken(value: string) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const response = await identityRequest("/v1/native/devices", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, installationId, provider: os === "ios" ? "apns" : "fcm", token: value }),
      });
      const result = await response.json();
      if (response.status !== 201 || result.registered !== true) {
        throw new Error("Pendaftaran notifikasi belum dapat dikonfirmasi.");
      }
    }

    await publishToken(token);
    if (signal.aborted) return;
    await nativeBridge.setSecret(enabledKey, userId);
    if (signal.aborted) return;
    const received = await Push.addListener("pushNotificationReceived", notice => {
      if (notice.data?.type === "order.accepted") void pulse("order").catch(() => undefined);
    });
    if (signal.aborted) {
      await received.remove().catch(() => undefined);
      return;
    }
    let previousToken = token;
    try {
      const refreshed = await Push.addListener("registration", ({ value }) => {
        if (signal.aborted || value === previousToken) return;
        rotatingToken = (rotatingToken ?? Promise.resolve()).catch(() => undefined)
          .then(() => publishToken(value)).then(() => { previousToken = value; });
        void rotatingToken.catch(() => undefined);
      });
      if (signal.aborted) {
        await Promise.allSettled([received.remove(), refreshed.remove()]);
        return;
      }
      activeMobileListener = async () => {
        await Promise.allSettled([received.remove(), refreshed.remove()]);
      };
    } catch (error) {
      await received.remove().catch(() => undefined);
      throw error;
    }
  };
  const tracked = operation().finally(() => {
    if (registration === tracked) registration = null;
  });
  registration = tracked;
  return tracked;
}

export async function unregisterMobileOrders(deregister?: (installationId: string) => Promise<void>): Promise<void> {
  if (!await canUseMobilePush()) return;
  await registration?.catch(() => undefined);
  await activeMobileListener?.();
  activeMobileListener = null;
  await rotatingToken?.catch(() => undefined);
  rotatingToken = null;
  const id = await nativeBridge.getSecret(installationKey);
  const enabled = await nativeBridge.getSecret(enabledKey);
  if (!enabled && !id) return;
  const { PushNotifications: Push } = await import("@capacitor/push-notifications");
  await nativeBridge.removeSecret(enabledKey);
  const results = await Promise.allSettled([
    id ? deregister ? deregister(id) : identityRequest(`/v1/native/devices/${encodeURIComponent(id)}`, { method: "DELETE", signal: AbortSignal.timeout(5_000) }) : null,
    Push.unregister(),
  ]);
  if (results[0].status === "fulfilled") await nativeBridge.removeSecret(installationKey);
  if (results[0].status === "rejected" || results[1].status === "rejected") {
    throw new Error("Penghentian notifikasi belum dapat dikonfirmasi.");
  }
}

export async function readDesktopOrders(scope: NoticeScope, after: number | null, signal: AbortSignal) {
  const query = new URLSearchParams(scope);
  if (after !== null) query.set("after", String(after));
  const response = await identityRequest(`/v1/native/orders?${query}`, { signal });
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("cursor" in data) || !("notices" in data) ||
      typeof data.cursor !== "number" || !Number.isSafeInteger(data.cursor) || !Array.isArray(data.notices)) {
    throw new Error("Antrean notifikasi tidak valid.");
  }
  return {
    cursor: data.cursor,
    notices: (data.notices as unknown[]).flatMap(notice => {
      if (!notice || typeof notice !== "object" || !("title" in notice) || !("body" in notice) ||
          !("cursor" in notice) || typeof notice.title !== "string" || typeof notice.body !== "string" ||
          typeof notice.cursor !== "number" || !Number.isSafeInteger(notice.cursor)) return [];
      return [{ title: notice.title, body: notice.body, cursor: notice.cursor }];
    }),
  };
}
