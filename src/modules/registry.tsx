import { Bell, Printer } from "lucide-react";
import { nativeBridge } from "../lib/bridge";

export interface ActiveServiceProps {
  organizationName: string;
  outletName: string;
  serviceType: string;
  serviceLabel: string;
  apiBaseUrl: string;
  roleLabel: string;
}

/**
 * Modular workspace host inside `tampiloka-app`.
 * Maps each registered `service_instance.serviceType` to its shared frontend module
 * (`@tampiloka/cafe-workspace`, `@tampiloka/commerce-workspace`, `@tampiloka/operations-workspace`, `@tampiloka/booking-workspace`).
 */
export function ServiceWorkspaceHost({
  organizationName,
  outletName,
  serviceType,
  serviceLabel,
  apiBaseUrl,
  roleLabel,
}: ActiveServiceProps) {
  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            {organizationName} · {serviceType}
          </div>
          <h2 className="mt-0.5 text-xl font-bold text-zinc-900">
            {serviceLabel} — {outletName}
          </h2>
          <div className="mt-1 font-mono text-xs text-zinc-400">
            {apiBaseUrl}
          </div>
        </div>
        <span className="rounded-full bg-zinc-900 px-3 py-1 text-xs font-semibold text-white capitalize">
          {roleLabel}
        </span>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() =>
            void nativeBridge.printReceipt({
              title: `${organizationName} — ${outletName}`,
              summary: `Struk uji dari modul ${serviceType} (${nativeBridge.platform})`,
            })
          }
          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-stone-50 px-4 py-3 text-sm font-semibold text-zinc-900 hover:border-zinc-900"
        >
          <Printer className="h-4 w-4" /> Cetak Struk ({nativeBridge.platform})
        </button>
        <button
          type="button"
          onClick={() =>
            void nativeBridge.notify({
              title: `${organizationName} (${serviceLabel})`,
              body: `Notifikasi aktif di runtime ${nativeBridge.platform}.`,
            })
          }
          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-stone-50 px-4 py-3 text-sm font-semibold text-zinc-900 hover:border-zinc-900"
        >
          <Bell className="h-4 w-4" /> Kirim Notifikasi Uji
        </button>
      </div>
    </div>
  );
}
