import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoleAssignment, WorkspaceEntry } from "@tampiloka/contracts";
import { loadLastActiveSelection, saveLastActiveSelection, type AppWorkspaceContext } from "./auth";
import { resolveWorkspaceSelection } from "./workspace-selection";

const organizationId = "kedai";
const serviceId = "cafe";
const userId = "cashier";

function assignment(outletId: string, overrides: Partial<RoleAssignment> = {}): RoleAssignment {
  return {
    id: outletId, userId, organizationId, outletId, serviceInstanceId: serviceId,
    role: "cashier", permissions: [], revokedAt: null, ...overrides,
  };
}

function context(roles: RoleAssignment[], account = userId): AppWorkspaceContext {
  const workspace: WorkspaceEntry = {
    organization: { id: organizationId, name: "Kedai", slug: "kedai", status: "active", createdAt: "2026-01-01" },
    outlets: ["bandung", "garut", "private"].map((id) => ({
      id, name: id, slug: id, organizationId, timezone: "Asia/Jakarta", status: "active",
    })),
    services: [{
      id: serviceId, organizationId, serviceType: "cafe", label: "POS",
      baseUrl: "https://cafe.tampiloka.site", status: "active", metadata: {},
    }],
    roles,
    primaryRole: "cashier",
  };
  return {
    user: { id: account, name: account, email: `${account}@example.test`, emailVerified: true },
    workspaces: [workspace],
    pendingInvitationCount: 0,
    recommendedDestination: { action: "select_business" },
  };
}

describe("Portal workspace selection", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits for a choice between two authorized outlets and accepts Garut", () => {
    const data = context([
      assignment("bandung"),
      assignment("garut"),
      assignment("private", { serviceInstanceId: "other-service" }),
    ]);
    const before = resolveWorkspaceSelection(data, null);
    expect(before.service?.outlets.map((outlet) => outlet.id)).toEqual(["bandung", "garut"]);
    expect(before.outlet).toBeUndefined();
    expect(resolveWorkspaceSelection(data, { organizationId, serviceId, outletId: "garut" }).outlet)
      .toMatchObject({ id: "garut", role: "cashier" });
    expect(resolveWorkspaceSelection(data, { organizationId, serviceId, outletId: "private" }).outlet)
      .toBeUndefined();
  });

  it("opens the only authorized active outlet when a saved outlet is revoked", () => {
    const data = context([
      assignment("bandung", { revokedAt: "2026-01-01" }),
      assignment("garut"),
      assignment("private", { userId: "another-account" }),
    ]);
    const result = resolveWorkspaceSelection(data, { organizationId, serviceId, outletId: "bandung" });
    expect(result.service?.outlets.map((outlet) => outlet.id)).toEqual(["garut"]);
    expect(result.outlet?.id).toBe("garut");
  });

  it("waits when separate services each authorize a different outlet", () => {
    const secondServiceId = "second-cafe";
    const data = context([
      assignment("bandung"),
      assignment("garut", { serviceInstanceId: secondServiceId }),
    ]);
    const [workspace] = data.workspaces;
    workspace!.services.push({ ...workspace!.services[0]!, id: secondServiceId });
    const before = resolveWorkspaceSelection(data, null);
    expect(before.services.map((service) => service.id)).toEqual([serviceId, secondServiceId]);
    expect(before.outlet).toBeUndefined();
    expect(resolveWorkspaceSelection(data, { organizationId, serviceId: secondServiceId }).outlet?.id)
      .toBe("garut");
  });

  it("keeps separate remembered choices for separate accounts", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    const otherAccount = "another-cashier";
    const firstChoice = { organizationId, serviceId, outletId: "garut" };
    saveLastActiveSelection(userId, firstChoice);
    expect(loadLastActiveSelection(otherAccount)).toBeNull();
    saveLastActiveSelection(otherAccount, { organizationId, serviceId, outletId: "bandung" });
    expect(loadLastActiveSelection(userId)).toEqual(firstChoice);
    expect(loadLastActiveSelection(otherAccount)?.outletId).toBe("bandung");
  });

  it("does not choose an outlet through an arbitrary default business", () => {
    const data = context([assignment("bandung")]);
    const first = data.workspaces[0]!;
    data.workspaces.push({
      ...first,
      organization: { ...first.organization, id: "second-business", name: "Second Business" },
    });
    expect(resolveWorkspaceSelection(data, null).outlet).toBeUndefined();
    expect(resolveWorkspaceSelection(data, { organizationId }).outlet?.id).toBe("bandung");
  });
});
