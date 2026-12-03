import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState } from "react";

import { appendComposerPrompt } from "./appendComposerPrompt";
import type { Framing } from "./ObservatoryFraming";
import { ObservatoryFramingSection } from "./ObservatoryFramingSection";
import { ObservatoryTargetsSection } from "./ObservatoryTargetsSection";
import { imageTargetPrompt, type TargetSummary } from "./observatoryTargets.logic";

/** Targets up now above the framing wizard: "Frame" on a target opens the wizard on it. */
export function ObservatoryTargetPicker({
  environmentId,
  instanceId,
  activeThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly activeThreadId?: ThreadId | undefined;
}) {
  const [picked, setPicked] = useState<{ readonly key: number; readonly framing: Framing } | null>(
    null,
  );

  const frame = (target: TargetSummary) =>
    setPicked((current) => ({
      key: (current?.key ?? 0) + 1,
      framing: {
        targetName: target.name ?? target.id,
        raDeg: target.raDeg,
        decDeg: target.decDeg,
        positionAngleDeg: 0,
      },
    }));

  const askToImage = (target: TargetSummary) => {
    if (activeThreadId === undefined) return;
    appendComposerPrompt(scopeThreadRef(environmentId, activeThreadId), imageTargetPrompt(target));
  };

  return (
    <>
      <ObservatoryTargetsSection
        environmentId={environmentId}
        instanceId={instanceId}
        onFrame={frame}
        onImage={activeThreadId === undefined ? undefined : askToImage}
      />
      <ObservatoryFramingSection
        key={picked?.key ?? 0}
        environmentId={environmentId}
        instanceId={instanceId}
        activeThreadId={activeThreadId}
        initialFraming={picked?.framing}
      />
    </>
  );
}
