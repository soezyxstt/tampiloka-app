import { lazy, Suspense, useMemo, useState } from "react";
import { LogOut } from "lucide-react";
import { loadLastActiveSelection, saveLastActiveSelection, type ActiveWorkspaceSelection, type AppWorkspaceContext } from "../lib/auth";
import { resolveWorkspaceSelection } from "../lib/workspace-selection";
import { ServiceWorkspaceHost } from "../modules/registry";
import { ErrorBoundary } from "./ErrorBoundary";

const FeedbackPanel = lazy(() => import("./FeedbackPanel").then((m) => ({ default: m.FeedbackPanel })));
const DevicePanel = lazy(() => import("./DevicePanel").then((m) => ({ default: m.DevicePanel })));

export function SignedInWorkspace({ context, error, signingOut, onSignOut, onLock, isScopeCurrent }: {
  context: AppWorkspaceContext;
  error: string | null;
  signingOut: boolean;
  onSignOut: () => Promise<void>;
  onLock: () => Promise<boolean>;
  isScopeCurrent?: () => boolean;
}) {
  const userId = context.user.id;
  const [selection, setSelection] = useState<ActiveWorkspaceSelection | null>(() => loadLastActiveSelection(userId));
  const { businesses, workspace, services, service, outlet } = useMemo(
    () => resolveWorkspaceSelection(context, selection),
    [context, selection],
  );
  const orgId = workspace?.organization.id;
  const hasWorkspaceChoices = businesses.length > 1 || services.length > 1 || (service?.outlets.length ?? 0) > 1;
  const scope = useMemo(
    () => (orgId && service && outlet ? { orgId, outletId: outlet.id, serviceId: service.id } : null),
    [orgId, service, outlet],
  );

  function select(next: ActiveWorkspaceSelection) {
    setSelection(next);
    saveLastActiveSelection(userId, next);
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <span className="text-lg font-bold tracking-tight">tampiloka.</span>
          <div className="flex items-center gap-3">
            <span className="max-w-[40vw] truncate text-sm text-zinc-600">{context.user.name}</span>
            <button type="button" disabled={signingOut} onClick={() => void onSignOut()}
              className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-zinc-200 px-3 text-sm">
              <LogOut aria-hidden="true" className="h-4 w-4" /> {signingOut ? "Sedang keluar…" : "Keluar"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-4 sm:px-6">
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {hasWorkspaceChoices && <div className="grid gap-3 sm:grid-cols-3">
          {businesses.length > 1 && <label className="block text-xs font-semibold text-zinc-600">
            Bisnis
            <select value={workspace?.organization.id ?? ""} onChange={event => select({ organizationId: event.target.value })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {!workspace && <option value="" disabled>Pilih bisnis</option>}
              {businesses.map(entry => <option key={entry.organization.id} value={entry.organization.id}>{entry.organization.name}</option>)}
            </select>
          </label>}
          {workspace && services.length > 1 && <label className="block text-xs font-semibold text-zinc-600">
            Layanan
            <select value={service?.id ?? ""} onChange={event => select({ organizationId: workspace.organization.id, serviceId: event.target.value })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {!service && <option value="" disabled>Pilih layanan</option>}
              {services.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
          </label>}
          {service && service.outlets.length > 1 && <label className="block text-xs font-semibold text-zinc-600">
            Outlet
            <select value={outlet?.id ?? ""} onChange={event => select({ organizationId: workspace!.organization.id, serviceId: service.id, outletId: event.target.value })}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {!outlet && <option value="" disabled>Pilih outlet</option>}
              {service.outlets.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>}
        </div>}
        {workspace && service && outlet ? <ServiceWorkspaceHost
          key={`${userId}:${workspace.organization.id}:${service.id}:${outlet.id}`}
          organizationName={workspace.organization.name} organizationSlug={workspace.organization.slug}
          outletId={outlet.id} outletSlug={outlet.slug} outletName={outlet.name}
          serviceInstanceId={service.id} serviceType={service.serviceType} serviceLabel={service.label}
          apiBaseUrl={service.baseUrl} roleLabel={outlet.role} isScopeCurrent={isScopeCurrent}
        /> : <p className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600">
          {!workspace && businesses.length > 0 ? "Pilih bisnis untuk membuka ruang kerja."
            : workspace && !service && services.length > 0 ? "Pilih layanan untuk membuka ruang kerja."
            : service && !outlet ? "Pilih outlet untuk membuka ruang kerja."
            : workspace ? "Belum ada layanan dan outlet aktif untuk akun ini." : "Akun ini belum memiliki ruang kerja."}
        </p>}
        <ErrorBoundary fallbackTitle="Panel perangkat mengalami gangguan.">
          <Suspense fallback={null}>
            <DevicePanel scope={scope} onLock={onLock} userId={context.user.id} />
          </Suspense>
        </ErrorBoundary>
        {orgId && (
          <ErrorBoundary fallbackTitle="Panel masukan mengalami gangguan.">
            <Suspense fallback={null}>
              <FeedbackPanel key={orgId} organizationId={orgId} />
            </Suspense>
          </ErrorBoundary>
        )}
      </main>
    </div>
  );
}
