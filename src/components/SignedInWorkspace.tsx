import { useState } from "react";
import { evaluateRoleAccess } from "@tampiloka/contracts";
import { LogOut } from "lucide-react";
import { loadLastActiveSelection, saveLastActiveSelection, type AppWorkspaceContext, type AppWorkspaceEntry } from "../lib/auth";
import { ServiceWorkspaceHost } from "../modules/registry";
import { FeedbackPanel } from "./FeedbackPanel";
import { DevicePanel } from "./DevicePanel";

function serviceChoices(workspace: AppWorkspaceEntry) {
  return workspace.services.flatMap(service => {
    if (service.status !== "active") return [];
    const outlets = workspace.outlets.flatMap(outlet => {
      if (outlet.status !== "active") return [];
      const { matchedAssignment } = evaluateRoleAccess({
        assignments: workspace.roles, organizationId: workspace.organization.id,
        outletId: outlet.id, serviceInstanceId: service.id,
      });
      return matchedAssignment ? [{ ...outlet, role: matchedAssignment.role }] : [];
    });
    return outlets.length ? [{ ...service, outlets }] : [];
  });
}

export function SignedInWorkspace({ context, error, signingOut, onSignOut, onLock }: {
  context: AppWorkspaceContext;
  error: string | null;
  signingOut: boolean;
  onSignOut: () => Promise<void>;
  onLock: () => Promise<boolean>;
}) {
  const [selection, setSelection] = useState(loadLastActiveSelection);
  const businesses = context.workspaces.filter(workspace => workspace.organization.status === "active");
  const workspace = businesses.find(entry => entry.organization.id === selection?.organizationId) ?? businesses[0];
  const services = workspace ? serviceChoices(workspace) : [];
  const service = services.find(entry => entry.id === selection?.serviceId) ?? services[0];
  const outlet = service?.outlets.find(entry => entry.id === selection?.outletId) ?? service?.outlets[0];
  const orgId = workspace?.organization.id;
  const hasWorkspaceChoices = businesses.length > 1 || services.length > 1 || (service?.outlets.length ?? 0) > 1;
  const scope = orgId && service && outlet ? { orgId, outletId: outlet.id, serviceId: service.id } : null;

  function select(organizationId: string, serviceId?: string, outletId?: string) {
    const next = { organizationId, serviceId, outletId };
    setSelection(next);
    saveLastActiveSelection(next);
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
        {workspace && hasWorkspaceChoices && <div className="grid gap-3 sm:grid-cols-3">
          {businesses.length > 1 && <label className="block text-xs font-semibold text-zinc-600">
            Bisnis
            <select value={workspace.organization.id} onChange={event => select(event.target.value)}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {businesses.map(entry => <option key={entry.organization.id} value={entry.organization.id}>{entry.organization.name}</option>)}
            </select>
          </label>}
          {services.length > 1 && service && <label className="block text-xs font-semibold text-zinc-600">
            Layanan
            <select value={service.id} onChange={event => select(workspace.organization.id, event.target.value)}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {services.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
          </label>}
          {outlet && service && service.outlets.length > 1 && <label className="block text-xs font-semibold text-zinc-600">
            Outlet
            <select value={outlet.id} onChange={event => select(workspace.organization.id, service.id, event.target.value)}
              className="mt-1 block min-h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900">
              {service.outlets.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>}
        </div>}
        {workspace && service && outlet ? <ServiceWorkspaceHost
          key={`${workspace.organization.id}:${service.id}:${outlet.id}`}
          organizationName={workspace.organization.name} organizationSlug={workspace.organization.slug}
          outletId={outlet.id} outletSlug={outlet.slug} outletName={outlet.name}
          serviceInstanceId={service.id} serviceType={service.serviceType} serviceLabel={service.label}
          apiBaseUrl={service.baseUrl} roleLabel={outlet.role}
        /> : <p className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600">
          {workspace ? "Belum ada layanan dan outlet aktif untuk akun ini." : "Akun ini belum memiliki ruang kerja."}
        </p>}
        <DevicePanel scope={scope} onLock={onLock} userId={context.user.id} />
        {orgId && <FeedbackPanel key={orgId} organizationId={orgId} />}
      </main>
    </div>
  );
}
