import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CafeWorkspace } from "@tampiloka/cafe-workspace";
import { AttendanceReport } from "../components/AttendanceReport";
import { AttendancePanel } from "../components/AttendancePanel";
import { CameraDialog } from "../components/CameraDialog";
import { captureAppSession, getAccessTokenForService, isTrustedServiceOrigin } from "../lib/auth";
import { detectAppPlatform, nativeBridge } from "../lib/bridge";
import { pulse } from "../lib/device";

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

  function finishScan(code: string | null, error?: Error) {
    if (error) scan.current?.reject(error);
    else scan.current?.resolve(code);
    scan.current = null;
    setScanning(false);
  }

  return <>
    <CafeWorkspace
      organizationName={organizationName} outletSlug={outletSlug} outletName={outletName}
      coreOutletId={outletId} serviceInstanceId={serviceInstanceId} apiBaseUrl={apiBaseUrl}
      roleLabel={roleLabel} getAccessToken={getAccessToken} scanTableCode={scanTableCode}
      onPrintReceipt={(payload) => {
        if (isActive()) return nativeBridge.printReceipt(payload);
      }}
      onNotify={(payload) => {
        if (isActive()) return nativeBridge.notify(payload);
      }}
      onActionConfirmed={() => {
        if (isActive()) void pulse("action").catch(() => undefined);
      }}
      staffContent={<div className="space-y-3">
        {detectAppPlatform() === "capacitor" && <AttendancePanel
          apiBaseUrl={apiBaseUrl} tenantSlug={organizationSlug} outletSlug={outletSlug}
          outletId={outletId} serviceId={serviceInstanceId}
        />}
        {["owner", "admin", "manager"].includes(roleLabel) && <AttendanceReport
          apiBaseUrl={apiBaseUrl} tenantSlug={organizationSlug} outletSlug={outletSlug}
          outletId={outletId} serviceId={serviceInstanceId}
        />}
      </div>}
    />
    {scanning && <CameraDialog mode="qr" onClose={() => finishScan(null)} onCode={code => {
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
    }} />}
  </>;
}
