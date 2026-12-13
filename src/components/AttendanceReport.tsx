import { useCallback, useEffect, useRef, useState } from "react";
import { attendanceEvidence, attendanceRequest, TenantRequestError } from "../lib/tenant-api";

interface ReportEvent {
  id: string;
  staffId: string;
  kind: "IN" | "OUT";
  occurredAt: string;
  effectiveAt?: string;
  businessDate: string;
  location?: { latitude: number; longitude: number; accuracyMeters: number };
  evidence?: { readUrl: string } | null;
}

function validateRow(value: unknown): value is ReportEvent {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ReportEvent>;
  return typeof row.id === "string" && typeof row.staffId === "string" &&
    (row.kind === "IN" || row.kind === "OUT") && typeof row.businessDate === "string" &&
    typeof row.occurredAt === "string" && Number.isFinite(Date.parse(row.occurredAt));
}

function formatTime(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));
}

export function AttendanceReport({ apiBaseUrl, tenantSlug, outletSlug, outletId, serviceId }: {
  apiBaseUrl: string; tenantSlug: string; outletSlug: string; outletId: string; serviceId: string;
}) {
  const [access, setAccess] = useState<{ timezone: string } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const result = await attendanceRequest(apiBaseUrl, { outletId, serviceId },
          { resource: "capabilities", tenantSlug, outletSlug }, { signal: controller.signal });
        const payload = await result.json();
        const timezone = payload.policy?.timezone;
        if (payload.outletId === outletId && payload.capabilities?.review === true && typeof timezone === "string") {
          // Reject malformed server timezone values before rendering any rows.
          new Intl.DateTimeFormat("id-ID", { timeZone: timezone });
          if (!controller.signal.aborted) setAccess({ timezone });
        }
      } catch {
        if (!controller.signal.aborted) setAccess(null);
      }
    }
    void check();
    return () => controller.abort();
  }, [apiBaseUrl, tenantSlug, outletSlug, outletId, serviceId]);

  if (!access) return null;
  return (
    <details className="rounded-xl border border-zinc-200 p-4" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Rekap presensi</summary>
      {open && <AttendanceRows outletId={outletId} serviceId={serviceId} apiBaseUrl={apiBaseUrl} timezone={access.timezone} />}
    </details>
  );
}

function AttendanceRows({ apiBaseUrl, outletId, serviceId, timezone }: {
  apiBaseUrl: string; outletId: string; serviceId: string; timezone: string;
}) {
  const [rows, setRows] = useState<ReportEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ eventId: string; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const rowsRef = useRef<ReportEvent[]>([]);
  const pendingList = useRef<AbortController | null>(null);
  const pendingPhoto = useRef<AbortController | null>(null);
  rowsRef.current = rows;

  const list = useCallback(async (options?: { cursor?: string; background?: boolean }) => {
    const cursorToLoad = options?.cursor;
    const background = options?.background === true;
    if (background && (pendingList.current || pendingPhoto.current)) return;
    pendingList.current?.abort();
    const controller = new AbortController();
    pendingList.current = controller;
    if (!background) {
      setLoading(true);
      setError(null);
      if (!cursorToLoad) {
        pendingPhoto.current?.abort();
        setPhoto(null);
      }
    }
    try {
      const response = await attendanceRequest(apiBaseUrl, { outletId, serviceId }, {
        resource: "review", outletId, limit: "20", ...(cursorToLoad ? { cursor: cursorToLoad } : {}),
      }, { signal: controller.signal });
      const result = await response.json();
      if (!Array.isArray(result.events) || !result.events.every(validateRow) ||
          (result.nextCursor !== null && typeof result.nextCursor !== "string")) {
        throw new Error("Format rekap presensi tidak valid.");
      }
      if (controller.signal.aborted) return;
      if (background) {
        const headIds = new Set(result.events.map((row: ReportEvent) => row.id));
        const existing = rowsRef.current;
        const overlaps = existing.length > 0 && existing.some(entry => headIds.has(entry.id));
        if (existing.length > 0 && !overlaps) {
          setRows(result.events);
          setCursor(result.nextCursor);
        } else {
          setRows(current => [...result.events, ...current.filter(entry => !headIds.has(entry.id))]);
          setCursor(current => current ?? result.nextCursor);
        }
      } else {
        setRows(current => cursorToLoad
          ? [...current, ...result.events.filter((row: ReportEvent) => !current.some(entry => entry.id === row.id))]
          : result.events);
        setCursor(result.nextCursor);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(error instanceof TenantRequestError && error.status === 403
        ? "Akses rekap presensi telah dicabut." : "Rekap presensi belum dapat dimuat.");
      if (error instanceof TenantRequestError && [401, 403].includes(error.status)) {
        pendingPhoto.current?.abort();
        setRows([]);
        setCursor(null);
        setPhoto(null);
      }
    } finally {
      if (pendingList.current === controller) pendingList.current = null;
      if (!controller.signal.aborted && !background) setLoading(false);
    }
  }, [apiBaseUrl, outletId, serviceId]);

  useEffect(() => {
    void list();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void list({ background: true });
    }, 60_000);
    return () => {
      window.clearInterval(timer);
      pendingList.current?.abort();
      pendingPhoto.current?.abort();
    };
  }, [list]);

  useEffect(() => {
    if (photo) return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  async function showPhoto(row: ReportEvent) {
    const link = row.evidence?.readUrl;
    if (typeof link !== "string" || !link) return;
    pendingPhoto.current?.abort();
    const controller = new AbortController();
    pendingPhoto.current = controller;
    setError(null);
    setPhoto(null);
    try {
      const blob = await attendanceEvidence(apiBaseUrl, { outletId, serviceId }, link, controller.signal);
      if (!controller.signal.aborted) setPhoto({ eventId: row.id, url: URL.createObjectURL(blob) });
    } catch {
      if (!controller.signal.aborted) setError("Foto belum dapat dibuka. Muat ulang rekap untuk mendapat tautan baru.");
    } finally {
      if (pendingPhoto.current === controller) pendingPhoto.current = null;
    }
  }

  return (
    <div className="mt-3 space-y-3 text-sm">
      <button type="button" disabled={loading} onClick={() => void list()} className="rounded-lg border border-zinc-200 px-3 py-1.5">Muat ulang</button>
      {loading && <p role="status">Memuat rekap…</p>}
      {error && <p className="text-red-800" role="alert">{error}</p>}
      {!loading && !error && rows.length === 0 && <p className="text-zinc-600">Belum ada presensi untuk outlet ini.</p>}
      <ul className="grid gap-2 lg:grid-cols-2">
        {rows.map(row => (
          <li key={row.id} className="space-y-1.5 rounded-lg border border-zinc-200 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">{row.kind === "IN" ? "Masuk" : "Pulang"}</span>
              <time dateTime={row.occurredAt}>{formatTime(row.occurredAt, timezone)}</time>
            </div>
            <p className="break-all text-zinc-600">Staf {row.staffId} · {row.businessDate}</p>
            {row.effectiveAt && row.effectiveAt !== row.occurredAt && Number.isFinite(Date.parse(row.effectiveAt)) &&
              <p>Waktu dikoreksi menjadi {formatTime(row.effectiveAt, timezone)}</p>}
            {row.location && [row.location.latitude, row.location.longitude, row.location.accuracyMeters].every(Number.isFinite)
              ? <p>Lokasi {row.location.latitude.toFixed(5)}, {row.location.longitude.toFixed(5)} ±{Math.round(row.location.accuracyMeters)} m</p>
              : <p className="text-zinc-600">Lokasi tidak tersedia.</p>}
            {photo?.eventId === row.id
              ? <div className="space-y-2">
                <img src={photo.url} alt="Foto bukti presensi" className="max-h-52 max-w-full rounded-lg" />
                <button type="button" className="rounded-lg border border-zinc-200 px-3 py-1.5" onClick={() => setPhoto(null)}>Tutup foto</button>
              </div>
              : row.evidence?.readUrl && <button type="button" className="rounded-lg border border-zinc-200 px-3 py-1.5" onClick={() => void showPhoto(row)}>Lihat foto</button>}
          </li>
        ))}
      </ul>
      {cursor && <button type="button" disabled={loading} className="rounded-lg border border-zinc-200 px-3 py-1.5"
        onClick={() => void list({ cursor })}>Muat hasil lebih lama</button>}
    </div>
  );
}
