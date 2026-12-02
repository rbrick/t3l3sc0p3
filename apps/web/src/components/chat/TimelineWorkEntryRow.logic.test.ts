import { ThreadId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineWorkEntry } from "./timelineRowContext";
import { workEntryIconName } from "./TimelineWorkEntryRow.logic";

const dynamicToolEntry = (toolName: string): TimelineWorkEntry =>
  ({
    id: "work-1",
    createdAt: "2026-12-01T10:00:00.000Z",
    label: toolName,
    tone: "tool",
    itemType: "dynamic_tool",
    toolTitle: toolName,
    structuredPayload: {
      type: "dynamic_tool",
      id: TurnItemId.make("item-1"),
      threadId: ThreadId.make("thread-1"),
      turnId: null,
      runId: null,
      attemptId: null,
      nodeId: null,
      ordinal: 1,
      toolName,
      status: "completed",
      title: toolName,
      detail: null,
      input: {},
      output: {},
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
  }) as unknown as TimelineWorkEntry;

describe("workEntryIconName", () => {
  it("uses the telescope icon for observatory dynamic tools", () => {
    expect(workEntryIconName(dynamicToolEntry("t3_observatory_status"))).toBe("telescope");
    expect(workEntryIconName(dynamicToolEntry("mcp__t3-code__t3_observatory_sequence_load"))).toBe(
      "telescope",
    );
  });

  it("keeps non-observatory tools on their existing icons", () => {
    expect(workEntryIconName(dynamicToolEntry("custom_other_tool"))).toBe("wrench");
    expect(workEntryIconName(dynamicToolEntry("preview_open"))).toBe("browser");
  });
});
