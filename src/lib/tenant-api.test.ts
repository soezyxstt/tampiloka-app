import { afterEach, describe, expect, it, vi } from "vitest";
import { attendanceEvidence } from "./tenant-api";

afterEach(() => vi.unstubAllGlobals());

describe("attendance evidence URL boundaries", () => {
  it("rejects an unscoped or redirected evidence target before requesting a token", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const base = "https://tenant.tampiloka.site";
    const scope = { outletId: "outlet_a", serviceId: "cafe" };
    const signal = new AbortController().signal;
    const invalid = [
      "https://other.tampiloka.site/api/attendance?resource=evidence&outletId=outlet_a",
      "/elsewhere?resource=evidence&outletId=outlet_a",
      "?resource=evidence&outletId=outlet_b",
      "?resource=evidence&outletId=outlet_a&outletId=outlet_b",
    ];
    for (const readUrl of invalid) {
      await expect(attendanceEvidence(base, scope, readUrl, signal)).rejects.toThrow("Tautan bukti");
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
