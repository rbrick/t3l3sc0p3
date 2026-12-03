import { describe, expect, it } from "vite-plus/test";

import { resolveProactiveTelescopeOpen } from "./useProactiveTelescopePanel";

describe("resolveProactiveTelescopeOpen", () => {
  it("never opens on first sight of an existing call, then opens on new calls when enabled", () => {
    const seen = new Map<string, string | null>();

    expect(resolveProactiveTelescopeOpen(seen, "env:thread-1", true, "call-1")).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-1", true, "call-1")).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-1", true, "call-2")).toBe(true);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-1", true, "call-2")).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-1", true, "call-3")).toBe(true);
  });

  it("does not open when disabled, even when a new call arrives", () => {
    const seen = new Map<string, string | null>();

    expect(resolveProactiveTelescopeOpen(seen, "env:thread-2", false, null)).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-2", false, "call-1")).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-2", true, "call-1")).toBe(false);
    expect(resolveProactiveTelescopeOpen(seen, "env:thread-2", true, "call-2")).toBe(true);
  });
});
