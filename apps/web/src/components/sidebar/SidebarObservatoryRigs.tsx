import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { TelescopeIcon } from "lucide-react";
import { memo } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useServerConfigs } from "../../state/entities";
import {
  resolveEnvironmentRigs,
  rigShortStatus,
  rigStatusTone,
  useObservatoryStatus,
} from "../../state/observatoryStatus";
import { environmentPresentations } from "../../state/presentation";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

function SidebarObservatoryRigRow({
  environmentId,
  instanceId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly label: string;
}) {
  const messages = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const load = useObservatoryStatus(environmentId, true, instanceId);
  const status = load.type === "loaded" ? load.status : null;
  const tone = rigStatusTone(status);
  const shortStatus = rigShortStatus(status, messages);
  const controllerThreadId = status?.controllerThreadId;

  const handleClick = () => {
    if (isMobile) setOpenMobile(false);
    if (controllerThreadId !== undefined) {
      useRightPanelStore
        .getState()
        .open(scopeThreadRef(environmentId, controllerThreadId), "telescope");
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: controllerThreadId },
      });
      return;
    }
    void navigate({ to: "/observatory" });
  };

  return (
    <SidebarMenuItem>
      <SidebarMenuButton size="sm" tooltip={`${label} · ${shortStatus}`} onClick={handleClick}>
        <TelescopeIcon />
        <span className="truncate font-medium">{label}</span>
        <span className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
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
          <span className="truncate">{shortStatus}</span>
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Compact status links in the sidebar footer for each connected telescope rig. */
export const SidebarObservatoryRigs = memo(function SidebarObservatoryRigs() {
  const configs = useServerConfigs();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const rigs = [...configs].flatMap(([environmentId, config]) => {
    const connected = presentations.get(environmentId)?.connection.phase === "connected";
    if (!connected) return [];
    return resolveEnvironmentRigs(
      environmentId,
      config.environment.label,
      config.settings.observatory,
    );
  });

  if (rigs.length === 0) return null;

  return (
    <SidebarMenu>
      {rigs.map((rig) => (
        <SidebarObservatoryRigRow
          key={rig.key}
          environmentId={rig.environmentId}
          instanceId={rig.instanceId}
          label={rig.label}
        />
      ))}
    </SidebarMenu>
  );
});
