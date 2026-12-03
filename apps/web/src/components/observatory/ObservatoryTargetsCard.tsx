import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { T } from "gt-react";
import { useState, type ReactNode } from "react";

import { appendComposerPrompt } from "./appendComposerPrompt";
import ObservatoryFramingCard from "./ObservatoryFramingCard";
import { ObservatoryTargetGrid } from "./ObservatoryTargetGrid";
import { imageTargetPrompt, type FieldSize, type TargetSummary } from "./observatoryTargets.logic";

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The block `t3_observatory_targets` hands the agent to put in its reply. */
const parseTargetsBlock = (
  code: string,
): { readonly fov: FieldSize | undefined; readonly targets: TargetSummary[] } | null => {
  try {
    const value: unknown = JSON.parse(code);
    if (typeof value !== "object" || value === null) return null;
    const { fov, targets } = value as { fov?: unknown; targets?: unknown };
    if (!Array.isArray(targets)) return null;
    const parsed = targets.flatMap((item: unknown): TargetSummary[] => {
      if (typeof item !== "object" || item === null) return [];
      const t = item as Record<string, unknown>;
      if (typeof t["id"] !== "string" || !isNumber(t["raDeg"]) || !isNumber(t["decDeg"])) return [];
      return [
        {
          id: t["id"],
          name: typeof t["name"] === "string" ? t["name"] : undefined,
          kind: (typeof t["kind"] === "string" ? t["kind"] : "nebula") as TargetSummary["kind"],
          raDeg: t["raDeg"],
          decDeg: t["decDeg"],
          sizeArcmin: isNumber(t["sizeArcmin"]) ? t["sizeArcmin"] : 0,
          altitudeDeg: isNumber(t["altitudeDeg"]) ? t["altitudeDeg"] : 0,
          hoursUp: isNumber(t["hoursUp"]) ? t["hoursUp"] : 0,
          fill: isNumber(t["fill"]) ? t["fill"] : undefined,
        },
      ];
    });
    const field =
      typeof fov === "object" && fov !== null
        ? (fov as { widthDeg?: unknown; heightDeg?: unknown })
        : undefined;
    return {
      fov:
        field && isNumber(field.widthDeg) && isNumber(field.heightDeg)
          ? { widthDeg: field.widthDeg, heightDeg: field.heightDeg }
          : undefined,
      targets: parsed,
    };
  } catch {
    return null;
  }
};

/**
 * Targets the agent found, as cards with sky previews. "Frame" opens the framing card for one;
 * "Image this" asks the agent to plan it.
 */
export default function ObservatoryTargetsCard({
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
  const [framing, setFraming] = useState<TargetSummary | null>(null);
  const block = parseTargetsBlock(code);
  // A streaming or malformed block shows as plain code until it parses.
  if (block === null) return fallback;

  const askToImage = (target: TargetSummary) =>
    appendComposerPrompt(threadRef, imageTargetPrompt(target));

  return (
    <div className="my-3 grid gap-2">
      <ObservatoryTargetGrid
        targets={block.targets}
        fov={block.fov}
        onFrame={setFraming}
        onImage={askToImage}
      />
      {framing === null ? (
        <p className="text-muted-foreground text-xs">
          <T>Frame a target to set its position angle, or ask to image it.</T>
        </p>
      ) : (
        <ObservatoryFramingCard
          key={framing.id}
          code={JSON.stringify({
            target: framing.name ?? framing.id,
            raDeg: framing.raDeg,
            decDeg: framing.decDeg,
          })}
          environmentId={environmentId}
          threadRef={threadRef}
          fallback={null}
        />
      )}
    </div>
  );
}
