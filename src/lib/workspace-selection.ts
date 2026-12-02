import { evaluateRoleAccess } from "@tampiloka/contracts";
import type { ActiveWorkspaceSelection, AppWorkspaceContext, AppWorkspaceEntry } from "./auth";

function serviceChoices(workspace: AppWorkspaceEntry, userId: string) {
  const organizationId = workspace.organization.id;
  const assignments = workspace.roles.filter((role) => role.userId === userId);
  return workspace.services.flatMap((service) => {
    if (service.status !== "active" || service.organizationId !== organizationId) return [];
    const outlets = workspace.outlets.flatMap((outlet) => {
      if (outlet.status !== "active" || outlet.organizationId !== organizationId) return [];
      const { matchedAssignment } = evaluateRoleAccess({
        assignments,
        organizationId,
        outletId: outlet.id,
        serviceInstanceId: service.id,
      });
      if (!matchedAssignment || (service.serviceType === "cafe" && matchedAssignment.role === "viewer")) return [];
      return [{ ...outlet, role: matchedAssignment.role }];
    });
    return outlets.length ? [{ ...service, outlets }] : [];
  });
}

export function resolveWorkspaceSelection(
  context: AppWorkspaceContext,
  selection: ActiveWorkspaceSelection | null,
) {
  const businesses = context.workspaces.filter((entry) => entry.organization.status === "active");
  const workspace = businesses.length === 1
    ? businesses[0]
    : businesses.find((entry) => entry.organization.id === selection?.organizationId);
  const services = workspace ? serviceChoices(workspace, context.user.id) : [];
  const current = workspace?.organization.id === selection?.organizationId ? selection : null;
  const service = services.length === 1
    ? services[0]
    : services.find((entry) => entry.id === current?.serviceId);
  const savedOutletId = service?.id === current?.serviceId ? current?.outletId : undefined;
  const outlet = service?.outlets.length === 1
    ? service.outlets[0]
    : service?.outlets.find((entry) => entry.id === savedOutletId);
  return { businesses, workspace, services, service, outlet };
}
