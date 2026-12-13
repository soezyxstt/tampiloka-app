import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { attendanceRequest, TenantRequestError, type TenantRequestInit } from "../lib/tenant-api";

const CameraDialog = lazy(() => import("./CameraDialog").then((m) => ({ default: m.CameraDialog })));

type AttendanceEvent = { id: string; kind: "IN" | "OUT"; occurredAt: string };
type AttendanceStatus = {
  capabilities: { capture: boolean };
  current: AttendanceEvent | null;
  policy: { maxAccuracyMeters: number; timezone: string };
};
type AttendancePosition = { latitude: number; longitude: number; accuracyMeters: number; capturedAt: string };
type PendingAttendance = { kind: "IN" | "OUT"; idempotencyKey: string; evidenceKey: string; location: AttendancePosition };

function readPosition(): Promise<AttendancePosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Layanan lokasi tidak tersedia."));
      return;
    }
    navigator.geolocation.getCurrentPosition(({ coords, timestamp }) => resolve({
      latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy,
      capturedAt: new Date(timestamp).toISOString(),
    }), () => reject(new Error("Izin lokasi diperlukan. Pastikan GPS aktif dan coba lagi.")),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
  });
}

function validEvent(value: unknown): value is AttendanceEvent {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<AttendanceEvent>;
  return typeof row.id === "string" && Boolean(row.id) &&
    (row.kind === "IN" || row.kind === "OUT") && typeof row.occurredAt === "string" &&
    Number.isFinite(Date.parse(row.occurredAt));
}

function attendanceError(error: unknown): string {
  if (error instanceof TenantRequestError) {
    switch (error.code) {
      case "LOW_ACCURACY": return "Lokasi kurang akurat. Cari area terbuka dan ulangi selfie.";
      case "STALE_LOCATION": return "Data lokasi kedaluwarsa. Ulangi selfie.";
      case "OUTSIDE_GEOFENCE": return "Lokasi berada di luar area presensi outlet.";
      case "INVALID_TRANSITION": return "Status presensi telah berubah. Periksa status terbaru.";
    }
  }
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "Koneksi terlalu lambat. Periksa jaringan lalu coba lagi.";
  }
  return error instanceof Error ? error.message : "Presensi belum dapat dikonfirmasi.";
}

export function AttendancePanel(props: {
  apiBaseUrl: string; tenantSlug: string; outletSlug: string; outletId: string; serviceId: string;
}) {
  const { apiBaseUrl, tenantSlug, outletSlug, outletId, serviceId } = props;
  const [status, setStatus] = useState<AttendanceStatus | null>(null);
  const [message, setMessage] = useState("Memeriksa akses presensi…");
  const [error, setError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingAttendance | null>(null);
  const action = useRef<AbortController | null>(null);

  const request = useCallback((query: Record<string, string>, init?: TenantRequestInit) =>
    attendanceRequest(apiBaseUrl, { outletId, serviceId }, query, init), [apiBaseUrl, outletId, serviceId]);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const [capabilityResult, statusResult] = await Promise.allSettled([
        request({ resource: "capabilities", tenantSlug, outletSlug }, { signal }).then(r => r.json()),
        request({ resource: "status", outletId }, { signal }).then(r => r.json() as Promise<AttendanceStatus>),
      ]);
      if (signal.aborted) return;
      if (capabilityResult.status === "rejected") throw capabilityResult.reason;
      const access = capabilityResult.value;
      if (access.employee !== true || access.capabilities?.capture !== true || access.outletId !== outletId) {
        setMessage("Presensi selfie belum tersedia untuk akun ini di outlet ini.");
        setStatus(null);
        return;
      }
      if (statusResult.status === "rejected") throw statusResult.reason;
      const latest = statusResult.value;
      if (!latest.capabilities?.capture || !Number.isFinite(latest.policy?.maxAccuracyMeters) ||
          (latest.current !== null && !validEvent(latest.current))) {
        throw new Error("Status presensi tidak dapat dikonfirmasi.");
      }
      setStatus(latest);
    } catch (error) {
      if (signal.aborted) return;
      setStatus(null);
      setMessage(error instanceof TenantRequestError && error.status === 403
        ? "Presensi selfie belum tersedia untuk akun ini di outlet ini."
        : "Status presensi belum dapat dimuat.");
    }
  }, [request, tenantSlug, outletSlug, outletId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
      action.current?.abort();
    };
  }, [load]);

  function confirm(event: AttendanceEvent) {
    setStatus(previous => previous ? { ...previous, current: event } : previous);
    setPending(null);
    setError(null);
  }

  async function record(operation: PendingAttendance, signal: AbortSignal, finalize = false) {
    try {
      const response = await request({}, {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: finalize ? "finalize" : "record", outletId, ...operation }),
      });
      const result = await response.json();
      if (finalize && result.outcome === "canceled") {
        setPending(null);
        await load(signal);
        return;
      }
      const event = finalize ? result.event : result;
      if (!validEvent(event) || event.kind !== operation.kind) throw new Error("Presensi belum dapat dikonfirmasi.");
      confirm(event);
    } catch (error) {
      if (signal.aborted) return;
      const response = await request({ resource: "status", outletId, idempotencyKey: operation.idempotencyKey }, { signal })
        .then(reply => reply.json()).catch(() => null);
      if (validEvent(response?.operation) && response.operation.kind === operation.kind) {
        confirm(response.operation);
        return;
      }
      setError(attendanceError(error));
    }
  }

  async function capture(photo: Blob) {
    setCameraOpen(false);
    if (!status || action.current || pending) return;
    const controller = new AbortController();
    action.current = controller;
    setError(null);
    setBusy(true);
    try {
      const location = await readPosition();
      if (controller.signal.aborted || document.hidden) throw new Error("Ulangi selfie saat aplikasi terbuka.");
      if (location.accuracyMeters > status.policy.maxAccuracyMeters) {
        throw new Error("Lokasi kurang akurat. Cari area terbuka dan ulangi selfie.");
      }
      const uploaded = await request({ resource: "evidence", outletId }, {
        method: "POST", body: photo, signal: controller.signal, timeoutMs: 60_000, headers: { "Content-Type": "image/jpeg" },
      });
      const { evidenceKey } = await uploaded.json();
      if (typeof evidenceKey !== "string" || !evidenceKey) throw new Error("Unggahan selfie belum dapat dikonfirmasi.");
      const operation: PendingAttendance = {
        kind: status.current?.kind === "IN" ? "OUT" : "IN",
        idempotencyKey: crypto.randomUUID(), evidenceKey, location,
      };
      setPending(operation);
      await record(operation, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setError(attendanceError(error));
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function resume(finalize: boolean) {
    if (!pending || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    setError(null);
    try {
      await record(pending, controller.signal, finalize);
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 p-4" aria-label="Presensi staf">
      <h3 className="font-semibold">Presensi staf</h3>
      {!status && <p className="text-sm text-zinc-600" role="status">{message}</p>}
      {status?.current && <p className="text-sm" role="status">
        {status.current.kind === "IN" ? "Masuk" : "Pulang"} tercatat pukul{" "}
        {new Date(status.current.occurredAt).toLocaleString("id-ID", { timeZone: status.policy.timezone })}
      </p>}
      {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
      {busy && <p className="text-sm" role="status">Mengirim presensi…</p>}
      {status && !pending && <button type="button" disabled={busy} onClick={() => setCameraOpen(true)}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-white disabled:opacity-50">
        {status.current?.kind === "IN" ? "Absen pulang" : "Absen masuk"}
      </button>}
      {pending && !busy && <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-lg border px-3 py-2" onClick={() => void resume(false)}>Coba lagi</button>
        <button type="button" className="rounded-lg border px-3 py-2" onClick={() => void resume(true)}>Periksa dan batalkan jika belum tercatat</button>
      </div>}
      {cameraOpen && (
        <Suspense fallback={null}>
          <CameraDialog mode="selfie" onClose={() => setCameraOpen(false)} onPhoto={photo => void capture(photo)} />
        </Suspense>
      )}
    </section>
  );
}
