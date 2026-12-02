import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  getObservatoryProfiles,
  sendObservatorySequenceCommand,
} from "@t3tools/client-runtime/observatory/status";
import { AuthOrchestrationOperateScope, type ObservatoryStatus } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { useAppForeground } from "../../lib/appState";
import {
  runMobileObservatoryEffect,
  useMobileObservatoryRigs,
  useMobileObservatoryStatus,
} from "../../state/observatoryStatus";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { MobileFrameHistory } from "./MobileFrameHistory";
import { MobileGuideGraph } from "./MobileGuideGraph";
import { MobileManualControls } from "./MobileManualControls";
import { MobileObservatorySequences } from "./MobileObservatorySequences";
import { MobilePierCameraPreview } from "./MobilePierCameraPreview";

const GREEN_DOT = "#22c55e";
const AMBER_DOT = "#f59e0b";
const RED_DOT = "#ef4444";
const GRAY_DOT = "#71717a";

function statusDotColor(status: ObservatoryStatus | null, error: string | null): string {
  if (error !== null) return RED_DOT;
  if (status === null || status.control.state === "notConfigured") return GRAY_DOT;
  if (status.control.state === "offline") return AMBER_DOT;
  if (status.safe === false) return RED_DOT;
  return GREEN_DOT;
}

export function ObservatoryRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const isForeground = useAppForeground();
  const active = isFocused && isForeground;

  const rigs = useMobileObservatoryRigs();
  const [selectedRigKey, setSelectedRigKey] = useState<string | null>(null);
  const selectedRig =
    (selectedRigKey !== null ? rigs.find((rig) => rig.key === selectedRigKey) : undefined) ??
    rigs[0] ??
    null;

  const prepared = usePreparedConnection(selectedRig?.environmentId ?? null);
  const canOperate = useEnvironmentScope(
    selectedRig?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const serverConfig = useAtomValue(
    serverEnvironment.configValueAtom(
      selectedRig?.environmentId ?? ("" as NonNullable<typeof selectedRig>["environmentId"]),
    ),
  );

  const { status, loading, refreshing, error, refresh } = useMobileObservatoryStatus(
    selectedRig?.environmentId ?? null,
    selectedRig?.instanceId,
    selectedRig !== null,
  );

  const [startingNina, setStartingNina] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [profileSheetOpen, setProfileSheetOpen] = useState(false);
  const [profiles, setProfiles] = useState<ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }> | null>(null);

  const startNina = (profileId?: string) => {
    if (prepared._tag === "None" || startingNina) return;
    setStartingNina(true);
    setStartError(null);
    setProfileSheetOpen(false);
    void runMobileObservatoryEffect(
      sendObservatorySequenceCommand(
        prepared.value,
        {
          action: "launch",
          ...(profileId === undefined ? {} : { profileId }),
        },
        { instance: selectedRig?.instanceId },
      ),
    )
      .then((result) => {
        if (!result.ok) setStartError(result.detail);
        refresh();
      })
      .catch((cause) => {
        setStartError(errorDisplayMessage(cause) ?? String(cause));
      })
      .finally(() => {
        setStartingNina(false);
      });
  };

  const openProfileSheet = () => {
    setProfileSheetOpen(true);
    if (prepared._tag === "None") {
      setProfiles([]);
      return;
    }
    setProfiles(null);
    void runMobileObservatoryEffect(
      getObservatoryProfiles(prepared.value, { instance: selectedRig?.instanceId }),
    )
      .then((result) => setProfiles(result.profiles))
      .catch(() => setProfiles([]));
  };

  const releaseRig = () => {
    if (prepared._tag === "None" || releasing) return;
    setReleasing(true);
    void runMobileObservatoryEffect(
      sendObservatorySequenceCommand(
        prepared.value,
        { action: "release" },
        { instance: selectedRig?.instanceId },
      ),
    )
      .then(() => refresh())
      .finally(() => setReleasing(false));
  };

  const sequences = selectedRig ? (serverConfig?.settings.observatory.sequences ?? []) : [];
  const chosenDevices =
    status?.devices.filter((device) => device.connected || device.name !== "") ?? [];
  const disconnectedDevices = chosenDevices.filter((device) => !device.connected);

  return (
    <SettingsScreen title={gt("Observatory")}>
      {selectedRig === null ? (
        <View className="flex-1 justify-center px-5 pb-10">
          <EmptyState
            title={gt("No telescope rigs configured")}
            detail={gt(
              "Configure NINA or add a remote rig server on one of your connected environments in T3 Code Desktop or Web Settings.",
            )}
          />
        </View>
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
          contentContainerClassName="gap-4 px-5 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 24 }}
        >
          {rigs.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2"
            >
              {rigs.map((rig) => (
                <Chip
                  key={rig.key}
                  label={rig.shortLabel}
                  icon={rig.kind === "remote" ? "server.rack" : "target"}
                  selected={rig.key === selectedRig.key}
                  onPress={() => {
                    setStartError(null);
                    setSelectedRigKey(rig.key);
                  }}
                />
              ))}
            </ScrollView>
          ) : null}

          <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 flex-row items-center gap-2">
                <View
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: statusDotColor(status, error) }}
                />
                <AppText
                  textRole="headline"
                  className="min-w-0 flex-1 font-t3-semibold text-foreground"
                  numberOfLines={1}
                >
                  {selectedRig.label}
                </AppText>
              </View>
              {status?.safe !== undefined ? (
                <View
                  className={
                    status.safe
                      ? "rounded-full bg-subtle px-2.5 py-1"
                      : "rounded-full bg-danger px-2.5 py-1"
                  }
                >
                  <AppText
                    textRole="caption"
                    className={
                      status.safe
                        ? "font-t3-semibold text-foreground"
                        : "font-t3-semibold text-danger-foreground"
                    }
                  >
                    {status.safe ? gt("Safe") : gt("Unsafe")}
                  </AppText>
                </View>
              ) : null}
            </View>

            {loading && status === null ? (
              <View className="flex-row items-center gap-2">
                <AppActivityIndicator />
                <AppText textRole="footnote" className="text-foreground-muted">
                  <T>Reading rig status…</T>
                </AppText>
              </View>
            ) : error !== null && status === null ? (
              <AppText textRole="footnote" className="text-danger-foreground">
                {error}
              </AppText>
            ) : status === null ? null : status.control.state === "notConfigured" ? (
              <AppText textRole="footnote" className="text-foreground-muted">
                <T>No observatory control software is configured on this rig.</T>
              </AppText>
            ) : status.control.state === "offline" ? (
              <View className="gap-3">
                <AppText textRole="footnote" className="text-foreground-muted">
                  {startError ?? status.control.detail}
                </AppText>
                {canOperate ? (
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      size="compact"
                      tone="primary"
                      icon="play"
                      loading={startingNina}
                      disabled={startingNina}
                      label={startingNina ? gt("Starting NINA…") : gt("Start NINA")}
                      onPress={() => startNina()}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      icon="chevron.down"
                      disabled={startingNina}
                      label={gt("With profile")}
                      onPress={openProfileSheet}
                    />
                  </View>
                ) : null}
              </View>
            ) : (
              <View className="gap-1.5">
                <AppText textRole="footnote" className="text-foreground">
                  {status.sequence?.running ? (
                    <T>
                      Running <Var>{status.sequence.runningPath.slice(1).join(" › ")}</Var>
                    </T>
                  ) : status.sequence?.loadedName ? (
                    <T>
                      Loaded <Var>{status.sequence.loadedName}</Var> · Idle
                    </T>
                  ) : (
                    <T>Idle</T>
                  )}
                </AppText>
                <AppText textRole="caption" className="text-foreground-muted">
                  {disconnectedDevices.length === 0 ? (
                    <T>
                      All <Var>{chosenDevices.length}</Var> devices connected
                    </T>
                  ) : (
                    <T>
                      Disconnected: <Var>{disconnectedDevices.map((d) => d.name).join(", ")}</Var>
                    </T>
                  )}
                </AppText>
              </View>
            )}

            {status?.controllerThreadId !== undefined ? (
              <View className="flex-row flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-border bg-warning px-3 py-2">
                <AppText
                  textRole="caption"
                  className="flex-1 font-t3-medium text-warning-foreground"
                >
                  <T>A chat session is driving this rig.</T>
                </AppText>
                {canOperate ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    loading={releasing}
                    disabled={releasing}
                    label={gt("Release control")}
                    onPress={releaseRig}
                  />
                ) : null}
              </View>
            ) : null}
          </View>

          {status !== null && status.pierCamera.state !== "notConfigured" ? (
            <MobilePierCameraPreview
              key={`camera:${selectedRig.key}`}
              environmentId={selectedRig.environmentId}
              instanceId={selectedRig.instanceId}
              pierCamera={status.pierCamera}
              canOperate={canOperate}
              active={active}
              onRefreshStatus={refresh}
            />
          ) : null}

          {status?.control.state === "online" &&
          status.recentImages !== undefined &&
          status.recentImages.length > 0 ? (
            <MobileFrameHistory
              key={`frames:${selectedRig.key}`}
              environmentId={selectedRig.environmentId}
              instanceId={selectedRig.instanceId}
              images={status.recentImages}
              active={active}
            />
          ) : null}

          {status?.control.state === "online" ? (
            <MobileGuideGraph
              key={`guiding:${selectedRig.key}`}
              environmentId={selectedRig.environmentId}
              instanceId={selectedRig.instanceId}
              active={active}
            />
          ) : null}

          {status?.control.state === "online" || sequences.length > 0 ? (
            <MobileObservatorySequences
              key={`seq:${selectedRig.key}`}
              environmentId={selectedRig.environmentId}
              instanceId={selectedRig.instanceId}
              sequences={sequences}
              loadedSequenceName={status?.sequence?.loadedName}
              running={status?.sequence?.running === true}
              online={status?.control.state === "online"}
              canOperate={canOperate}
              controllerThreadId={status?.controllerThreadId}
              onAfterCommand={refresh}
            />
          ) : null}

          {status?.control.state === "online" ? (
            <MobileManualControls
              key={`controls:${selectedRig.key}`}
              environmentId={selectedRig.environmentId}
              instanceId={selectedRig.instanceId}
              status={status}
              canOperate={canOperate}
              controllerThreadId={status.controllerThreadId}
              onAfterCommand={refresh}
            />
          ) : null}
        </ScreenScrollView>
      )}

      {profileSheetOpen ? (
        <Sheet title={gt("Choose NINA profile")} onClose={() => setProfileSheetOpen(false)}>
          <ScreenScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-2 px-5 pt-2 pb-8"
          >
            {profiles === null ? (
              <View className="flex-row items-center gap-2 py-4">
                <AppActivityIndicator />
                <AppText textRole="footnote" className="text-foreground-muted">
                  <T>Reading profiles…</T>
                </AppText>
              </View>
            ) : profiles.length === 0 ? (
              <AppText textRole="footnote" className="py-4 text-foreground-muted">
                <T>No NINA profiles found on this host.</T>
              </AppText>
            ) : (
              profiles.map((profile) => (
                <ListActionRow
                  key={profile.id}
                  icon="play"
                  label={profile.name}
                  onPress={() => startNina(profile.id)}
                />
              ))
            )}
          </ScreenScrollView>
        </Sheet>
      ) : null}
    </SettingsScreen>
  );
}
