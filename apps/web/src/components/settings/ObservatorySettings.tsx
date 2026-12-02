import { useState } from "react";
import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import {
  detectObservatoryProvider,
  getObservatoryProfiles,
  getObservatoryStatus,
} from "@t3tools/client-runtime/observatory/status";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  encodeRemoteRigTarget,
  type ObservatoryNinaInstance,
  type ObservatoryRemoteRig,
  type ObservatorySettings as Settings,
} from "@t3tools/contracts";

import {
  refreshObservatoryStatus,
  resolveEnvironmentRigs,
  useObservatoryStatus,
} from "../../state/observatoryStatus";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useEnvironmentsWithScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { ObservatoryCameraServer } from "../observatory/ObservatoryCameraServer";
import { ObservatoryManualControls } from "../observatory/ObservatoryManualControls";
import { ObservatoryUsbCameraSetup } from "../observatory/ObservatoryUsbCameraSetup";
import { ObservatoryRigStatusView } from "../observatory/ObservatoryRigStatus";
import { ObservatorySequences } from "../observatory/ObservatorySequences";
import { upsertObservatorySequence } from "../observatory/observatorySequenceEditor.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import {
  appendNinaInstance,
  isPierCameraUrl,
  isRemoteRigUrl,
  nextRemoteRigId,
  parseApiPort,
  upsertRemoteRig,
} from "./observatorySettings.logic";

/** Saves on blur, like the other text settings; a value that does not validate is kept unsaved. */
function TextSetting({
  value,
  label,
  placeholder,
  disabled,
  isValid,
  onCommit,
}: {
  readonly value: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly disabled: boolean;
  readonly isValid: (text: string) => boolean;
  readonly onCommit: (text: string) => void;
}) {
  const [invalid, setInvalid] = useState(false);
  return (
    <Input
      key={value}
      aria-label={label}
      aria-invalid={invalid}
      autoCapitalize="none"
      spellCheck={false}
      className="sm:w-80"
      placeholder={placeholder}
      disabled={disabled}
      defaultValue={value}
      onChange={() => setInvalid(false)}
      onBlur={(event) => {
        const text = event.target.value.trim();
        if (text === value) return;
        if (!isValid(text)) {
          setInvalid(true);
          return;
        }
        onCommit(text);
      }}
    />
  );
}

type FindState = "idle" | "searching" | "notFound" | "error";

type RemoteTestState =
  | { readonly state: "testing" }
  | { readonly state: "ok"; readonly detail: string }
  | { readonly state: "error"; readonly detail: string };

export function ObservatorySettings() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["observatory"]);
  const { connectedEnvironments } = useSettingsScope();
  const writable = useEnvironmentsWithScope(connectedEnvironments, AuthAccessWriteScope);
  const environmentId =
    connectedEnvironments.length === 1 ? connectedEnvironments[0]!.environmentId : null;
  const canWrite = environmentId !== null && writable.has(environmentId);
  const operable = useEnvironmentsWithScope(connectedEnvironments, AuthOrchestrationOperateScope);
  const canOperate = environmentId !== null && operable.has(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const [find, setFind] = useState<FindState>("idle");
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const [remoteDraft, setRemoteDraft] = useState<{
    readonly name: string;
    readonly url: string;
    readonly token: string;
  } | null>(null);
  const [remoteTests, setRemoteTests] = useState<Readonly<Record<string, RemoteTestState>>>({});
  const [profiles, setProfiles] = useState<ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }> | null>(null);

  const observatory = settings.observatory;
  const ninaInstances = observatory.nina.instances;
  const remoteRigs = observatory.remoteRigs;
  const configuredRigs =
    environmentId === null
      ? []
      : resolveEnvironmentRigs(environmentId, gt("This computer"), observatory);
  const activeRig =
    configuredRigs.find((rig) => (rig.instanceId ?? "default") === selectedInstanceId) ??
    configuredRigs[0];
  const activeInstanceId = activeRig?.instanceId;
  const save = (next: Partial<Settings>) =>
    updateSettings({ observatory: { ...observatory, ...next } });
  const saveNina = (next: Partial<Settings["nina"]>) =>
    save({ nina: { ...observatory.nina, ...next } });
  const updateInstance = (id: string, patch: Partial<ObservatoryNinaInstance>) =>
    saveNina({
      instances: ninaInstances.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  const removeInstance = (id: string) => {
    const remaining = ninaInstances.filter((item) => item.id !== id);
    if (remaining.length === 0) {
      saveNina({ instances: [] });
      return;
    }
    if (remaining.length === 1) {
      const only = remaining[0]!;
      saveNina({ port: only.port, autoStart: only.autoStart, instances: remaining });
      return;
    }
    saveNina({ instances: remaining });
  };
  const updateRemoteRig = (id: string, patch: Partial<ObservatoryRemoteRig>) => {
    const existing = remoteRigs.find((item) => item.id === id);
    if (existing === undefined) return;
    save({ remoteRigs: upsertRemoteRig(remoteRigs, { ...existing, ...patch }) });
  };
  const removeRemoteRig = (id: string) => {
    save({ remoteRigs: remoteRigs.filter((item) => item.id !== id) });
  };
  const commitRemoteDraft = () => {
    if (remoteDraft === null) return;
    const name = remoteDraft.name.trim();
    const url = remoteDraft.url.trim().replace(/\/+$/, "");
    const token = remoteDraft.token.trim();
    if (!name || !isRemoteRigUrl(url)) return;
    save({
      remoteRigs: upsertRemoteRig(remoteRigs, {
        id: nextRemoteRigId(remoteRigs, name),
        name,
        url,
        token,
      }),
    });
    setRemoteDraft(null);
  };
  const testRemoteRig = (rigId: string) => {
    if (prepared._tag === "None") return;
    setRemoteTests((prev) => ({ ...prev, [rigId]: { state: "testing" } }));
    void runEnvironmentSpeech(
      getObservatoryStatus(prepared.value, { instance: encodeRemoteRigTarget(rigId) }),
    )
      .then((status) => {
        setRemoteTests((prev) => ({
          ...prev,
          [rigId]:
            status.control.state === "online"
              ? {
                  state: "ok",
                  detail: gt("Connected ({driver})", { driver: status.control.driver }),
                }
              : status.control.state === "notConfigured"
                ? { state: "ok", detail: gt("Reachable (not configured)") }
                : { state: "error", detail: status.control.detail },
        }));
      })
      .catch((error: unknown) => {
        setRemoteTests((prev) => ({
          ...prev,
          [rigId]: {
            state: "error",
            detail: error instanceof Error ? error.message : gt("Connection failed"),
          },
        }));
      });
  };
  const loadProfiles = () => {
    if (prepared._tag === "None" || profiles !== null) return;
    void runEnvironmentSpeech(getObservatoryProfiles(prepared.value))
      .then((result) => setProfiles(result.profiles))
      .catch(() => setProfiles([]));
  };
  const saveCameraServer = (next: Partial<Settings["cameraServer"]>) =>
    save({ cameraServer: { ...observatory.cameraServer, ...next } });
  const usesNina = observatory.provider === "nina";
  const hasCamera = observatory.pierCameraRtspUrl !== "";
  const hasActiveRig = activeRig !== undefined;
  const statusLoad = useObservatoryStatus(environmentId, hasActiveRig, activeInstanceId);
  const rigStatus = statusLoad.type === "loaded" ? statusLoad.status : null;

  const findNina = () => {
    if (prepared._tag === "None") return;
    setFind("searching");
    void runEnvironmentSpeech(detectObservatoryProvider(prepared.value, "nina"))
      .then(({ paths }) => {
        const [first] = paths;
        if (first === undefined) {
          setFind("notFound");
          return;
        }
        setFind("idle");
        saveNina({ executablePath: first });
      })
      .catch(() => setFind("error"));
  };

  if (mixed || environmentId === null) {
    return (
      <SettingsSection id="observatory" title={gt("Telescope")}>
        <SettingsRow
          serverScoped
          mixed={mixed}
          settingKeys={["observatory"]}
          title={gt("Choose one environment")}
          description={gt("Each environment is its own telescope rig. Select one to set it up.")}
        />
      </SettingsSection>
    );
  }

  return (
    <SettingsSection id="observatory" title={gt("Telescope")}>
      <p className="px-4 py-3 text-muted-foreground text-sm">
        <T>
          This computer is a telescope rig. T3 runs it through NINA, so agents and every connected
          T3 app can check it, plan nights, and run sequences.
        </T>
      </p>
      <SettingsRow
        serverScoped
        settingKeys={["observatory"]}
        title={gt("Control with NINA")}
        description={gt("Needs the Advanced API plugin, installed from NINA's plugin manager.")}
        control={
          <Switch
            checked={usesNina}
            disabled={!canWrite}
            aria-label={gt("Control with NINA")}
            onCheckedChange={(checked) => save({ provider: checked ? "nina" : "none" })}
          />
        }
      />
      {usesNina ? (
        <>
          <SettingsRow
            serverScoped
            settingKeys={["observatory"]}
            title={gt("NINA location")}
            description={
              find === "notFound"
                ? gt("NINA was not found in Program Files. Paste the path to NINA.exe.")
                : find === "error"
                  ? gt("Could not search this computer. Paste the path to NINA.exe.")
                  : gt("NINA.exe on this computer, so T3 can start it.")
            }
            control={
              <span className="flex items-center gap-2">
                <TextSetting
                  value={observatory.nina.executablePath}
                  label={gt("NINA location")}
                  disabled={!canWrite}
                  isValid={() => true}
                  onCommit={(executablePath) => saveNina({ executablePath })}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canWrite || find === "searching"}
                  onClick={findNina}
                >
                  <SearchIcon className="size-3.5" />
                  <T>Find</T>
                </Button>
              </span>
            }
          />
          {ninaInstances.length === 0 ? (
            <>
              <SettingsRow
                serverScoped
                settingKeys={["observatory"]}
                title={gt("Start NINA automatically")}
                description={gt("Opens NINA when an agent or this page needs the rig.")}
                control={
                  <Switch
                    checked={observatory.nina.autoStart}
                    disabled={!canWrite}
                    aria-label={gt("Start NINA automatically")}
                    onCheckedChange={(checked) => saveNina({ autoStart: Boolean(checked) })}
                  />
                }
              />
              <SettingsRow
                serverScoped
                settingKeys={["observatory"]}
                title={gt("Advanced API port")}
                description={gt("The port set in NINA's Advanced API plugin. Usually 1888.")}
                control={
                  <TextSetting
                    value={String(observatory.nina.port)}
                    label={gt("Advanced API port")}
                    disabled={!canWrite}
                    isValid={(text) => parseApiPort(text) !== null}
                    onCommit={(text) =>
                      saveNina({ port: parseApiPort(text) ?? observatory.nina.port })
                    }
                  />
                }
              />
              <SettingsRow
                serverScoped
                settingKeys={["observatory"]}
                title={gt("Multiple NINA instances")}
                description={gt(
                  "Run more than one telescope profile at once on separate Advanced API ports.",
                )}
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canWrite}
                    onClick={() => saveNina({ instances: appendNinaInstance(observatory.nina) })}
                  >
                    <PlusIcon className="size-3.5" />
                    <T>Add NINA instance</T>
                  </Button>
                }
              />
            </>
          ) : (
            <div className="grid gap-2 px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-sm">
                    <T>NINA instances</T>
                  </p>
                  <p className="text-muted-foreground text-xs">
                    <T>
                      Give each rig its own name, NINA profile, and Advanced API port so T3 can run
                      them side by side.
                    </T>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => saveNina({ instances: appendNinaInstance(observatory.nina) })}
                >
                  <PlusIcon className="size-3.5" />
                  <T>Add instance</T>
                </Button>
              </div>
              <ul className="grid gap-2">
                {ninaInstances.map((instance) => {
                  const matchedProfile = profiles?.find((p) => p.id === instance.profileId);
                  return (
                    <li
                      key={instance.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/30 p-2.5"
                    >
                      <Input
                        key={`${instance.id}-name-${instance.name}`}
                        aria-label={gt("Instance name")}
                        className="w-36"
                        disabled={!canWrite}
                        defaultValue={instance.name}
                        placeholder={gt("Rig name")}
                        onBlur={(event) => {
                          const nextName = event.target.value.trim();
                          if (nextName !== "" && nextName !== instance.name) {
                            updateInstance(instance.id, { name: nextName });
                          }
                        }}
                      />
                      <Input
                        key={`${instance.id}-port-${instance.port}`}
                        aria-label={gt("Advanced API port for {name}", { name: instance.name })}
                        className="w-24"
                        disabled={!canWrite}
                        defaultValue={String(instance.port)}
                        placeholder="1888"
                        onBlur={(event) => {
                          const parsed = parseApiPort(event.target.value);
                          if (parsed !== null && parsed !== instance.port) {
                            updateInstance(instance.id, { port: parsed });
                          }
                        }}
                      />
                      <Menu onOpenChange={(open) => open && loadProfiles()}>
                        <MenuTrigger
                          render={<Button size="sm" variant="outline" disabled={!canWrite} />}
                        >
                          <span className="max-w-36 truncate">
                            {matchedProfile?.name ??
                              (instance.profileId !== "" ? instance.profileId : gt("Last profile"))}
                          </span>
                          <ChevronDownIcon className="size-3.5" />
                        </MenuTrigger>
                        <MenuPopup align="start">
                          <MenuItem onClick={() => updateInstance(instance.id, { profileId: "" })}>
                            <T>Last profile (default)</T>
                          </MenuItem>
                          {profiles === null ? (
                            <MenuItem disabled>
                              <T>Reading profiles…</T>
                            </MenuItem>
                          ) : (
                            profiles.map((profile) => (
                              <MenuItem
                                key={profile.id}
                                onClick={() =>
                                  updateInstance(instance.id, { profileId: profile.id })
                                }
                              >
                                {profile.name}
                              </MenuItem>
                            ))
                          )}
                        </MenuPopup>
                      </Menu>
                      <label className="flex items-center gap-1.5 text-xs">
                        <Switch
                          checked={instance.autoStart}
                          disabled={!canWrite}
                          aria-label={gt("Auto-start {name}", { name: instance.name })}
                          onCheckedChange={(checked) =>
                            updateInstance(instance.id, { autoStart: Boolean(checked) })
                          }
                        />
                        <span className="text-muted-foreground">
                          <T>Auto-start</T>
                        </span>
                      </label>
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        className="ml-auto"
                        disabled={!canWrite}
                        aria-label={gt("Remove {name}", { name: instance.name })}
                        onClick={() => removeInstance(instance.id)}
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      ) : null}
      <SettingsRow
        serverScoped
        settingKeys={["observatory"]}
        title={gt("Pier camera")}
        description={gt(
          "Optional RTSP address of a camera watching the rig. The address stays on this computer; viewers get the video through T3.",
        )}
        control={
          <TextSetting
            value={observatory.pierCameraRtspUrl}
            label={gt("Pier camera")}
            placeholder="rtsp://127.0.0.1:8554/piercam"
            disabled={!canWrite}
            isValid={isPierCameraUrl}
            onCommit={(pierCameraRtspUrl) => save({ pierCameraRtspUrl })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["observatory"]}
        title={gt("Pier camera device")}
        description={gt(
          "Find USB webcams and ZWO ASI cameras on this rig. The streaming server downloads automatically. T3 finds ZWO's SDK in NINA when installed.",
        )}
        control={
          <ObservatoryUsbCameraSetup
            environmentId={environmentId}
            deviceId={observatory.cameraServer.deviceId}
            disabled={!canWrite || !canOperate}
            onSelect={(deviceId, camera) =>
              saveCameraServer({ camera, deviceId, executablePath: "astrocam-rtsp" })
            }
          />
        }
      />
      <details className="px-4 py-3">
        <summary className="cursor-pointer text-muted-foreground text-sm">
          <T>Advanced camera settings</T>
        </summary>
        <SettingsRow
          serverScoped
          settingKeys={["observatory"]}
          title={gt("Automatic white balance")}
          description={gt(
            "Reduce color casts in ZWO color cameras. Stop and start the RTSP server after changing this.",
          )}
          control={
            <Switch
              checked={observatory.cameraServer.autoWhiteBalance}
              disabled={!canWrite || observatory.cameraServer.camera !== "zwo"}
              aria-label={gt("Automatic white balance")}
              onCheckedChange={(checked) =>
                saveCameraServer({ autoWhiteBalance: Boolean(checked) })
              }
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["observatory"]}
          title={gt("RTSP server location")}
          description={gt(
            "Path to astrocam-rtsp on this computer, or its command on PATH. Starts locally at rtsp://127.0.0.1:8554/piercam when the pier camera address is empty.",
          )}
          control={
            <TextSetting
              value={observatory.cameraServer.executablePath}
              label={gt("RTSP server location")}
              disabled={!canWrite}
              isValid={() => true}
              onCommit={(executablePath) => saveCameraServer({ executablePath })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["observatory"]}
          title={gt("Camera SDK location")}
          description={gt(
            "Optional path to ASICamera2.dll for a ZWO camera. Use a camera that NINA and other programs are not using.",
          )}
          control={
            <TextSetting
              value={observatory.cameraServer.sdkPath}
              label={gt("Camera SDK location")}
              disabled={!canWrite}
              isValid={() => true}
              onCommit={(sdkPath) => saveCameraServer({ sdkPath })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["observatory"]}
          title={gt("Use a test pattern")}
          description={gt(
            "Test streaming without a connected camera. Stop and start the RTSP server after changing its settings.",
          )}
          control={
            <Switch
              checked={observatory.cameraServer.camera === "test-pattern"}
              disabled={!canWrite}
              aria-label={gt("Use a test pattern")}
              onCheckedChange={(checked) =>
                saveCameraServer({
                  camera: checked
                    ? "test-pattern"
                    : observatory.cameraServer.deviceId
                      ? observatory.cameraServer.deviceId.startsWith("zwo:")
                        ? "zwo"
                        : "usb"
                      : "zwo",
                })
              }
            />
          }
        />
      </details>
      <div className="px-4 py-3">
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="font-medium text-sm">
                <T>Remote rig servers</T>
              </p>
              <p className="text-muted-foreground text-xs">
                <T>
                  Connect a standalone T3 Rig Server running on another PC over Tailscale or your
                  LAN.
                </T>
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!canWrite || remoteDraft !== null}
              onClick={() => setRemoteDraft({ name: "", url: "http://", token: "" })}
            >
              <PlusIcon className="size-3.5" />
              <T>Add remote rig</T>
            </Button>
          </div>
          {remoteDraft !== null ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/30 p-2.5">
              <Input
                aria-label={gt("Remote rig name")}
                className="w-36"
                placeholder={gt("Backyard Pier")}
                value={remoteDraft.name}
                onChange={(event) =>
                  setRemoteDraft((prev) =>
                    prev === null ? null : { ...prev, name: event.target.value },
                  )
                }
              />
              <Input
                aria-label={gt("Remote rig URL")}
                className="sm:w-64"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="http://100.124.45.120:3790"
                value={remoteDraft.url}
                onChange={(event) =>
                  setRemoteDraft((prev) =>
                    prev === null ? null : { ...prev, url: event.target.value },
                  )
                }
              />
              <Input
                aria-label={gt("Bearer token")}
                className="w-44"
                type="password"
                autoComplete="off"
                placeholder={gt("Bearer token")}
                value={remoteDraft.token}
                onChange={(event) =>
                  setRemoteDraft((prev) =>
                    prev === null ? null : { ...prev, token: event.target.value },
                  )
                }
              />
              <Button
                size="sm"
                disabled={
                  !canWrite || remoteDraft.name.trim() === "" || !isRemoteRigUrl(remoteDraft.url)
                }
                onClick={commitRemoteDraft}
              >
                <T>Save</T>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoteDraft(null)}>
                <T>Cancel</T>
              </Button>
            </div>
          ) : null}
          {remoteRigs.length > 0 ? (
            <ul className="grid gap-2">
              {remoteRigs.map((rig) => {
                const testState = remoteTests[rig.id];
                const literalToken = typeof rig.token === "string" ? rig.token : "";
                return (
                  <li
                    key={rig.id}
                    className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/30 p-2.5"
                  >
                    <Input
                      key={`${rig.id}-name-${rig.name}`}
                      aria-label={gt("Remote rig name")}
                      className="w-36"
                      disabled={!canWrite}
                      defaultValue={rig.name}
                      onBlur={(event) => {
                        const nextName = event.target.value.trim();
                        if (nextName !== "" && nextName !== rig.name) {
                          updateRemoteRig(rig.id, { name: nextName });
                        }
                      }}
                    />
                    <Input
                      key={`${rig.id}-url-${rig.url}`}
                      aria-label={gt("Remote rig URL")}
                      className="sm:w-64"
                      autoCapitalize="none"
                      spellCheck={false}
                      disabled={!canWrite}
                      defaultValue={rig.url}
                      onBlur={(event) => {
                        const nextUrl = event.target.value.trim().replace(/\/+$/, "");
                        if (nextUrl !== rig.url && isRemoteRigUrl(nextUrl)) {
                          updateRemoteRig(rig.id, { url: nextUrl });
                        }
                      }}
                    />
                    <Input
                      key={`${rig.id}-token-${typeof rig.token === "string" ? rig.token.length : "ref"}`}
                      aria-label={gt("Bearer token for {name}", { name: rig.name })}
                      className="w-40"
                      type="password"
                      autoComplete="off"
                      disabled={!canWrite}
                      defaultValue={literalToken}
                      placeholder={
                        typeof rig.token === "string" ? gt("Bearer token") : gt("Secret reference")
                      }
                      onBlur={(event) => {
                        const nextToken = event.target.value.trim();
                        if (typeof rig.token === "string" && nextToken !== rig.token) {
                          updateRemoteRig(rig.id, { token: nextToken });
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={prepared._tag === "None" || testState?.state === "testing"}
                      onClick={() => testRemoteRig(rig.id)}
                    >
                      {testState?.state === "testing" ? <T>Testing…</T> : <T>Test</T>}
                    </Button>
                    {testState && testState.state !== "testing" ? (
                      <span
                        className={`inline-flex items-center gap-1 text-xs ${
                          testState.state === "ok" ? "text-success" : "text-destructive"
                        }`}
                      >
                        {testState.state === "ok" ? (
                          <CheckCircle2Icon className="size-3.5 shrink-0" />
                        ) : (
                          <XCircleIcon className="size-3.5 shrink-0" />
                        )}
                        <span className="max-w-48 truncate">{testState.detail}</span>
                      </span>
                    ) : null}
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      className="ml-auto"
                      disabled={!canWrite}
                      aria-label={gt("Remove {name}", { name: rig.name })}
                      onClick={() => removeRemoteRig(rig.id)}
                    >
                      <Trash2Icon />
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </div>
      <div className="px-4 py-3">
        <ObservatoryCameraServer
          environmentId={environmentId}
          instanceId={activeInstanceId}
          canOperate={canOperate}
          preview
          cameraConfigured={hasCamera}
        />
      </div>
      {configuredRigs.length > 1 ? (
        <div className="flex flex-wrap gap-1.5 px-4 pt-1 pb-2">
          {configuredRigs.map((rig) => (
            <Button
              key={rig.key}
              size="xs"
              variant={
                (activeRig?.instanceId ?? "default") === (rig.instanceId ?? "default")
                  ? "secondary"
                  : "outline"
              }
              onClick={() => setSelectedInstanceId(rig.instanceId ?? "default")}
            >
              {rig.shortLabel}
            </Button>
          ))}
        </div>
      ) : null}
      {hasActiveRig || hasCamera ? (
        <div className="grid gap-3 px-2 pt-1 pb-3 lg:grid-cols-2">
          {hasActiveRig ? (
            <ObservatoryRigStatusView
              key={`${JSON.stringify([observatory.provider, observatory.nina, observatory.remoteRigs])}:${activeInstanceId ?? ""}`}
              environmentId={environmentId}
              instanceId={activeInstanceId}
            />
          ) : null}
          {hasActiveRig ? (
            <ObservatorySequences
              environmentId={environmentId}
              instanceId={activeInstanceId}
              sequences={observatory.sequences}
              loadedSequenceName={rigStatus?.sequence?.loadedName}
              canOperate={canOperate}
              canEdit={canWrite}
              availableFilters={rigStatus?.filters}
              controllerThreadId={rigStatus?.controllerThreadId}
              onSave={(sequence, previousName) =>
                save({
                  sequences: upsertObservatorySequence(
                    observatory.sequences,
                    sequence,
                    previousName,
                  ),
                })
              }
              onDelete={(name) =>
                save({ sequences: observatory.sequences.filter((saved) => saved.name !== name) })
              }
              onAfterCommand={() => refreshObservatoryStatus(environmentId, activeInstanceId)}
            />
          ) : null}
        </div>
      ) : null}
      {hasActiveRig && rigStatus !== null && rigStatus.control.state === "online" ? (
        <div className="px-2 pb-3">
          <ObservatoryManualControls
            environmentId={environmentId}
            instanceId={activeInstanceId}
            status={rigStatus}
            canOperate={canOperate}
            controllerThreadId={rigStatus.controllerThreadId}
            onAfterCommand={() => refreshObservatoryStatus(environmentId, activeInstanceId)}
          />
        </div>
      ) : null}
    </SettingsSection>
  );
}
