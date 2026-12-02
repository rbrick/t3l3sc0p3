import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createFrameUrlCache,
  formatFrameTime,
  frameCacheKey,
  pickAdjacentFrameIndex,
  resolveFramePreviewState,
} from "./observatoryFrameHistory.logic";

const envId = EnvironmentId.make("environment:rig-1");

describe("observatoryFrameHistory logic", () => {
  it("builds unique cache keys including takenAt timestamp", () => {
    expect(frameCacheKey(envId, { index: 3, takenAt: "2026-12-01T20:00:00Z" })).toBe(
      "environment:rig-1:3:2026-12-01T20:00:00Z",
    );
  });

  it("evicts least recently used URLs and refreshes recency on get", () => {
    const cache = createFrameUrlCache(2);
    cache.set("k1", "url1");
    cache.set("k2", "url2");
    expect(cache.get("k1")).toBe("url1");
    cache.set("k3", "url3");

    expect(cache.has("k2")).toBe(false);
    expect(cache.get("k1")).toBe("url1");
    expect(cache.get("k3")).toBe("url3");

    cache.clear();
    expect(cache.has("k1")).toBe(false);
  });

  it("formats valid timestamps and returns empty string for empty or invalid input", () => {
    expect(formatFrameTime("")).toBe("");
    expect(formatFrameTime("not-a-date")).toBe("");
    const sample = new Date(2026, 11, 1, 8, 5, 3).toISOString();
    expect(formatFrameTime(sample)).toBe("08:05:03");
  });

  it("navigates older and newer frame indices on an oldest-first list", () => {
    const images = [{ index: 10 }, { index: 11 }, { index: 12 }];
    expect(pickAdjacentFrameIndex(images, 12, "newer")).toBeNull();
    expect(pickAdjacentFrameIndex(images, 12, "older")).toBe(11);
    expect(pickAdjacentFrameIndex(images, 11, "older")).toBe(10);
    expect(pickAdjacentFrameIndex(images, 11, "newer")).toBe(12);
    expect(pickAdjacentFrameIndex(images, 10, "older")).toBeNull();
    expect(pickAdjacentFrameIndex(images, 99, "older")).toBeNull();
  });

  it("resolves preview state preferring local cache readiness", () => {
    expect(resolveFramePreviewState("queued", true)).toBe("ready");
    expect(resolveFramePreviewState("processing", false)).toBe("processing");
    expect(resolveFramePreviewState(undefined, false)).toBe("idle");
  });
});
