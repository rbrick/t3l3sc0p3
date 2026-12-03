import { sendObservatoryEquipmentCommand } from "@t3tools/client-runtime/observatory/status";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ObservatoryDeviceKind,
  ObservatoryEquipmentCommand,
  ObservatoryStatus,
  ThreadId,
} from "@t3tools/contracts";
import { T, msg, useGT, useMessages, Var } from "gt-react";
import {
  CameraIcon,
  ChevronDownIcon,
  CompassIcon,
  HomeIcon,
  LightbulbIcon,
  PlugIcon,
  RefreshCwIcon,
  SquareIcon,
  ThermometerSnowflakeIcon,
  UnplugIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useThreadShell } from "../../state/entities";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import {
  isImmediateEquipmentStop,
  parseCoolingTempC,
  parseIntInRange,
  parseOptionalNonNegativeInt,
  parsePositiveNumber,
} from "./observatoryManualControls.logic";

type Outcome =
  | { readonly type: "idle" }
  | { readonly type: "busy" }
  | { readonly type: "done"; readonly message: string }
  | { readonly type: "failed"; readonly message: string };

interface PendingConfirm {
  readonly run: () => void;
}

const DEVICE_LABELS: Record<ObservatoryDeviceKind, string> = {
  mount: msg("Mount"),
  camera: msg("Imaging camera"),
  filterWheel: msg("Filter wheel"),
  focuser: msg("Focuser"),
  rotator: msg("Rotator"),
  guider: msg("Guider"),
  dome: msg("Dome"),
  flatPanel: msg("Flat panel"),
  switch: msg("Switch"),
  weather: msg("Weather"),
  safetyMonitor: msg("Safety monitor"),
};

const OTHER_DEVICE_KINDS: ReadonlySet<ObservatoryDeviceKind> = new Set([
  "rotator",
  "switch",
  "weather",
  "safetyMonitor",
]);

function withFilterKeys(filters: ReadonlyArray<string>) {
  const seen = new Map<string, number>();
  return filters.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return { key: `${name}-${count}`, name };
  });
}

function DeviceSection({
  title,
  summary,
  connected,
  expanded,
  onToggleExpanded,
  busy,
  onToggleConnection,
  children,
}: {
  readonly title: string;
  readonly summary?: string | undefined;
  readonly connected: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly busy: boolean;
  readonly onToggleConnection: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <section
      className={
        expanded
          ? "col-span-full rounded-md border border-border/60 bg-muted/50 p-2 text-xs"
          : "rounded-md bg-muted/40 text-xs transition-colors hover:bg-muted/60"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          className={
            expanded
              ? "flex min-w-0 flex-1 items-center gap-1.5 text-left"
              : "flex min-w-0 flex-1 items-center gap-1.5 p-2 text-left"
          }
          onClick={onToggleExpanded}
        >
          <span
            aria-hidden
            className={
              connected
                ? "size-1.5 shrink-0 rounded-full bg-success"
                : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
            }
          />
          <span className="truncate font-medium">{title}</span>
          {summary ? <span className="truncate text-muted-foreground">· {summary}</span> : null}
        </button>
        {expanded ? (
          <Button
            size="xs"
            variant={connected ? "ghost-muted" : "outline"}
            disabled={busy}
            onClick={onToggleConnection}
          >
            {connected ? <T>Disconnect</T> : <T>Connect</T>}
          </Button>
        ) : (
          <span className="pr-1.5">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={
                connected ? gt`Disconnect ${{ device: title }}` : gt`Connect ${{ device: title }}`
              }
              title={connected ? gt`Disconnect` : gt`Connect`}
              onClick={onToggleConnection}
            >
              {connected ? <UnplugIcon /> : <PlugIcon />}
            </Button>
          </span>
        )}
      </div>
      {expanded && connected && children !== undefined ? (
        <div className="mt-2 grid gap-2">{children}</div>
      ) : null}
    </section>
  );
}

/** Direct manual equipment controls for one online rig (mount, camera, filter wheel, flat panel, focuser, guider, dome). */
export function ObservatoryManualControls({
  environmentId,
  instanceId,
  status,
  canOperate,
  controllerThreadId,
  activeThreadId,
  onAfterCommand,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly status: ObservatoryStatus;
  readonly canOperate: boolean;
  readonly controllerThreadId?: ThreadId | undefined;
  readonly activeThreadId?: ThreadId | undefined;
  readonly onAfterCommand?: (() => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const prepared = usePreparedConnection(environmentId);
  const [collapsed, setCollapsed] = useState(false);
  const [openDevices, setOpenDevices] = useState<ReadonlySet<ObservatoryDeviceKind>>(
    () => new Set(),
  );
  const [outcome, setOutcome] = useState<Outcome>({ type: "idle" });
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [durationText, setDurationText] = useState("5");
  const [gainText, setGainText] = useState("");
  const [saveCapture, setSaveCapture] = useState(true);
  const [targetTempText, setTargetTempText] = useState(() =>
    status.camera?.targetTemperatureC !== undefined
      ? String(status.camera.targetTemperatureC)
      : "-10",
  );
  const [brightnessText, setBrightnessText] = useState(() =>
    status.flatPanel !== undefined ? String(status.flatPanel.brightness) : "128",
  );
  const [focuserTargetText, setFocuserTargetText] = useState(() =>
    status.focuser !== undefined ? String(status.focuser.position) : "",
  );

  const otherControllerId =
    controllerThreadId !== undefined && controllerThreadId !== activeThreadId
      ? controllerThreadId
      : undefined;
  const controllerShell = useThreadShell(
    otherControllerId ? scopeThreadRef(environmentId, otherControllerId) : null,
  );
  const confirmNotice = otherControllerId !== undefined ? pendingConfirm : null;

  const chosen = status.devices.filter((device) => device.connected || device.name !== "");
  const findDevice = (kind: ObservatoryDeviceKind) => chosen.find((device) => device.kind === kind);
  const mountDevice = findDevice("mount");
  const cameraDevice = findDevice("camera");
  const filterWheelDevice = findDevice("filterWheel");
  const flatPanelDevice = findDevice("flatPanel");
  const focuserDevice = findDevice("focuser");
  const guiderDevice = findDevice("guider");
  const domeDevice = findDevice("dome");
  const otherDevices = chosen.filter((device) => OTHER_DEVICE_KINDS.has(device.kind));

  if (chosen.length === 0) return null;

  const send = (command: ObservatoryEquipmentCommand, done: string) => {
    if (prepared._tag === "None") return;
    setPendingConfirm(null);
    setOutcome({ type: "busy" });
    void runEnvironmentSpeech(
      sendObservatoryEquipmentCommand(prepared.value, command, { instance: instanceId }),
    )
      .then((result) => {
        setOutcome(
          result.ok
            ? { type: "done", message: result.message || done }
            : { type: "failed", message: result.detail },
        );
        onAfterCommand?.();
      })
      .catch(() => setOutcome({ type: "failed", message: gt`The rig could not be reached.` }));
  };

  const requestCommand = (command: ObservatoryEquipmentCommand, done: string) => {
    if (otherControllerId !== undefined && !isImmediateEquipmentStop(command)) {
      setPendingConfirm({ run: () => send(command, done) });
      return;
    }
    send(command, done);
  };

  const anyDisconnected = chosen.some((device) => !device.connected);

  // One device at a time, like NINA's own Connect All, so one failure doesn't stop the rest.
  const setAllConnected = async (connect: boolean) => {
    if (prepared._tag === "None") return;
    setPendingConfirm(null);
    setOutcome({ type: "busy" });
    const failed: string[] = [];
    for (const device of chosen.filter((candidate) => candidate.connected !== connect)) {
      const label = resolve(DEVICE_LABELS[device.kind]);
      try {
        const result = await runEnvironmentSpeech(
          sendObservatoryEquipmentCommand(
            prepared.value,
            { target: "device", kind: device.kind, action: connect ? "connect" : "disconnect" },
            { instance: instanceId },
          ),
        );
        if (!result.ok) failed.push(`${label}: ${result.detail}`);
      } catch {
        failed.push(label);
      }
    }
    setOutcome(
      failed.length > 0
        ? {
            type: "failed",
            message: gt`Some devices did not respond: ${{ devices: failed.join("; ") }}`,
          }
        : {
            type: "done",
            message: connect ? gt`Connected all devices.` : gt`Disconnected all devices.`,
          },
    );
    onAfterCommand?.();
  };

  const requestAllConnected = (connect: boolean) => {
    const run = () => void setAllConnected(connect);
    if (otherControllerId !== undefined) {
      setPendingConfirm({ run });
      return;
    }
    run();
  };

  const toggleDevice = (kind: ObservatoryDeviceKind) => {
    setOpenDevices((current) => {
      const next = new Set(current);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  const toggleConnection = (kind: ObservatoryDeviceKind, connected: boolean) => {
    const label = resolve(DEVICE_LABELS[kind]);
    requestCommand(
      { target: "device", kind, action: connected ? "disconnect" : "connect" },
      connected ? gt`Disconnected ${{ device: label }}.` : gt`Connected ${{ device: label }}.`,
    );
  };

  const busy = outcome.type === "busy" || !canOperate;
  const filterItems = withFilterKeys(status.filters ?? []);

  const captureImage = () => {
    const durationSec = parsePositiveNumber(durationText);
    if (durationSec === null) {
      setOutcome({ type: "failed", message: gt`Exposure duration must be greater than 0 s.` });
      return;
    }
    const gain = parseOptionalNonNegativeInt(gainText);
    if (gain === null) {
      setOutcome({ type: "failed", message: gt`Gain must be a whole number of 0 or greater.` });
      return;
    }
    requestCommand(
      {
        target: "camera",
        action: "capture",
        durationSec,
        ...(gain === undefined ? {} : { gain }),
        save: saveCapture,
      },
      gt`Capture started.`,
    );
  };

  const coolCamera = () => {
    const temperatureC = parseCoolingTempC(targetTempText);
    if (temperatureC === null) {
      setOutcome({
        type: "failed",
        message: gt`Camera cooling temperature must be between -50 and 30 °C.`,
      });
      return;
    }
    requestCommand(
      { target: "camera", action: "cool", temperatureC },
      gt`Cooling camera to ${{ temperature: temperatureC }} °C.`,
    );
  };

  const applyFlatBrightness = () => {
    const min = status.flatPanel?.minBrightness ?? 0;
    const rawMax = status.flatPanel?.maxBrightness ?? 0;
    const max = rawMax > min ? rawMax : Infinity;
    const brightness = parseIntInRange(brightnessText, min, max);
    if (brightness === null) {
      setOutcome({
        type: "failed",
        message:
          max === Infinity
            ? gt`Brightness must be a whole number of ${{ min }} or greater.`
            : gt`Brightness must be a whole number from ${{ min }} to ${{ max }}.`,
      });
      return;
    }
    requestCommand(
      { target: "flatPanel", action: "setBrightness", brightness },
      gt`Flat panel brightness set to ${{ brightness }}.`,
    );
  };

  const moveFocuser = (position: number) => {
    setFocuserTargetText(String(position));
    requestCommand(
      { target: "focuser", action: "move", position },
      gt`Moving focuser to ${{ position }}.`,
    );
  };

  const moveFocuserInput = () => {
    const position = parseIntInRange(focuserTargetText, 0);
    if (position === null) {
      setOutcome({
        type: "failed",
        message: gt`Focuser position must be a whole number of 0 or greater.`,
      });
      return;
    }
    moveFocuser(position);
  };

  const mountSummary = status.mount?.parked
    ? gt`Parked`
    : status.mount?.slewing
      ? gt`Slewing`
      : status.mount?.tracking
        ? gt`Tracking`
        : gt`Idle`;

  const cameraSummary = [
    status.camera?.exposing ? gt`Exposing` : gt`Idle`,
    status.camera?.temperatureC === undefined
      ? null
      : `${status.camera.temperatureC.toFixed(1)} °C`,
  ]
    .filter((part) => part !== null)
    .join(" · ");

  const flatSummary = status.flatPanel
    ? [
        status.flatPanel.supportsOpenClose
          ? status.flatPanel.coverState === "open"
            ? gt`Open`
            : status.flatPanel.coverState === "closed"
              ? gt`Closed`
              : null
          : null,
        status.flatPanel.supportsOnOff
          ? status.flatPanel.lightOn
            ? gt`Light on (${{ brightness: status.flatPanel.brightness }})`
            : gt`Light off`
          : null,
      ]
        .filter((part) => part !== null)
        .join(" · ")
    : undefined;

  const focuserSummary = status.focuser
    ? status.focuser.moving
      ? gt`Moving (${{ position: status.focuser.position }})`
      : String(status.focuser.position)
    : undefined;

  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-sm"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <ChevronDownIcon
            className={
              collapsed ? "-rotate-90 size-4 text-muted-foreground" : "size-4 text-muted-foreground"
            }
          />
          <T>Manual controls</T>
        </button>
        <Button
          size="xs"
          variant={anyDisconnected ? "outline" : "ghost-muted"}
          disabled={busy}
          onClick={() => requestAllConnected(anyDisconnected)}
        >
          <PlugIcon className="size-3" />
          {anyDisconnected ? <T>Connect all</T> : <T>Disconnect all</T>}
        </Button>
        {onAfterCommand ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Refresh rig status`}
            onClick={onAfterCommand}
          >
            <RefreshCwIcon />
          </Button>
        ) : null}
      </div>

      {collapsed ? null : (
        <div className="mt-2 grid gap-2">
          {confirmNotice === null ? null : (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-surface px-2.5 py-2 text-warning-foreground text-xs"
            >
              <span>
                {controllerShell?.title ? (
                  <T>
                    <Var>{controllerShell.title}</Var> is driving this rig. Take over?
                  </T>
                ) : (
                  <T>Another chat is driving this rig. Take over?</T>
                )}
              </span>
              <span className="flex gap-1">
                <Button size="xs" variant="outline" disabled={busy} onClick={confirmNotice.run}>
                  <T>Confirm</T>
                </Button>
                <Button size="xs" variant="ghost-muted" onClick={() => setPendingConfirm(null)}>
                  <T>Cancel</T>
                </Button>
              </span>
            </div>
          )}

          <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-1.5">
            {mountDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.mount)}
                summary={mountDevice.connected ? mountSummary : undefined}
                connected={mountDevice.connected}
                expanded={openDevices.has("mount")}
                onToggleExpanded={() => toggleDevice("mount")}
                busy={busy}
                onToggleConnection={() => toggleConnection("mount", mountDevice.connected)}
              >
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand(
                        { target: "mount", action: status.mount?.parked ? "unpark" : "park" },
                        status.mount?.parked ? gt`Mount unparked.` : gt`Mount parked.`,
                      )
                    }
                  >
                    {status.mount?.parked ? <T>Unpark</T> : <T>Park</T>}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || status.mount?.parked === true}
                    onClick={() =>
                      requestCommand({ target: "mount", action: "home" }, gt`Mount homed.`)
                    }
                  >
                    <HomeIcon className="size-3" />
                    <T>Go home</T>
                  </Button>
                  <Button
                    size="xs"
                    variant={status.mount?.tracking ? "secondary" : "outline"}
                    disabled={busy || status.mount?.parked === true}
                    onClick={() =>
                      requestCommand(
                        {
                          target: "mount",
                          action: status.mount?.tracking ? "trackingOff" : "trackingOn",
                        },
                        status.mount?.tracking ? gt`Tracking stopped.` : gt`Tracking started.`,
                      )
                    }
                  >
                    <CompassIcon className="size-3" />
                    {status.mount?.tracking ? <T>Stop tracking</T> : <T>Track</T>}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      send({ target: "mount", action: "stop" }, gt`Mount slew stopped.`)
                    }
                  >
                    <SquareIcon className="size-3" />
                    <T>Stop</T>
                  </Button>
                </div>
              </DeviceSection>
            ) : null}

            {cameraDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.camera)}
                summary={cameraDevice.connected ? cameraSummary : undefined}
                connected={cameraDevice.connected}
                expanded={openDevices.has("camera")}
                onToggleExpanded={() => toggleDevice("camera")}
                busy={busy}
                onToggleConnection={() => toggleConnection("camera", cameraDevice.connected)}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="w-18">
                    <Input
                      size="compact"
                      type="number"
                      step="any"
                      font="mono"
                      aria-label={gt`Exposure duration (s)`}
                      placeholder="5"
                      disabled={busy}
                      value={durationText}
                      onChange={(event) => setDurationText(event.target.value)}
                    />
                  </div>
                  <span className="text-muted-foreground">s</span>
                  <div className="w-18">
                    <Input
                      size="compact"
                      type="number"
                      step="1"
                      font="mono"
                      aria-label={gt`Gain (optional)`}
                      placeholder={gt`Gain`}
                      disabled={busy}
                      value={gainText}
                      onChange={(event) => setGainText(event.target.value)}
                    />
                  </div>
                  <label className="flex items-center gap-1.5 text-xs">
                    <Checkbox
                      checked={saveCapture}
                      disabled={busy}
                      onCheckedChange={(checked) => setSaveCapture(checked === true)}
                    />
                    <T>Save</T>
                  </label>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || status.camera?.exposing === true}
                    onClick={captureImage}
                  >
                    <CameraIcon className="size-3" />
                    <T>Take picture</T>
                  </Button>
                  {status.camera?.exposing ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        send({ target: "camera", action: "abort" }, gt`Exposure aborted.`)
                      }
                    >
                      <SquareIcon className="size-3" />
                      <T>Abort</T>
                    </Button>
                  ) : null}
                </div>
                {status.camera?.canSetTemperature === false ? null : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="w-18">
                      <Input
                        size="compact"
                        type="number"
                        step="any"
                        font="mono"
                        aria-label={gt`Target temperature (°C)`}
                        placeholder="-10"
                        disabled={busy}
                        value={targetTempText}
                        onChange={(event) => setTargetTempText(event.target.value)}
                      />
                    </div>
                    <span className="text-muted-foreground">°C</span>
                    <Button size="xs" variant="outline" disabled={busy} onClick={coolCamera}>
                      <ThermometerSnowflakeIcon className="size-3" />
                      <T>Cool</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        requestCommand({ target: "camera", action: "warm" }, gt`Warming camera.`)
                      }
                    >
                      <T>Warm</T>
                    </Button>
                  </div>
                )}
              </DeviceSection>
            ) : null}

            {filterWheelDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.filterWheel)}
                summary={filterWheelDevice.connected ? status.currentFilter : undefined}
                connected={filterWheelDevice.connected}
                expanded={openDevices.has("filterWheel")}
                onToggleExpanded={() => toggleDevice("filterWheel")}
                busy={busy}
                onToggleConnection={() =>
                  toggleConnection("filterWheel", filterWheelDevice.connected)
                }
              >
                {filterItems.length === 0 ? (
                  <p className="text-muted-foreground">
                    <T>No filters configured in NINA.</T>
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {filterItems.map(({ key, name }) => (
                      <Button
                        key={key}
                        size="xs"
                        variant={name === status.currentFilter ? "secondary" : "outline"}
                        disabled={busy}
                        onClick={() =>
                          requestCommand(
                            { target: "filterWheel", action: "select", filter: name },
                            gt`Switched filter to ${{ filter: name }}.`,
                          )
                        }
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                )}
              </DeviceSection>
            ) : null}

            {flatPanelDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.flatPanel)}
                summary={flatPanelDevice.connected ? flatSummary || undefined : undefined}
                connected={flatPanelDevice.connected}
                expanded={openDevices.has("flatPanel")}
                onToggleExpanded={() => toggleDevice("flatPanel")}
                busy={busy}
                onToggleConnection={() => toggleConnection("flatPanel", flatPanelDevice.connected)}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {status.flatPanel?.supportsOpenClose === false ? null : (
                    <>
                      <Button
                        size="xs"
                        variant={status.flatPanel?.coverState === "open" ? "secondary" : "outline"}
                        disabled={busy}
                        onClick={() =>
                          requestCommand(
                            { target: "flatPanel", action: "openCover" },
                            gt`Flat panel cover opened.`,
                          )
                        }
                      >
                        <T>Open cover</T>
                      </Button>
                      <Button
                        size="xs"
                        variant={
                          status.flatPanel?.coverState === "closed" ? "secondary" : "outline"
                        }
                        disabled={busy}
                        onClick={() =>
                          requestCommand(
                            { target: "flatPanel", action: "closeCover" },
                            gt`Flat panel cover closed.`,
                          )
                        }
                      >
                        <T>Close cover</T>
                      </Button>
                    </>
                  )}
                  {status.flatPanel?.supportsOnOff === false ? null : (
                    <>
                      <Button
                        size="xs"
                        variant={status.flatPanel?.lightOn === true ? "secondary" : "outline"}
                        disabled={busy}
                        onClick={() =>
                          requestCommand(
                            { target: "flatPanel", action: "lightOn" },
                            gt`Flat panel light turned on.`,
                          )
                        }
                      >
                        <LightbulbIcon className="size-3" />
                        <T>Light on</T>
                      </Button>
                      <Button
                        size="xs"
                        variant={status.flatPanel?.lightOn === false ? "secondary" : "outline"}
                        disabled={busy}
                        onClick={() =>
                          requestCommand(
                            { target: "flatPanel", action: "lightOff" },
                            gt`Flat panel light turned off.`,
                          )
                        }
                      >
                        <T>Light off</T>
                      </Button>
                      <div className="w-18">
                        <Input
                          size="compact"
                          type="number"
                          step="1"
                          font="mono"
                          aria-label={gt`Flat panel brightness`}
                          placeholder="128"
                          disabled={busy}
                          value={brightnessText}
                          onChange={(event) => setBrightnessText(event.target.value)}
                        />
                      </div>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={applyFlatBrightness}
                      >
                        <T>Set brightness</T>
                      </Button>
                    </>
                  )}
                </div>
              </DeviceSection>
            ) : null}

            {focuserDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.focuser)}
                summary={focuserDevice.connected ? focuserSummary : undefined}
                connected={focuserDevice.connected}
                expanded={openDevices.has("focuser")}
                onToggleExpanded={() => toggleDevice("focuser")}
                busy={busy}
                onToggleConnection={() => toggleConnection("focuser", focuserDevice.connected)}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand(
                        { target: "focuser", action: "autofocus" },
                        gt`Autofocus started.`,
                      )
                    }
                  >
                    <T>Autofocus</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      send(
                        { target: "focuser", action: "cancelAutofocus" },
                        gt`Autofocus canceled.`,
                      )
                    }
                  >
                    <T>Cancel AF</T>
                  </Button>
                  <div className="w-22">
                    <Input
                      size="compact"
                      type="number"
                      step="1"
                      font="mono"
                      aria-label={gt`Focuser target position`}
                      placeholder={status.focuser ? String(status.focuser.position) : "0"}
                      disabled={busy}
                      value={focuserTargetText}
                      onChange={(event) => setFocuserTargetText(event.target.value)}
                    />
                  </div>
                  <Button size="xs" variant="outline" disabled={busy} onClick={moveFocuserInput}>
                    <T>Move</T>
                  </Button>
                  {status.focuser ? (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || status.focuser.position === 0}
                        onClick={() => moveFocuser(Math.max(0, status.focuser!.position - 100))}
                      >
                        -100
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => moveFocuser(status.focuser!.position + 100)}
                      >
                        +100
                      </Button>
                    </>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      send({ target: "focuser", action: "stop" }, gt`Focuser stopped.`)
                    }
                  >
                    <SquareIcon className="size-3" />
                    <T>Stop</T>
                  </Button>
                </div>
              </DeviceSection>
            ) : null}

            {guiderDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.guider)}
                connected={guiderDevice.connected}
                expanded={openDevices.has("guider")}
                onToggleExpanded={() => toggleDevice("guider")}
                busy={busy}
                onToggleConnection={() => toggleConnection("guider", guiderDevice.connected)}
              >
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand(
                        { target: "guider", action: "start", calibrate: false },
                        gt`Guiding started.`,
                      )
                    }
                  >
                    <T>Start guiding</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => send({ target: "guider", action: "stop" }, gt`Guiding stopped.`)}
                  >
                    <SquareIcon className="size-3" />
                    <T>Stop guiding</T>
                  </Button>
                </div>
              </DeviceSection>
            ) : null}

            {domeDevice ? (
              <DeviceSection
                title={resolve(DEVICE_LABELS.dome)}
                connected={domeDevice.connected}
                expanded={openDevices.has("dome")}
                onToggleExpanded={() => toggleDevice("dome")}
                busy={busy}
                onToggleConnection={() => toggleConnection("dome", domeDevice.connected)}
              >
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand({ target: "dome", action: "open" }, gt`Dome shutter opened.`)
                    }
                  >
                    <T>Open shutter</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand({ target: "dome", action: "close" }, gt`Dome shutter closed.`)
                    }
                  >
                    <T>Close shutter</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand({ target: "dome", action: "home" }, gt`Dome homed.`)
                    }
                  >
                    <HomeIcon className="size-3" />
                    <T>Home</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      requestCommand({ target: "dome", action: "park" }, gt`Dome parked.`)
                    }
                  >
                    <T>Park</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => send({ target: "dome", action: "stop" }, gt`Dome stopped.`)}
                  >
                    <SquareIcon className="size-3" />
                    <T>Stop</T>
                  </Button>
                </div>
              </DeviceSection>
            ) : null}

            {otherDevices.map((device) => (
              <DeviceSection
                key={device.kind}
                title={resolve(DEVICE_LABELS[device.kind])}
                connected={device.connected}
                expanded={openDevices.has(device.kind)}
                onToggleExpanded={() => toggleDevice(device.kind)}
                busy={busy}
                onToggleConnection={() => toggleConnection(device.kind, device.connected)}
              />
            ))}
          </div>

          {outcome.type === "done" || outcome.type === "failed" ? (
            <p
              role="status"
              className={
                outcome.type === "failed"
                  ? "text-destructive text-xs"
                  : "text-muted-foreground text-xs"
              }
            >
              {outcome.message}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
