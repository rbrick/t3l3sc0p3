import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, TelescopeIcon } from "lucide-react";
import { useState } from "react";

import { resolveEnvironmentRigs } from "../../state/observatoryStatus";
import { serverEnvironment } from "../../state/server";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { appendComposerPrompt } from "./appendComposerPrompt";
import ObservatoryFramingCard from "./ObservatoryFramingCard";
import { ObservatoryTargetBrowser, useObservatoryTargets } from "./ObservatoryTargetsSection";
import { imageTargetPrompt, type TargetSummary } from "./observatoryTargets.logic";

/**
 * A composer button that opens the target picker without asking the agent: pick what is up now,
 * frame it, and the choice lands in the message box. Only on environments with a rig.
 */
export function ObservatoryComposerTargets({
  environmentId,
  threadRef,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const rig =
    config === null
      ? undefined
      : resolveEnvironmentRigs(environmentId, "", config.settings.observatory)[0];
  const targets = useObservatoryTargets(environmentId, rig?.instanceId);
  const [open, setOpen] = useState(false);
  const [framing, setFraming] = useState<TargetSummary | null>(null);
  if (rig === undefined) return null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) targets.open();
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button type="button" variant="ghost" size="icon-sm" aria-label={gt`Pick a target`} />
            }
          />
        }
        label={<T>Pick a target</T>}
      >
        <TelescopeIcon />
      </SharedTooltipTrigger>
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="start"
        className="max-h-[70vh] w-[min(42rem,calc(100vw-2rem))] overflow-y-auto"
      >
        {framing === null ? (
          <ObservatoryTargetBrowser
            targets={targets}
            onFrame={setFraming}
            onImage={(target) => {
              appendComposerPrompt(threadRef, imageTargetPrompt(target));
              setOpen(false);
            }}
          />
        ) : (
          <div className="grid gap-1">
            <Button
              size="xs"
              variant="ghost-muted"
              className="justify-self-start"
              onClick={() => setFraming(null)}
            >
              <ArrowLeftIcon className="size-3" />
              <T>All targets</T>
            </Button>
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
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}
