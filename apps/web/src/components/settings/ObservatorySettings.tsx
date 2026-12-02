import { useState } from "react";
import { T, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { detectObservatoryProvider } from "@t3tools/client-runtime/observatory/status";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  type ObservatorySettings as Settings,
} from "@t3tools/contracts";

import { refreshObservatoryStatus, useObservatoryStatus } from "../../state/observatoryStatus";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useEnvironmentsWithScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
import { isPierCameraUrl, parseApiPort } from "./observatorySettings.logic";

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

  const observatory = settings.observatory;
  const save = (next: Partial<Settings>) =>
    updateSettings({ observatory: { ...observatory, ...next } });
  const saveNina = (next: Partial<Settings["nina"]>) =>
    save({ nina: { ...observatory.nina, ...next } });
  const saveCameraServer = (next: Partial<Settings["cameraServer"]>) =>
    save({ cameraServer: { ...observatory.cameraServer, ...next } });
  const usesNina = observatory.provider === "nina";
  const hasCamera = observatory.pierCameraRtspUrl !== "";
  const statusLoad = useObservatoryStatus(environmentId, usesNina);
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
                onCommit={(text) => saveNina({ port: parseApiPort(text) ?? observatory.nina.port })}
              />
            }
          />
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
        <ObservatoryCameraServer
          environmentId={environmentId}
          canOperate={canOperate}
          preview
          cameraConfigured={hasCamera}
        />
      </div>
      {usesNina || hasCamera ? (
        <div className="grid gap-3 px-2 pt-1 pb-3 lg:grid-cols-2">
          {usesNina ? (
            <ObservatoryRigStatusView
              key={JSON.stringify([observatory.provider, observatory.nina])}
              environmentId={environmentId}
            />
          ) : null}
          {usesNina ? (
            <ObservatorySequences
              environmentId={environmentId}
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
              onAfterCommand={() => refreshObservatoryStatus(environmentId)}
            />
          ) : null}
        </div>
      ) : null}
      {usesNina && rigStatus !== null && rigStatus.control.state === "online" ? (
        <div className="px-2 pb-3">
          <ObservatoryManualControls
            environmentId={environmentId}
            status={rigStatus}
            canOperate={canOperate}
            controllerThreadId={rigStatus.controllerThreadId}
            onAfterCommand={() => refreshObservatoryStatus(environmentId)}
          />
        </div>
      ) : null}
    </SettingsSection>
  );
}
