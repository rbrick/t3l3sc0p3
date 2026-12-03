import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { fieldOfView } from "@t3tools/observatory-core/framing";
import { T } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useObservatoryStatus } from "../../state/observatoryStatus";
import { Button } from "../ui/button";
import { ObservatoryFraming, type Framing } from "./ObservatoryFraming";
import { framingPrompt } from "./ObservatoryFramingSection";

/** The block `t3_observatory_frame` hands the agent to put in its reply. */
const parseFrameBlock = (code: string): Framing | null => {
  try {
    const value: unknown = JSON.parse(code);
    if (typeof value !== "object" || value === null) return null;
    const { target, raDeg, decDeg, positionAngleDeg } = value as Record<string, unknown>;
    if (typeof raDeg !== "number" || typeof decDeg !== "number") return null;
    return {
      ...(typeof target === "string" ? { targetName: target } : {}),
      raDeg,
      decDeg,
      positionAngleDeg: typeof positionAngleDeg === "number" ? positionAngleDeg : 0,
    };
  } catch {
    return null;
  }
};

/**
 * A framing card in the agent's reply: the user drags and rotates the rig's field of view, then
 * "Use this framing" puts the result in the message box as their answer.
 */
export default function ObservatoryFramingCard({
  code,
  environmentId,
  threadRef,
  fallback,
}: {
  readonly code: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly fallback: ReactNode;
}) {
  const initial = parseFrameBlock(code);
  const [framing, setFraming] = useState<Framing | null>(initial);
  const [used, setUsed] = useState(false);
  const load = useObservatoryStatus(environmentId, true);
  const optics = load.type === "loaded" ? load.status.optics : undefined;

  // A streaming or malformed block shows as plain code until it parses.
  if (initial === null) return fallback;

  const applyFraming = () => {
    if (framing === null) return;
    const fov = optics ? fieldOfView(optics) : undefined;
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(threadRef)?.prompt ?? "";
    const body = framingPrompt(
      framing,
      fov ? `${fov.widthDeg.toFixed(2)}° × ${fov.heightDeg.toFixed(2)}°` : undefined,
    );
    // "Framing for M42: ..." becomes "Use this framing for M42: ...".
    const text = `Use this ${body.charAt(0).toLowerCase()}${body.slice(1)}`;
    store.setPrompt(threadRef, existing.trim() === "" ? text : `${existing.trimEnd()}\n\n${text}`);
    setUsed(true);
  };

  return (
    <div className="my-3 grid max-w-xl gap-2 rounded-xl border border-border/60 bg-card/40 p-3">
      <ObservatoryFraming
        environmentId={environmentId}
        value={framing}
        onChange={(next) => {
          setFraming(next);
          setUsed(false);
        }}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={applyFraming}>
          <T>Use this framing</T>
        </Button>
        {used ? (
          <span className="flex items-center gap-1 text-muted-foreground text-xs">
            <CheckIcon className="size-3.5" />
            <T>Added to your message. Send it to continue.</T>
          </span>
        ) : null}
      </div>
    </div>
  );
}
