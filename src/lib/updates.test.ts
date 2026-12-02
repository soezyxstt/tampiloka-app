import { describe, expect, it } from "vitest";
import { isNewerRelease } from "./updates";

describe("mobile store version ordering", () => {
  it("orders versions by numeric parts and rejects malformed manifests", () => {
    expect(isNewerRelease("1.10.0", "1.9.7")).toBe(true);
    expect(isNewerRelease("1.9.8", "1.10.0")).toBe(false);
    expect(isNewerRelease("0.3.0", "0.3.0")).toBe(false);
    expect(() => isNewerRelease("v2.0", "1.0.0")).toThrow();
    expect(() => isNewerRelease(undefined, "1.0.0")).toThrow();
  });
});
