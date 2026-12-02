import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  getObservatoryProfiles,
  sendObservatorySequenceCommand,
} from "@t3tools/client-runtime/observatory/status";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ObservatorySequence,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  MessageSquarePlusIcon,
  PowerIcon,
  TelescopeIcon,
  VideoIcon,
  VideoOffIcon,
} from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { usePlanObservatorySession } from "../../hooks/usePlanObservatorySession";
import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import {
  refreshObservatoryStatus,
  resolveEnvironmentRigs,
  rigStatusTone,
  useObservatoryStatus,
  type RigStatusTone,
} from "../../state/observatoryStatus";
import { environmentSummaries, useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ObservatoryCameraPreview } from "./ObservatoryCameraPreview";
import { ObservatoryFramingSection } from "./ObservatoryFramingSection";
import { ObservatoryCameraServer } from "./ObservatoryCameraServer";
import { ObservatoryFrameHistory } from "./ObservatoryFrameHistory";
import { ObservatoryGuideGraph } from "./ObservatoryGuideGraph";
import { ObservatoryManualControls } from "./ObservatoryManualControls";
import { ObservatoryRigStatusView } from "./ObservatoryRigStatus";
import { ObservatorySequences } from "./ObservatorySequences";
import { upsertObservatorySequence } from "./observatorySequenceEditor.logic";

const Dot = ({ tone }: { readonly tone: RigStatusTone }) => (
  <span
    aria-hidden
    className={
      tone === "ok"
        ? "size-2 shrink-0 rounded-full bg-success"
        : tone === "warn"
          ? "size-2 shrink-0 rounded-full bg-warning"
          : tone === "danger"
            ? "size-2 shrink-0 rounded-full bg-destructive"
            : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
    }
  />
);

function RigCard({
  environmentId,
  instanceId,
  labelOverride,
  activeThreadId,
  inPanel = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly labelOverride?: string | undefined;
  readonly activeThreadId?: ThreadId | undefined;
  readonly inPanel?: boolean | undefined;
}) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const prepared = usePreparedConnection(environmentId);
  const canOperate = useEnvironmentsWithScope(
    [{ environmentId }],
    AuthOrchestrationOperateScope,
  ).has(environmentId);
  const canWrite = useEnvironmentsWithScope([{ environmentId }], AuthAccessWriteScope).has(
    environmentId,
  );
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const isConfigured =
    serverConfig === null ||
    serverConfig.settings.observatory.provider !== "none" ||
    instanceId !== undefined;
  const load = useObservatoryStatus(environmentId, isConfigured, instanceId);
  const planSession = usePlanObservatorySession();
  const [watching, setWatching] = useState(false);
  const [starting, setStarting] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }> | null>(null);
  const [expanded, setExpanded] = useState(false);

  const status = load.type === "loaded" ? load.status : null;
  const controllerThreadId = status?.controllerThreadId;
  const controllerShell = useThreadShell(
    controllerThreadId ? scopeThreadRef(environmentId, controllerThreadId) : null,
  );

  if (!inPanel && (!isConfigured || status?.control.state === "notConfigured")) return null;

  const label = labelOverride ?? presentation?.entry.target.label ?? environmentId;
  const control = status?.control;
  const chosen = status?.devices.filter((device) => device.connected || device.name !== "") ?? [];
  const disconnected = chosen.filter((device) => !device.connected);
  const running = status?.sequence?.running === true;
  const loadedSequenceName = status?.sequence?.loadedName;
  const sequences = serverConfig?.settings.observatory.sequences ?? [];

  const loadProfiles = () => {
    if (prepared._tag === "None" || profiles !== null) return;
    void runEnvironmentSpeech(getObservatoryProfiles(prepared.value, { instance: instanceId }))
      .then((result) => setProfiles(result.profiles))
      .catch(() => setProfiles([]));
  };

  const startNina = (profileId?: string) => {
    if (prepared._tag === "None") return;
    setStarting(true);
    setStartError(null);
    const connection = prepared.value;
    void runEnvironmentSpeech(
      sendObservatorySequenceCommand(
        connection,
        {
          action: "launch",
          ...(profileId === undefined ? {} : { profileId }),
        },
        { instance: instanceId },
      ),
    )
      .then((result) => {
        if (!result.ok) setStartError(result.detail);
        refreshObservatoryStatus(environmentId, instanceId, connection);
      })
      .catch(() => undefined)
      .finally(() => setStarting(false));
  };

  const handlePlanSession = () => {
    if (!canOperate || planning) return;
    setPlanning(true);
    void planSession(environmentId)
      .catch(() => undefined)
      .finally(() => setPlanning(false));
  };

  const releaseRig = () => {
    if (prepared._tag === "None" || releasing) return;
    setReleasing(true);
    const connection = prepared.value;
    void runEnvironmentSpeech(
      sendObservatorySequenceCommand(connection, { action: "release" }, { instance: instanceId }),
    )
      .then(() => refreshObservatoryStatus(environmentId, instanceId, connection))
      .catch(() => undefined)
      .finally(() => setReleasing(false));
  };

  const saveSequences = (nextSequences: ReadonlyArray<ObservatorySequence>) => {
    if (serverConfig === null || !canWrite) return;
    updateEnvironmentSettings({
      observatory: { ...serverConfig.settings.observatory, sequences: nextSequences },
    });
  };

  return (
    <article
      className={
        expanded && !inPanel
          ? "grid content-start gap-3 rounded-xl border border-border bg-card/60 p-4 md:col-span-2 xl:col-span-3"
          : "grid content-start gap-3 rounded-xl border border-border/60 bg-card/40 p-4"
      }
    >
      <header className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Dot tone={rigStatusTone(status)} />
          <h2 className="truncate font-medium text-sm">{label}</h2>
          <ChevronDownIcon
            className={
              expanded ? "size-4 rotate-180 text-muted-foreground" : "size-4 text-muted-foreground"
            }
          />
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {canOperate && isConfigured ? (
            <Button size="xs" variant="outline" disabled={planning} onClick={handlePlanSession}>
              <MessageSquarePlusIcon />
              <T>Plan a session</T>
            </Button>
          ) : null}
          {status?.pierCamera.state === "notConfigured" || status === null ? null : (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={watching ? gt("Stop pier camera") : gt("Watch pier camera")}
              onClick={() => setWatching(!watching)}
            >
              {watching ? <VideoOffIcon /> : <VideoIcon />}
            </Button>
          )}
        </div>
      </header>

      {controllerThreadId === undefined ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
          <span>
            {activeThreadId !== undefined && controllerThreadId === activeThreadId ? (
              <T>This chat is driving this rig.</T>
            ) : controllerShell?.title ? (
              <T>
                <Var>{controllerShell.title}</Var> is driving this rig.{" "}
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: controllerThreadId }}
                  className="underline"
                >
                  Open
                </Link>
              </T>
            ) : (
              <T>
                A chat is driving this rig.{" "}
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: controllerThreadId }}
                  className="underline"
                >
                  Open it
                </Link>
              </T>
            )}
          </span>
          {canOperate ? (
            <Button size="xs" variant="ghost-muted" disabled={releasing} onClick={releaseRig}>
              <T>Release control</T>
            </Button>
          ) : null}
        </div>
      )}

      {expanded ? (
        <ObservatoryCameraServer
          environmentId={environmentId}
          instanceId={instanceId}
          canOperate={canOperate}
        />
      ) : null}
      {!isConfigured || control?.state === "notConfigured" ? (
        <p className="text-muted-foreground text-sm">
          <T>
            No control software is set up. Set it up in{" "}
            <Link to="/settings/devices" className="underline">
              Settings › Devices › Telescope
            </Link>
            .
          </T>
        </p>
      ) : load.type === "loading" ? (
        <p className="text-muted-foreground text-sm">
          <T>Reading rig status…</T>
        </p>
      ) : control === undefined ? (
        <p className="text-muted-foreground text-sm">
          <T>This environment could not be reached.</T>
        </p>
      ) : control.state === "offline" ? (
        <div className="grid gap-2">
          <p className="text-muted-foreground text-sm">{startError ?? control.detail}</p>
          <span className="flex gap-1 justify-self-start">
            <Button
              size="sm"
              variant="outline"
              disabled={!canOperate || starting}
              onClick={() => startNina()}
            >
              <PowerIcon className="size-3.5" />
              {starting ? <T>Starting NINA…</T> : <T>Start NINA</T>}
            </Button>
            <Menu onOpenChange={(open) => open && loadProfiles()}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="outline"
                    disabled={!canOperate || starting}
                    aria-label={gt("Start NINA with a profile")}
                  />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start">
                {profiles === null ? (
                  <MenuItem disabled>
                    <T>Reading profiles…</T>
                  </MenuItem>
                ) : profiles.length === 0 ? (
                  <MenuItem disabled>
                    <T>No NINA profiles found</T>
                  </MenuItem>
                ) : (
                  profiles.map((profile) => (
                    <MenuItem key={profile.id} onClick={() => startNina(profile.id)}>
                      {profile.name}
                    </MenuItem>
                  ))
                )}
              </MenuPopup>
            </Menu>
          </span>
        </div>
      ) : control.state === "online" ? (
        <>
          <p className="text-sm">
            {running ? (
              <T>
                Running <Var>{status?.sequence?.runningPath.slice(1).join(" › ")}</Var>
              </T>
            ) : loadedSequenceName !== undefined ? (
              <span className="text-muted-foreground">
                <T>
                  Loaded <Var>{loadedSequenceName}</Var> · Idle
                </T>
              </span>
            ) : (
              <span className="text-muted-foreground">
                <T>Idle</T>
              </span>
            )}
          </p>
          <p className="text-muted-foreground text-xs">
            {disconnected.length === 0 ? (
              <T>
                All <Var>{chosen.length}</Var> devices connected
              </T>
            ) : (
              <T>
                Disconnected: <Var>{disconnected.map((device) => device.name).join(", ")}</Var>
              </T>
            )}
            {status?.safe === false ? (
              <span className="text-destructive">
                {" · "}
                <T>Unsafe</T>
              </span>
            ) : null}
          </p>
          {expanded ? null : (
            <ObservatoryGuideGraph environmentId={environmentId} instanceId={instanceId} compact />
          )}
          {status?.recentImages ? (
            <ObservatoryFrameHistory
              environmentId={environmentId}
              instanceId={instanceId}
              images={status.recentImages}
              imageQueue={status.imageQueue}
              onQueueProgress={() => refreshObservatoryStatus(environmentId, instanceId)}
            />
          ) : null}
        </>
      ) : null}

      {(inPanel || expanded) && isConfigured && control?.state !== "notConfigured" ? (
        <ObservatorySequences
          environmentId={environmentId}
          instanceId={instanceId}
          sequences={sequences}
          loadedSequenceName={loadedSequenceName}
          canOperate={canOperate}
          canEdit={canWrite && serverConfig !== null}
          availableFilters={status?.filters}
          onSave={(sequence, previousName) =>
            saveSequences(upsertObservatorySequence(sequences, sequence, previousName))
          }
          onDelete={(name) => saveSequences(sequences.filter((saved) => saved.name !== name))}
          controllerThreadId={controllerThreadId}
          activeThreadId={activeThreadId}
          onAfterCommand={() => refreshObservatoryStatus(environmentId, instanceId)}
        />
      ) : null}

      {(inPanel || expanded) && control?.state === "online" && status !== null ? (
        <ObservatoryManualControls
          environmentId={environmentId}
          instanceId={instanceId}
          status={status}
          canOperate={canOperate}
          controllerThreadId={controllerThreadId}
          activeThreadId={activeThreadId}
          onAfterCommand={() => refreshObservatoryStatus(environmentId, instanceId)}
        />
      ) : null}

      {watching ? (
        <ObservatoryCameraPreview environmentId={environmentId} instanceId={instanceId} />
      ) : null}
      {inPanel || expanded ? (
        <ObservatoryFramingSection
          environmentId={environmentId}
          instanceId={instanceId}
          activeThreadId={activeThreadId}
        />
      ) : null}
      {expanded && control?.state === "online" ? (
        <div className={inPanel ? "grid gap-3" : "grid gap-3 lg:grid-cols-2"}>
          <ObservatoryGuideGraph environmentId={environmentId} instanceId={instanceId} />
          <ObservatoryRigStatusView environmentId={environmentId} instanceId={instanceId} />
        </div>
      ) : null}
    </article>
  );
}

/** One rig's card on its own, for the Telescope panel beside a chat. */
export function ObservatoryRigPanel({
  environmentId,
  activeThreadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId?: ThreadId | undefined;
}) {
  const { presentation } = useEnvironmentPresentation(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const envLabel = presentation?.entry.target.label ?? environmentId;
  const rigs =
    serverConfig === null
      ? []
      : resolveEnvironmentRigs(environmentId, envLabel, serverConfig.settings.observatory);
  const activeRig = rigs.find((rig) => rig.key === selectedKey) ?? rigs[0];

  return (
    <div className="grid h-full content-start gap-2 overflow-y-auto p-3">
      {rigs.length > 1 ? (
        <div className="flex flex-wrap gap-1.5">
          {rigs.map((rig) => {
            const active = rig.key === activeRig?.key;
            return (
              <Button
                key={rig.key}
                size="xs"
                variant={active ? "secondary" : "outline"}
                onClick={() => setSelectedKey(rig.key)}
              >
                {rig.shortLabel}
              </Button>
            );
          })}
        </div>
      ) : null}
      <RigCard
        key={activeRig?.key ?? environmentId}
        environmentId={environmentId}
        instanceId={activeRig?.instanceId}
        labelOverride={rigs.length > 1 ? activeRig?.shortLabel : undefined}
        activeThreadId={activeThreadId}
        inPanel
      />
    </div>
  );
}

export function ObservatoryDashboard() {
  const environmentIds = useAtomValue(environmentSummaries.environmentIdsAtom);
  const configs = useServerConfigs();
  const rigs = environmentIds.flatMap((id) => {
    const config = configs.get(id);
    if (config === undefined) return [];
    return resolveEnvironmentRigs(id, config.environment.label, config.settings.observatory);
  });

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 overflow-y-auto p-4 sm:p-6">
      <header className="flex items-center gap-2">
        <TelescopeIcon className="size-5 text-muted-foreground" />
        <h1 className="font-semibold text-lg">
          <T>Observatory</T>
        </h1>
      </header>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rigs.map((rig) => (
          <RigCard
            key={rig.key}
            environmentId={rig.environmentId}
            instanceId={rig.instanceId}
            labelOverride={rig.label}
          />
        ))}
      </div>
      {rigs.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>
            No rigs yet. Set one up in{" "}
            <Link to="/settings/devices" className="underline">
              Settings › Devices › Telescope
            </Link>{" "}
            on each computer that runs a telescope.
          </T>
        </p>
      ) : null}
    </div>
  );
}
