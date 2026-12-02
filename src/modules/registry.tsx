import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CafeWorkspace } from "@tampiloka/cafe-workspace";
import { captureAppSession, getAccessTokenForService, isTrustedServiceOrigin } from "../lib/auth";
import { nativeBridge } from "../lib/bridge";

export interface ActiveServiceProps {
  organizationName: string;
  outletId?: string;
  outletSlug: string;
  outletName: string;
  serviceInstanceId: string;
  serviceType: string;
  serviceLabel: string;
  apiBaseUrl: string;
  roleLabel: string;
  isScopeCurrent: () => boolean;
}

/**
 * Single modular workspace host inside `tampiloka-app` (shared by `app.tampiloka.site`, Android, iOS, and Desktop).
 * Consumes `@tampiloka/cafe-workspace` directly — zero duplicated Cafe UI!
 */
export function ServiceWorkspaceHost({
  organizationName,
  outletId,
  outletSlug,
  outletName,
  serviceInstanceId,
  serviceType,
  serviceLabel,
  apiBaseUrl,
  roleLabel,
  isScopeCurrent,
}: ActiveServiceProps) {
  const mounted = useRef(false);
  const [isSessionCurrent] = useState(captureAppSession);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isActive = useCallback(
    () => mounted.current && isScopeCurrent() && isSessionCurrent(),
    [isScopeCurrent, isSessionCurrent],
  );
  const getAccessToken = useCallback(async () => {
    if (!isActive()) throw new Error("Sesi atau outlet telah berubah.");
    const token = await getAccessTokenForService(apiBaseUrl);
    if (!isActive() || !token) throw new Error("Sesi untuk outlet ini sudah tidak aktif.");
    return token;
  }, [apiBaseUrl, isActive]);

  if (!isTrustedServiceOrigin(apiBaseUrl)) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
        URL layanan <code>{apiBaseUrl}</code> diblokir karena bukan origin
        Tampiloka yang tepercaya.
      </div>
    );
  }

  if (serviceType === "cafe") {
    return (
      <CafeWorkspace
        organizationName={organizationName}
        outletSlug={outletSlug}
        outletName={outletName}
        coreOutletId={outletId}
        serviceInstanceId={serviceInstanceId}
        apiBaseUrl={apiBaseUrl}
        roleLabel={roleLabel}
        getAccessToken={getAccessToken}
        onPrintReceipt={(payload) => {
          if (isActive()) return nativeBridge.printReceipt(payload);
        }}
        onNotify={(payload) => {
          if (isActive()) return nativeBridge.notify(payload);
        }}
      />
    );
  }

  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">
        {organizationName} · {serviceType}
      </div>
      <h2 className="mt-1 text-xl font-bold text-zinc-900">
        {serviceLabel} — {outletName}
      </h2>
      <p className="mt-2 text-sm text-zinc-500">
        Modul workspace untuk layanan <strong>{serviceType}</strong> akan
        diaktifkan setelah vertical slice Cafe selesai terverifikasi di staging.
      </p>
      <div className="mt-3 font-mono text-xs text-zinc-400">{apiBaseUrl}</div>
    </div>
  );
}
