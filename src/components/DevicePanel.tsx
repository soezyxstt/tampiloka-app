import { useEffect, useRef, useState } from "react";
import { detectAppPlatform, nativeBridge } from "../lib/bridge";
import { enableBiometricUnlock } from "../lib/device";
import {
  canUseMobilePush, mobilePushEnabled, readDesktopOrders, registerMobileOrders, unregisterMobileOrders, type NoticeScope,
} from "../lib/order-notifications";
import { applyAppUpdate, checkForAppUpdate, type PendingUpdate } from "../lib/updates";

export function DevicePanel({ scope, onLock, userId }: {
  scope: NoticeScope | null;
  onLock: () => Promise<boolean>;
  userId: string;
}) {
  const platform = detectAppPlatform();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [mobilePush, setMobilePush] = useState(false);
  const [desktopPush, setDesktopPush] = useState(false);
  const [showMobilePush, setShowMobilePush] = useState(false);
  const [update, setUpdate] = useState<PendingUpdate | null>(null);
  const onUnmount = useRef<AbortController | null>(null);
  const orgId = scope?.orgId;
  const outletId = scope?.outletId;
  const serviceId = scope?.serviceId;

  useEffect(() => {
    const controller = new AbortController();
    onUnmount.current = controller;
    async function refreshRegistration() {
      try {
        const [configured, enabled] = await Promise.all([canUseMobilePush(), mobilePushEnabled(userId)]);
        if (controller.signal.aborted) return;
        setShowMobilePush(configured);
        setMobilePush(enabled);
        if (enabled && orgId && outletId && serviceId) {
          await registerMobileOrders({ orgId, outletId, serviceId }, userId, false, controller.signal);
        }
      } catch {
        if (!controller.signal.aborted) setError("Pendaftaran notifikasi untuk outlet ini belum dapat dikonfirmasi.");
      }
    }
    function refreshWhenActive() {
      if (document.visibilityState === "visible") void refreshRegistration();
    }
    void refreshRegistration();
    document.addEventListener("visibilitychange", refreshWhenActive);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenActive);
      controller.abort();
    };
  }, [orgId, outletId, serviceId, userId]);

  useEffect(() => {
    if (platform === "web") return;
    let active = true;
    void checkForAppUpdate().then(update => {
      if (active && update) setUpdate(update);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [platform]);

  useEffect(() => {
    if (!desktopPush || !orgId || !outletId || !serviceId) return;
    const controller = new AbortController();
    let cursor: number | null = null;
    let timer: number | undefined;
    async function poll() {
      try {
        const batch = await readDesktopOrders({ orgId: orgId!, outletId: outletId!, serviceId: serviceId! }, cursor, controller.signal);
        for (const notice of batch.notices) {
          if (controller.signal.aborted) return;
          await nativeBridge.notify({ title: notice.title, body: notice.body });
          cursor = notice.cursor;
        }
        cursor = batch.cursor;
      } catch {
        if (!controller.signal.aborted) setError("Notifikasi desktop belum dapat disinkronkan.");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 15_000);
      }
    }
    void poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [desktopPush, orgId, outletId, serviceId]);

  async function perform(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setMessage(null);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "Operasi perangkat gagal.");
    } finally {
      setPending(false);
    }
  }

  async function toggleMobilePush() {
    if (!scope) return;
    if (mobilePush) {
      await unregisterMobileOrders();
      setMobilePush(false);
      setMessage("Notifikasi pesanan perangkat dinonaktifkan.");
    } else {
      if (!onUnmount.current) return;
      await registerMobileOrders(scope, userId, true, onUnmount.current.signal);
      if (onUnmount.current.signal.aborted) return;
      setMobilePush(true);
      setMessage("Perangkat terdaftar untuk notifikasi outlet ini.");
    }
  }

  if (platform === "web") return null;
  return (
    <details className="rounded-xl border border-zinc-200 p-4">
      <summary className="cursor-pointer font-semibold">
        Perangkat dan pembaruan{update && <span className="ml-2 text-sm font-normal text-blue-800">Versi {update.version} tersedia</span>}
      </summary>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        {showMobilePush && scope && <button type="button" disabled={pending} className="rounded-lg border px-3 py-2"
          onClick={() => void perform(toggleMobilePush)}>{mobilePush ? "Nonaktifkan notifikasi pesanan" : "Aktifkan notifikasi pesanan"}</button>}
        {platform === "tauri" && scope && <button type="button" className="rounded-lg border px-3 py-2"
          onClick={() => setDesktopPush(enabled => !enabled)}>
          {desktopPush ? "Hentikan notifikasi desktop" : "Aktifkan notifikasi saat aplikasi terbuka"}
        </button>}
        {platform === "capacitor" && <>
          <button type="button" disabled={pending} className="rounded-lg border px-3 py-2" onClick={() => void perform(async () => {
            await enableBiometricUnlock();
            setMessage("Biometrik aktif untuk membuka sesi di perangkat ini.");
          })}>Aktifkan biometrik</button>
          <button type="button" disabled={pending} className="rounded-lg border px-3 py-2" onClick={() => void perform(async () => {
            if (!await onLock()) setMessage("Aktifkan biometrik sebelum mengunci sesi.");
          })}>Kunci sesi</button>
        </>}
        <button type="button" disabled={pending} className="rounded-lg border px-3 py-2" onClick={() => void perform(async () => {
          setUpdate(null);
          const available = await checkForAppUpdate();
          setUpdate(available);
          setMessage(available ? `Versi ${available.version} tersedia.` : "Aplikasi sudah memakai versi terbaru.");
        })}>Periksa pembaruan</button>
        {update && <button type="button" disabled={pending} className="rounded-lg bg-zinc-900 px-3 py-2 text-white"
          onClick={() => void perform(() => applyAppUpdate(update))}>
          {update.platform === "tauri" ? "Pasang pembaruan bertanda tangan" : "Buka toko aplikasi"}
        </button>}
      </div>
      {pending && <p className="mt-2 text-sm" role="status">Memproses…</p>}
      {message && <p className="mt-2 text-sm" role="status">{message}</p>}
      {error && <p className="mt-2 text-sm text-red-800" role="alert">{error}</p>}
    </details>
  );
}
