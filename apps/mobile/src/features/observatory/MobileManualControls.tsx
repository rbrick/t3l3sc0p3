import { sendObservatoryEquipmentCommand } from "@t3tools/client-runtime/observatory/status";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type {
  EnvironmentId,
  ObservatoryDeviceKind,
  ObservatoryEquipmentCommand,
  ObservatoryStatus,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { runMobileObservatoryEffect } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";

const GREEN_DOT = "#22c55e";
const GRAY_DOT = "#71717a";

function isImmediateEquipmentStop(command: ObservatoryEquipmentCommand): boolean {
  switch (command.target) {
    case "mount":
    case "guider":
    case "dome":
      return command.action === "stop";
    case "camera":
      return command.action === "abort";
    case "focuser":
      return command.action === "stop" || command.action === "cancelAutofocus";
    default:
      return false;
  }
}

function parsePositiveNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseOptionalNonNegativeInt(raw: string): number | undefined | null {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseCoolingTempC(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= -50 && parsed <= 30 ? parsed : null;
}

function parseIntInRange(raw: string, min: number, max = Infinity): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function DeviceTile({
  title,
  summary,
  connected,
  expanded,
  onToggle,
  busy,
  onToggleConnection,
  gt,
  children,
}: {
  readonly title: string;
  readonly summary?: string | undefined;
  readonly connected: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly busy: boolean;
  readonly onToggleConnection: () => void;
  readonly gt: ReturnType<typeof useGT>;
  readonly children?: ReactNode;
}) {
  return (
    <View className="rounded-xl border border-border bg-subtle p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        className="flex-row items-center justify-between gap-2 active:opacity-70"
      >
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <View
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: connected ? GREEN_DOT : GRAY_DOT }}
          />
          <AppText textRole="footnote" className="font-t3-medium text-foreground">
            {title}
          </AppText>
          {summary ? (
            <AppText
              textRole="caption"
              className="min-w-0 flex-1 text-foreground-muted"
              numberOfLines={1}
            >
              {`· ${summary}`}
            </AppText>
          ) : null}
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>

      {expanded ? (
        <View className="mt-3 gap-2.5 border-t border-border-subtle pt-3">
          <View className="flex-row items-center justify-between gap-2">
            <AppText textRole="caption" className="text-foreground-muted">
              {connected ? gt("Connected") : gt("Disconnected")}
            </AppText>
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={connected ? gt("Disconnect") : gt("Connect")}
              onPress={onToggleConnection}
            />
          </View>
          {children}
        </View>
      ) : null}
    </View>
  );
}

export function MobileManualControls({
  environmentId,
  instanceId,
  status,
  canOperate,
  controllerThreadId,
  onAfterCommand,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly status: ObservatoryStatus;
  readonly canOperate: boolean;
  readonly controllerThreadId?: ThreadId | undefined;
  readonly onAfterCommand: () => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);

  const [expandedDevice, setExpandedDevice] = useState<ObservatoryDeviceKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const [exposureInput, setExposureInput] = useState("5");
  const [gainInput, setGainInput] = useState("");
  const [tempInput, setTempInput] = useState(() =>
    status.camera?.targetTemperatureC === undefined
      ? "-10"
      : String(status.camera.targetTemperatureC),
  );
  const [brightnessInput, setBrightnessInput] = useState(() =>
    status.flatPanel === undefined ? "0" : String(status.flatPanel.brightness),
  );
  const [focuserInput, setFocuserInput] = useState(() =>
    status.focuser === undefined ? "0" : String(status.focuser.position),
  );

  const runCommand = (command: ObservatoryEquipmentCommand, doneMessage: string) => {
    if (prepared._tag === "None" || busy) return;
    setBusy(true);
    setFeedback(null);
    void runMobileObservatoryEffect(
      sendObservatoryEquipmentCommand(prepared.value, command, { instance: instanceId }),
    )
      .then((result) => {
        setFeedback(
          result.ok
            ? { ok: true, message: result.message ?? doneMessage }
            : { ok: false, message: result.detail },
        );
        onAfterCommand();
      })
      .catch((cause) => {
        setFeedback({
          ok: false,
          message: errorDisplayMessage(cause) ?? gt("The rig could not be reached."),
        });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const requestCommand = (command: ObservatoryEquipmentCommand, doneMessage: string) => {
    if (controllerThreadId !== undefined && !isImmediateEquipmentStop(command)) {
      Dialog.confirm({
        title: gt("Take over rig control?"),
        message: gt("A chat session is currently driving this rig."),
        confirmText: gt("Continue"),
        onConfirm: () => runCommand(command, doneMessage),
      });
      return;
    }
    runCommand(command, doneMessage);
  };

  const toggleExpanded = (kind: ObservatoryDeviceKind) => {
    setExpandedDevice((current) => (current === kind ? null : kind));
  };

  const deviceConnected = (kind: ObservatoryDeviceKind): boolean =>
    status.devices.some((device) => device.kind === kind && device.connected);

  const toggleConnection = (kind: ObservatoryDeviceKind) => {
    const connected = deviceConnected(kind);
    requestCommand(
      { target: "device", kind, action: connected ? "disconnect" : "connect" },
      connected ? gt("Disconnected.") : gt("Connected."),
    );
  };

  const disabled = busy || !canOperate;
  const mountConnected = deviceConnected("mount");
  const cameraConnected = deviceConnected("camera");
  const filterWheelConnected = deviceConnected("filterWheel");
  const focuserConnected = deviceConnected("focuser");
  const guiderConnected = deviceConnected("guider");
  const flatPanelConnected = deviceConnected("flatPanel");
  const domeConnected = deviceConnected("dome");

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <AppText textRole="headline" className="font-t3-semibold text-foreground">
        <T>Manual controls</T>
      </AppText>

      <View className="gap-2">
        <DeviceTile
          title={gt("Mount")}
          summary={
            status.mount
              ? status.mount.parked
                ? gt("Parked")
                : status.mount.tracking
                  ? gt("Tracking")
                  : gt("Idle")
              : undefined
          }
          connected={mountConnected}
          expanded={expandedDevice === "mount"}
          onToggle={() => toggleExpanded("mount")}
          busy={disabled}
          onToggleConnection={() => toggleConnection("mount")}
          gt={gt}
        >
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !mountConnected}
              label={status.mount?.parked ? gt("Unpark") : gt("Park")}
              onPress={() =>
                requestCommand(
                  { target: "mount", action: status.mount?.parked ? "unpark" : "park" },
                  status.mount?.parked ? gt("Mount unparked.") : gt("Mount parked."),
                )
              }
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !mountConnected}
              icon="house"
              label={gt("Go home")}
              onPress={() =>
                requestCommand({ target: "mount", action: "home" }, gt("Homing mount."))
              }
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !mountConnected}
              label={status.mount?.tracking ? gt("Tracking off") : gt("Track")}
              onPress={() =>
                requestCommand(
                  {
                    target: "mount",
                    action: status.mount?.tracking ? "trackingOff" : "trackingOn",
                  },
                  status.mount?.tracking ? gt("Tracking stopped.") : gt("Tracking enabled."),
                )
              }
            />
            <Button
              size="compact"
              tone="danger"
              disabled={disabled || !mountConnected}
              icon="stop.fill"
              label={gt("Stop")}
              onPress={() =>
                requestCommand({ target: "mount", action: "stop" }, gt("Mount stopped."))
              }
            />
          </View>
        </DeviceTile>

        <DeviceTile
          title={gt("Imaging camera")}
          summary={
            status.camera
              ? [
                  status.camera.exposing ? gt("Exposing") : gt("Idle"),
                  status.camera.temperatureC !== undefined
                    ? `${status.camera.temperatureC.toFixed(1)}°C`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          connected={cameraConnected}
          expanded={expandedDevice === "camera"}
          onToggle={() => toggleExpanded("camera")}
          busy={disabled}
          onToggleConnection={() => toggleConnection("camera")}
          gt={gt}
        >
          <View className="flex-row items-center gap-2">
            <AppTextInput
              value={exposureInput}
              onChangeText={setExposureInput}
              keyboardType="numeric"
              placeholder={gt("Sec")}
              className="min-h-10 w-20 rounded-xl px-3 py-1.5 text-sm"
            />
            <AppTextInput
              value={gainInput}
              onChangeText={setGainInput}
              keyboardType="numeric"
              placeholder={gt("Gain")}
              className="min-h-10 w-20 rounded-xl px-3 py-1.5 text-sm"
            />
            <Button
              size="compact"
              tone="primary"
              disabled={disabled || !cameraConnected}
              icon="camera"
              label={gt("Expose")}
              onPress={() => {
                const durationSec = parsePositiveNumber(exposureInput);
                const gain = parseOptionalNonNegativeInt(gainInput);
                if (durationSec === null || gain === null) {
                  setFeedback({
                    ok: false,
                    message: gt("Enter a positive exposure and integer gain."),
                  });
                  return;
                }
                requestCommand(
                  {
                    target: "camera",
                    action: "capture",
                    durationSec,
                    ...(gain === undefined ? {} : { gain }),
                    save: true,
                  },
                  gt("Captured {sec}s frame.", { sec: durationSec }),
                );
              }}
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-2">
            <AppTextInput
              value={tempInput}
              onChangeText={setTempInput}
              keyboardType="numbers-and-punctuation"
              placeholder="-10"
              className="min-h-10 w-20 rounded-xl px-3 py-1.5 text-sm"
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !cameraConnected || status.camera?.canSetTemperature === false}
              label={gt("Cool")}
              onPress={() => {
                const temperatureC = parseCoolingTempC(tempInput);
                if (temperatureC === null) {
                  setFeedback({
                    ok: false,
                    message: gt("Enter a temperature between -50°C and 30°C."),
                  });
                  return;
                }
                requestCommand(
                  { target: "camera", action: "cool", temperatureC },
                  gt("Cooling camera to {temp}°C.", { temp: temperatureC }),
                );
              }}
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !cameraConnected}
              label={gt("Warm")}
              onPress={() =>
                requestCommand({ target: "camera", action: "warm" }, gt("Warming camera."))
              }
            />
            {status.camera?.exposing ? (
              <Button
                size="compact"
                tone="danger"
                disabled={disabled}
                icon="stop.fill"
                label={gt("Abort")}
                onPress={() =>
                  requestCommand({ target: "camera", action: "abort" }, gt("Exposure aborted."))
                }
              />
            ) : null}
          </View>
        </DeviceTile>

        <DeviceTile
          title={gt("Filter wheel")}
          summary={status.currentFilter}
          connected={filterWheelConnected}
          expanded={expandedDevice === "filterWheel"}
          onToggle={() => toggleExpanded("filterWheel")}
          busy={disabled}
          onToggleConnection={() => toggleConnection("filterWheel")}
          gt={gt}
        >
          <View className="flex-row flex-wrap gap-2">
            {(status.filters ?? []).map((filter) => (
              <Chip
                key={filter}
                label={filter}
                selected={status.currentFilter === filter}
                disabled={disabled || !filterWheelConnected}
                onPress={() =>
                  requestCommand(
                    { target: "filterWheel", action: "select", filter },
                    gt("Selected filter {filter}.", { filter }),
                  )
                }
              />
            ))}
          </View>
        </DeviceTile>

        <DeviceTile
          title={gt("Focuser")}
          summary={status.focuser ? String(status.focuser.position) : undefined}
          connected={focuserConnected}
          expanded={expandedDevice === "focuser"}
          onToggle={() => toggleExpanded("focuser")}
          busy={disabled}
          onToggleConnection={() => toggleConnection("focuser")}
          gt={gt}
        >
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !focuserConnected}
              label={gt("Autofocus")}
              onPress={() =>
                requestCommand({ target: "focuser", action: "autofocus" }, gt("Autofocus started."))
              }
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !focuserConnected}
              label={gt("Cancel AF")}
              onPress={() =>
                requestCommand(
                  { target: "focuser", action: "cancelAutofocus" },
                  gt("Autofocus canceled."),
                )
              }
            />
            <Button
              size="compact"
              tone="danger"
              disabled={disabled || !focuserConnected}
              icon="stop.fill"
              label={gt("Stop")}
              onPress={() =>
                requestCommand({ target: "focuser", action: "stop" }, gt("Focuser stopped."))
              }
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-2">
            <AppTextInput
              value={focuserInput}
              onChangeText={setFocuserInput}
              keyboardType="numeric"
              className="min-h-10 w-24 rounded-xl px-3 py-1.5 text-sm"
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !focuserConnected}
              label={gt("Move")}
              onPress={() => {
                const position = parseIntInRange(focuserInput, 0);
                if (position === null) {
                  setFeedback({ ok: false, message: gt("Enter a valid focuser step position.") });
                  return;
                }
                requestCommand(
                  { target: "focuser", action: "move", position },
                  gt("Moving focuser to {position}.", { position }),
                );
              }}
            />
            <Button
              size="compact"
              tone="secondary"
              icon="minus"
              disabled={disabled || !focuserConnected || status.focuser === undefined}
              label="100"
              onPress={() => {
                const targetPos = Math.max(0, (status.focuser?.position ?? 0) - 100);
                setFocuserInput(String(targetPos));
                requestCommand(
                  { target: "focuser", action: "move", position: targetPos },
                  gt("Moved focuser to {position}.", { position: targetPos }),
                );
              }}
            />
            <Button
              size="compact"
              tone="secondary"
              icon="plus"
              disabled={disabled || !focuserConnected || status.focuser === undefined}
              label="100"
              onPress={() => {
                const targetPos = (status.focuser?.position ?? 0) + 100;
                setFocuserInput(String(targetPos));
                requestCommand(
                  { target: "focuser", action: "move", position: targetPos },
                  gt("Moved focuser to {position}.", { position: targetPos }),
                );
              }}
            />
          </View>
        </DeviceTile>

        <DeviceTile
          title={gt("Guider")}
          connected={guiderConnected}
          expanded={expandedDevice === "guider"}
          onToggle={() => toggleExpanded("guider")}
          busy={disabled}
          onToggleConnection={() => toggleConnection("guider")}
          gt={gt}
        >
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={disabled || !guiderConnected}
              icon="play"
              label={gt("Start guiding")}
              onPress={() =>
                requestCommand({ target: "guider", action: "start" }, gt("Guiding started."))
              }
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={disabled || !guiderConnected}
              label={gt("Calibrate")}
              onPress={() =>
                requestCommand(
                  { target: "guider", action: "start", calibrate: true },
                  gt("Guider calibrating."),
                )
              }
            />
            <Button
              size="compact"
              tone="danger"
              disabled={disabled || !guiderConnected}
              icon="stop.fill"
              label={gt("Stop")}
              onPress={() =>
                requestCommand({ target: "guider", action: "stop" }, gt("Guiding stopped."))
              }
            />
          </View>
        </DeviceTile>

        {status.flatPanel || status.devices.some((device) => device.kind === "flatPanel") ? (
          <DeviceTile
            title={gt("Flat panel")}
            summary={
              status.flatPanel
                ? `${status.flatPanel.coverState} · ${status.flatPanel.lightOn ? gt("Light on") : gt("Light off")}`
                : undefined
            }
            connected={flatPanelConnected}
            expanded={expandedDevice === "flatPanel"}
            onToggle={() => toggleExpanded("flatPanel")}
            busy={disabled}
            onToggleConnection={() => toggleConnection("flatPanel")}
            gt={gt}
          >
            <View className="flex-row flex-wrap gap-2">
              {status.flatPanel?.supportsOpenClose !== false ? (
                <>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={disabled || !flatPanelConnected}
                    label={gt("Open cover")}
                    onPress={() =>
                      requestCommand(
                        { target: "flatPanel", action: "openCover" },
                        gt("Opening flat cover."),
                      )
                    }
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={disabled || !flatPanelConnected}
                    label={gt("Close cover")}
                    onPress={() =>
                      requestCommand(
                        { target: "flatPanel", action: "closeCover" },
                        gt("Closing flat cover."),
                      )
                    }
                  />
                </>
              ) : null}
              {status.flatPanel?.supportsOnOff !== false ? (
                <>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={disabled || !flatPanelConnected}
                    icon="sun.max"
                    label={gt("Light on")}
                    onPress={() =>
                      requestCommand(
                        { target: "flatPanel", action: "lightOn" },
                        gt("Flat light on."),
                      )
                    }
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={disabled || !flatPanelConnected}
                    icon="moon"
                    label={gt("Light off")}
                    onPress={() =>
                      requestCommand(
                        { target: "flatPanel", action: "lightOff" },
                        gt("Flat light off."),
                      )
                    }
                  />
                </>
              ) : null}
            </View>
            <View className="flex-row items-center gap-2">
              <AppTextInput
                value={brightnessInput}
                onChangeText={setBrightnessInput}
                keyboardType="numeric"
                className="min-h-10 w-24 rounded-xl px-3 py-1.5 text-sm"
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={disabled || !flatPanelConnected}
                label={gt("Set brightness")}
                onPress={() => {
                  const min = status.flatPanel?.minBrightness ?? 0;
                  const max = status.flatPanel?.maxBrightness ?? Infinity;
                  const brightness = parseIntInRange(brightnessInput, min, max);
                  if (brightness === null) {
                    setFeedback({ ok: false, message: gt("Enter a valid brightness value.") });
                    return;
                  }
                  requestCommand(
                    { target: "flatPanel", action: "setBrightness", brightness },
                    gt("Brightness set to {brightness}.", { brightness }),
                  );
                }}
              />
            </View>
          </DeviceTile>
        ) : null}

        {status.devices.some((device) => device.kind === "dome") ? (
          <DeviceTile
            title={gt("Dome")}
            connected={domeConnected}
            expanded={expandedDevice === "dome"}
            onToggle={() => toggleExpanded("dome")}
            busy={disabled}
            onToggleConnection={() => toggleConnection("dome")}
            gt={gt}
          >
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="secondary"
                disabled={disabled || !domeConnected}
                label={gt("Open")}
                onPress={() =>
                  requestCommand({ target: "dome", action: "open" }, gt("Opening dome."))
                }
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={disabled || !domeConnected}
                label={gt("Close")}
                onPress={() =>
                  requestCommand({ target: "dome", action: "close" }, gt("Closing dome."))
                }
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={disabled || !domeConnected}
                label={gt("Park")}
                onPress={() =>
                  requestCommand({ target: "dome", action: "park" }, gt("Parking dome."))
                }
              />
              <Button
                size="compact"
                tone="danger"
                disabled={disabled || !domeConnected}
                icon="stop.fill"
                label={gt("Stop")}
                onPress={() =>
                  requestCommand({ target: "dome", action: "stop" }, gt("Dome stopped."))
                }
              />
            </View>
          </DeviceTile>
        ) : null}
      </View>

      {feedback ? (
        <AppText
          textRole="caption"
          className={feedback.ok ? "text-foreground-muted" : "text-danger-foreground"}
        >
          {feedback.message}
        </AppText>
      ) : null}
    </View>
  );
}
