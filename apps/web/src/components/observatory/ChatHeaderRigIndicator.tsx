import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { TelescopeIcon } from "lucide-react";

import {
  resolveEnvironmentRigs,
  rigStatusTone,
  useObservatoryStatus,
} from "../../state/observatoryStatus";
import { useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function ChatHeaderRigPill({
  environmentId,
  instanceId,
  label,
  threadId,
  hasTelescopeActivity,
  onOpenTelescopePanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly label: string;
  readonly threadId: ThreadId;
  readonly hasTelescopeActivity: boolean;
  readonly onOpenTelescopePanel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const load = useObservatoryStatus(environmentId, true, instanceId);
  const status = load.type === "loaded" ? load.status : null;
  const isDriving = status?.controllerThreadId === threadId;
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

/** Rig pill(s) shown in the chat header when the current thread drives or uses a telescope rig. */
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
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { presentation } = useEnvironmentPresentation(environmentId);
  if (serverConfig === null) return null;

  const envLabel = presentation?.entry.target.label ?? environmentId;
  const rigs = resolveEnvironmentRigs(environmentId, envLabel, serverConfig.settings.observatory);
  if (rigs.length === 0) return null;

  return (
    <>
      {rigs.map((rig) => (
        <ChatHeaderRigPill
          key={rig.key}
          environmentId={environmentId}
          instanceId={rig.instanceId}
          label={rig.shortLabel}
          threadId={threadId}
          hasTelescopeActivity={hasTelescopeActivity}
          onOpenTelescopePanel={onOpenTelescopePanel}
        />
      ))}
    </>
  );
}
