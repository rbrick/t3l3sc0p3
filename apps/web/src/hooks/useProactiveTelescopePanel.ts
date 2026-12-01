import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect } from "react";
import { useRightPanelStore } from "../rightPanelStore";

// The last telescope tool call seen per thread; calls already there on first sight never open it.
const seenTelescopeCalls = new Map<string, string | null>();

/** Opens the Telescope panel when a thread's agent makes a new observatory tool call. */
export function useProactiveTelescopePanel(
  threadRef: ScopedThreadRef | null,
  enabled: boolean,
  latestTelescopeCallId: string | null,
) {
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the telescope surface in the right panel store when the agent starts driving the rig
  useEffect(() => {
    if (threadRef === null || threadKey === null) return;
    const seen = seenTelescopeCalls.has(threadKey);
    const previous = seenTelescopeCalls.get(threadKey) ?? null;
    seenTelescopeCalls.set(threadKey, latestTelescopeCallId);
    if (!enabled || !seen || latestTelescopeCallId === null || latestTelescopeCallId === previous)
      return;
    const panels = useRightPanelStore.getState();
    panels.openProactive(
      threadRef,
      { id: "telescope", kind: "telescope" },
      panels.getUserActionRevision(threadRef),
    );
  }, [enabled, latestTelescopeCallId, threadKey, threadRef]);
}
