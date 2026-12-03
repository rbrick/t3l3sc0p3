import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { fieldOfView } from "@t3tools/observatory-core/framing";
import { T } from "gt-react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useObservatoryStatus } from "../../state/observatoryStatus";
import { Button } from "../ui/button";
import { ObservatoryFraming, type Framing } from "./ObservatoryFraming";

/** Agent-facing text, so it stays in English like the rest of the prompt it joins. */
export const framingPrompt = (framing: Framing, field: string | undefined) =>
  [
    `Framing${framing.targetName ? ` for ${framing.targetName}` : ""}:`,
    `RA ${framing.raDeg.toFixed(5)}°, Dec ${framing.decDeg.toFixed(5)}°,`,
    `position angle ${Math.round(framing.positionAngleDeg)}°`,
    field ? `(field ${field}).` : ".",
  ].join(" ");

/**
 * A framing wizard on its own, for the Telescope panel and the observatory page. Beside a chat,
 * the result can go straight into that chat's message box for the agent to build a sequence from.
 */
export function ObservatoryFramingSection({
  environmentId,
  instanceId,
  activeThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly activeThreadId?: ThreadId | undefined;
}) {
  const [framing, setFraming] = useState<Framing | null>(null);
  const load = useObservatoryStatus(environmentId, true, instanceId);
  const optics = load.type === "loaded" ? load.status.optics : undefined;

  const sendToChat = () => {
    if (framing === null || activeThreadId === undefined) return;
    const fov = optics ? fieldOfView(optics) : undefined;
    const target = scopeThreadRef(environmentId, activeThreadId);
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(target)?.prompt ?? "";
    const text = framingPrompt(
      framing,
      fov ? `${fov.widthDeg.toFixed(2)}° × ${fov.heightDeg.toFixed(2)}°` : undefined,
    );
    store.setPrompt(target, existing.trim() === "" ? text : `${existing.trimEnd()}\n\n${text}`);
  };

  return (
    <details className="rounded-lg border border-border/60 p-3">
      <summary className="cursor-pointer font-medium text-sm">
        <T>Frame a target</T>
      </summary>
      <div className="mt-2 grid gap-2">
        <ObservatoryFraming
          environmentId={environmentId}
          instanceId={instanceId}
          value={framing}
          onChange={setFraming}
        />
        {activeThreadId !== undefined && framing !== null ? (
          <Button size="sm" variant="outline" className="justify-self-start" onClick={sendToChat}>
            <MessageSquarePlusIcon className="size-3.5" />
            <T>Send to chat</T>
          </Button>
        ) : null}
      </div>
    </details>
  );
}
