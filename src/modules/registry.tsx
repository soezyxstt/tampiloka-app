import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { captureAppSession, getAccessTokenForService, isTrustedServiceOrigin } from "../lib/auth";
import { detectAppPlatform, nativeBridge, type ReceiptPrintRequest } from "../lib/bridge";
import { pulse } from "../lib/device";

const CafeWorkspace = lazy(() => import("@tampiloka/cafe-workspace").then((m) => ({ default: m.CafeWorkspace })));
const AttendanceReport = lazy(() => import("../components/AttendanceReport").then((m) => ({ default: m.AttendanceReport })));
const AttendancePanel = lazy(() => import("../components/AttendancePanel").then((m) => ({ default: m.AttendancePanel })));
const CameraDialog = lazy(() => import("../components/CameraDialog").then((m) => ({ default: m.CameraDialog })));

export interface ActiveServiceProps {
  organizationName: string;
  organizationSlug: string;
  outletId: string;
  outletSlug: string;
  outletName: string;
  serviceInstanceId: string;
  serviceType: string;
  serviceLabel: string;
  apiBaseUrl: string;
  roleLabel: string;
  isScopeCurrent?: () => boolean;
}

export function ServiceWorkspaceHost(props: ActiveServiceProps) {
  if (!isTrustedServiceOrigin(props.apiBaseUrl)) {
    return <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      Origin layanan ini belum terdaftar sebagai origin tepercaya.
    </p>;
  }
  if (props.serviceType === "cafe") return <CafeService {...props} />;
  return <p className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-600">
    Modul {props.serviceLabel} belum tersedia di portal.
  </p>;
}

function CafeService({
  organizationName, organizationSlug, outletId, outletSlug, outletName,
  serviceInstanceId, apiBaseUrl, roleLabel, isScopeCurrent,
}: ActiveServiceProps) {
  const [scanning, setScanning] = useState(false);
  const scan = useRef<{ resolve: (value: string | null) => void; reject: (error: Error) => void } | null>(null);
  const mounted = useRef(false);
  const [isSessionCurrent] = useState(captureAppSession);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isActive = useCallback(
    () => mounted.current && (!isScopeCurrent || isScopeCurrent()) && isSessionCurrent(),
    [isScopeCurrent, isSessionCurrent],
  );
  useEffect(() => () => scan.current?.resolve(null), []);

  const getAccessToken = useCallback(async () => {
    if (!isActive()) throw new Error("Sesi atau outlet telah berubah.");
    const token = await getAccessTokenForService(apiBaseUrl);
    if (!isActive() || !token) throw new Error("Sesi untuk outlet ini sudah tidak aktif.");
    return token;
  }, [apiBaseUrl, isActive]);
  const scanTableCode = useCallback(() => {
    scan.current?.resolve(null);
    setScanning(true);
    return new Promise<string | null>((resolve, reject) => { scan.current = { resolve, reject }; });
  }, []);

  const finishScan = useCallback((code: string | null, error?: Error) => {
    if (error) scan.current?.reject(error);
    else scan.current?.resolve(code);
    scan.current = null;
    setScanning(false);
  }, []);

  const handleCloseScan = useCallback(() => finishScan(null), [finishScan]);

  const handleScanCode = useCallback((code: string) => {
    if (/^[A-Za-z0-9_-]{1,300}$/.test(code)) {
      finishScan(code);
      return;
    }
    try {
      const url = new URL(code);
      const route = url.pathname.split("/");
      const valid = url.origin === new URL(apiBaseUrl).origin && !url.username && !url.password && route.length === 6 &&
        route[1] === "t" && decodeURIComponent(route[2]) === organizationSlug &&
        decodeURIComponent(route[3]) === outletSlug && route[4] === "m";
      if (!valid) throw new Error();
      finishScan(decodeURIComponent(route[5]));
    } catch {
      finishScan(null, new Error("QR meja tidak berlaku di outlet ini."));
    }
  }, [apiBaseUrl, finishScan, organizationSlug, outletSlug]);

  const handlePrintReceipt = useCallback((payload: ReceiptPrintRequest) => {
    if (isActive()) return nativeBridge.printReceipt(payload);
  }, [isActive]);

  const handleNotify = useCallback((payload: { title: string; body: string }) => {
    if (isActive()) return nativeBridge.notify(payload);
  }, [isActive]);

  const handleActionConfirmed = useCallback(() => {
    if (isActive()) void pulse("action").catch(() => undefined);
  }, [isActive]);

  const isCapacitor = detectAppPlatform() === "capacitor";
  const isManager = roleLabel === "owner" || roleLabel === "admin";
  const staffContent = useMemo(() => (
    <div className="space-y-3">
      {isCapacitor && (
        <Suspense fallback={<p className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-500">Memuat absensi…</p>}>
          <AttendancePanel
            apiBaseUrl={apiBaseUrl} tenantSlug={organizationSlug} outletSlug={outletSlug}
            outletId={outletId} serviceId={serviceInstanceId}
          />
        </Suspense>
      )}
      {isManager && (
        <Suspense fallback={<p className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-500">Memuat rekap absensi…</p>}>
          <AttendanceReport
            apiBaseUrl={apiBaseUrl} tenantSlug={organizationSlug} outletSlug={outletSlug}
            outletId={outletId} serviceId={serviceInstanceId}
          />
        </Suspense>
      )}
    </div>
  ), [apiBaseUrl, isCapacitor, isManager, organizationSlug, outletId, outletSlug, serviceInstanceId]);

  return <>
    <ErrorBoundary fallbackTitle="Ruang kerja layanan mengalami gangguan.">
      <Suspense fallback={<div className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-500">Memuat ruang kerja…</div>}>
        <CafeWorkspace
          organizationName={organizationName} outletSlug={outletSlug} outletName={outletName}
          coreOutletId={outletId} serviceInstanceId={serviceInstanceId} apiBaseUrl={apiBaseUrl}
          roleLabel={roleLabel} getAccessToken={getAccessToken} scanTableCode={scanTableCode}
          onPrintReceipt={handlePrintReceipt}
          onNotify={handleNotify}
          onActionConfirmed={handleActionConfirmed}
          staffContent={staffContent}
        />
      </Suspense>
    </ErrorBoundary>
    {scanning && (
      <ErrorBoundary fallbackTitle="Kamera pemindai mengalami gangguan." onReset={handleCloseScan}>
        <Suspense fallback={null}>
          <CameraDialog mode="qr" onClose={handleCloseScan} onCode={handleScanCode} />
        </Suspense>
      </ErrorBoundary>
    )}
  </>;
}
