import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createFrameUrlCache,
  decodeReadyHistoryFrames,
  encodeReadyHistoryFrames,
  formatFrameDetails,
  formatFramePrimaryLabel,
  formatFrameSecondaryDetails,
  formatFrameTime,
  frameCacheKey,
  pickAdjacentFrameIndex,
  resolveFramePreviewState,
} from "./observatoryFrameHistory.logic";

const envId = EnvironmentId.make("environment:rig-1");

describe("observatoryFrameHistory logic", () => {
  it("builds unique cache keys including takenAt timestamp and optional instance id", () => {
    expect(frameCacheKey(envId, { index: 3, takenAt: "2026-12-01T20:00:00Z" })).toBe(
      "environment:rig-1:3:2026-12-01T20:00:00Z",
    );
    expect(frameCacheKey(envId, { index: 3, takenAt: "2026-12-01T20:00:00Z" }, "deep")).toBe(
      "environment:rig-1:deep:3:2026-12-01T20:00:00Z",
    );
  });

  it("evicts least recently used URLs and preserves eviction order on peek", () => {
    const cache = createFrameUrlCache(2);
    cache.set("k1", "url1");
    cache.set("k2", "url2");
    expect(cache.peek("k1")).toBe("url1");
    cache.set("k3", "url3");

    expect(cache.has("k1")).toBe(false);
    expect(cache.peek("k2")).toBe("url2");
    expect(cache.peek("k3")).toBe("url3");

    expect(cache.get("k2")).toBe("url2");
    cache.set("k4", "url4");
    expect(cache.has("k3")).toBe(false);
    expect(cache.has("k2")).toBe(true);

    cache.clear();
    expect(cache.has("k2")).toBe(false);
  });

  it("omits invalid NINA metric sentinels while formatting valid HFR and star counts", () => {
    expect(
      formatFrameDetails({
        targetName: "Snapshot",
        filter: "L",
        exposureSec: 1,
        hfr: 0,
        stars: -1,
      }),
    ).toEqual(["Snapshot", "L", "1 s"]);

    expect(
      formatFrameDetails({
        targetName: "M42",
        filter: "Ha",
        exposureSec: 300,
        hfr: 2.345,
        stars: 0,
      }),
    ).toEqual(["M42", "Ha", "300 s", "HFR 2.35", "★ 0"]);

    expect(formatFramePrimaryLabel({ filter: "", exposureSec: 5 })).toBe("5 s");
    expect(formatFramePrimaryLabel({ filter: "Ha", exposureSec: 300 })).toBe("Ha · 300 s");
    expect(
      formatFrameSecondaryDetails({
        targetName: "Snapshot",
        exposureSec: 1,
        hfr: -1,
        stars: -1,
      }),
    ).toBe("Snapshot");
    expect(
      formatFrameSecondaryDetails({
        targetName: "M42",
        exposureSec: 300,
        hfr: 1.9,
        stars: 42,
      }),
    ).toBe("M42 · HFR 1.90 · ★ 42");
  });

  it("encodes and decodes ready history frames newest-first", () => {
    const encoded = encodeReadyHistoryFrames(envId, [
      { index: 1, takenAt: "2026-12-01T20:00:00Z", previewState: "idle" },
      { index: 2, takenAt: "2026-12-01T20:01:00Z", previewState: "ready" },
      { index: 3, takenAt: "2026-12-01T20:02:00Z", previewState: "queued" },
      { index: 4, takenAt: "2026-12-01T20:03:00Z", previewState: "ready" },
    ]);

    expect(decodeReadyHistoryFrames(encoded)).toEqual([
      { index: 4, key: "environment:rig-1:4:2026-12-01T20:03:00Z" },
      { index: 2, key: "environment:rig-1:2:2026-12-01T20:01:00Z" },
    ]);
    expect(decodeReadyHistoryFrames("")).toEqual([]);
    expect(decodeReadyHistoryFrames("bad\nNaN\tkey\n5\t\n6\tok")).toEqual([
      { index: 6, key: "ok" },
    ]);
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
