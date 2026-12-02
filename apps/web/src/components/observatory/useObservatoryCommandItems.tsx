import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { TelescopeIcon } from "lucide-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useServerConfigs } from "../../state/entities";
import { peekObservatoryStatus, resolveEnvironmentRigs } from "../../state/observatoryStatus";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../CommandPalette.logic";
import { useEnvironmentLookups } from "../CommandPaletteLookups";

/**
 * The command palette's telescope entries, kept here so CommandPalette.tsx only mounts them:
 * open the Telescope panel beside a thread, the observatory page, and each rig.
 */
export function useObservatoryCommandItems() {
  const gt = useGT();
  const navigate = useNavigate();
  const serverConfigs = useServerConfigs();
  const { environmentLabelById } = useEnvironmentLookups();

  const threadItems = (threadRef: ScopedThreadRef): CommandPaletteActionItem[] => [
    {
      kind: "action",
      value: "action:open-telescope-panel",
      searchTerms: ["telescope", "observatory", "rig", "panel", "nina", "camera", "sequence"],
      title: gt`Open telescope panel`,
      icon: <TelescopeIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "telescope");
      },
    },
  ];

  const globalItems: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:observatory",
      searchTerms: ["observatory", "telescope", "rig", "rigs", "nina", "astro", "sky", "imaging"],
      title: gt`Open observatory`,
      icon: <TelescopeIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/observatory" });
      },
    },
  ];
  for (const [environmentId, config] of serverConfigs) {
    const envLabel = environmentLabelById.get(environmentId) ?? config.environment.label;
    for (const rig of resolveEnvironmentRigs(
      environmentId,
      envLabel,
      config.settings.observatory,
    )) {
      globalItems.push({
        kind: "action",
        value: `action:observatory-rig:${rig.key}`,
        searchTerms: ["go to rig", "rig", "telescope", "observatory", rig.label],
        title: gt`Go to rig: ${{ rig: rig.label }}`,
        icon: <TelescopeIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          const controllerThreadId = peekObservatoryStatus(
            environmentId,
            rig.instanceId,
          )?.controllerThreadId;
          if (controllerThreadId !== undefined) {
            useRightPanelStore
              .getState()
              .open(scopeThreadRef(environmentId, controllerThreadId), "telescope");
            await navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: controllerThreadId },
            });
            return;
          }
          await navigate({ to: "/observatory" });
        },
      });
    }
  }

  return { threadItems, globalItems };
}
