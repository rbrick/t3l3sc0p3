import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect } from "react";
import { useRightPanelStore } from "../rightPanelStore";
import { refreshObservatoryStatus } from "../state/observatoryStatus";

// The last telescope tool call seen per thread; calls already there on first sight never open it.
const seenTelescopeCalls = new Map<string, string | null>();

export function resolveProactiveTelescopeOpen(
  seen: Map<string, string | null>,
  threadKey: string,
  enabled: boolean,
  latestCallId: string | null,
): boolean {
  const hasSeen = seen.has(threadKey);
  const previous = seen.get(threadKey) ?? null;
  seen.set(threadKey, latestCallId);
  return enabled && hasSeen && latestCallId !== null && latestCallId !== previous;
}

/** Opens the Telescope panel when a thread's agent makes a new observatory tool call. */
export function useProactiveTelescopePanel(
  threadRef: ScopedThreadRef | null,
  enabled: boolean,
  latestTelescopeCallId: string | null,
) {
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the telescope surface in the right panel store and refreshes rig status when the agent drives the rig
  useEffect(() => {
    if (threadRef === null || threadKey === null) return;
    const hasSeen = seenTelescopeCalls.has(threadKey);
    const previous = seenTelescopeCalls.get(threadKey) ?? null;
    const hasNewCall =
      hasSeen && latestTelescopeCallId !== null && latestTelescopeCallId !== previous;
    if (
      !resolveProactiveTelescopeOpen(seenTelescopeCalls, threadKey, enabled, latestTelescopeCallId)
    ) {
      if (hasNewCall) refreshObservatoryStatus(threadRef.environmentId);
      return;
    }
    refreshObservatoryStatus(threadRef.environmentId);
    const panels = useRightPanelStore.getState();
    panels.openProactive(
      threadRef,
      { id: "telescope", kind: "telescope" },
      panels.getUserActionRevision(threadRef),
    );
  }, [enabled, latestTelescopeCallId, threadKey, threadRef]);
}
