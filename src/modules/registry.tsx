import { CafeWorkspace } from "@tampiloka/cafe-workspace";
import { getAccessTokenForService, isTrustedServiceOrigin } from "../lib/auth";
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
}: ActiveServiceProps) {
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
        getAccessToken={() => getAccessTokenForService(apiBaseUrl)}
        onPrintReceipt={(payload) => nativeBridge.printReceipt(payload)}
        onNotify={(payload) => nativeBridge.notify(payload)}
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
