import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { TelescopeIcon } from "lucide-react";

import { rigStatusTone, useObservatoryStatus } from "../../state/observatoryStatus";
import { useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Rig pill shown in the chat header when the current thread drives or uses a telescope rig. */
export function ChatHeaderRigIndicator({
  environmentId,
  threadId,
  hasTelescopeActivity = false,
  onOpenTelescopePanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hasTelescopeActivity?: boolean | undefined;
  readonly onOpenTelescopePanel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const isRig = serverConfig !== null && serverConfig.settings.observatory.provider !== "none";
  const load = useObservatoryStatus(environmentId, isRig);
  const { presentation } = useEnvironmentPresentation(environmentId);

  const status = load.type === "loaded" ? load.status : null;
  const isDriving = status?.controllerThreadId === threadId;
  if (!isRig) return null;

  const label = presentation?.entry.target.label ?? environmentId;
  const tone = rigStatusTone(status);
  const tooltip = isDriving
    ? gt("Driving {rig} · Open Telescope panel", { rig: label })
    : status?.controllerThreadId !== undefined
      ? gt("{rig} · Driven by another chat · Open Telescope panel", { rig: label })
      : gt("{rig} · Open Telescope panel", { rig: label });

  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant={isDriving || hasTelescopeActivity ? "secondary" : "ghost-muted"}
          aria-label={tooltip}
          disabled={onOpenTelescopePanel === undefined}
          onClick={onOpenTelescopePanel}
        />
      }
      label={tooltip}
    >
      <span
        aria-hidden
        className={
          tone === "ok"
            ? "size-1.5 shrink-0 rounded-full bg-success"
            : tone === "warn"
              ? "size-1.5 shrink-0 rounded-full bg-warning"
              : tone === "danger"
                ? "size-1.5 shrink-0 rounded-full bg-destructive"
                : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
        }
      />
      <TelescopeIcon />
      <span className="max-w-28 truncate">{label}</span>
    </SharedTooltipTrigger>
  );
}
