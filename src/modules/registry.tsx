import { CafePosModule } from "./cafe-pos-module";

export interface ActiveServiceProps {
  organizationName: string;
  outletSlug: string;
  outletName: string;
  serviceType: string;
  serviceLabel: string;
  apiBaseUrl: string;
  roleLabel: string;
}

/**
 * Modular workspace host inside `tampiloka-app` (shared by `app.tampiloka.site`, Android, iOS, and Desktop).
 */
export function ServiceWorkspaceHost({
  organizationName,
  outletSlug,
  outletName,
  serviceType,
  serviceLabel,
  apiBaseUrl,
  roleLabel,
}: ActiveServiceProps) {
  if (serviceType === "cafe") {
    return (
      <CafePosModule
        organizationName={organizationName}
        outletSlug={outletSlug}
        outletName={outletName}
        apiBaseUrl={apiBaseUrl}
        roleLabel={roleLabel}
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
        dimigrasikan setelah alur pilot Cafe lulus seluruh checklist production
        readiness.
      </p>
      <div className="mt-3 font-mono text-xs text-zinc-400">{apiBaseUrl}</div>
    </div>
  );
}
