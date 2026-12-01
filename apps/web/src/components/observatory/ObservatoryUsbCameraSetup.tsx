import { useState } from "react";
import { T, useGT } from "gt-react";
import type { EnvironmentId, ObservatoryCameraDevice } from "@t3tools/contracts";
import { controlObservatoryCameraServer } from "@t3tools/client-runtime/observatory/status";
import { usePreparedConnection } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { Button } from "../ui/button";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";

export function ObservatoryUsbCameraSetup({
  environmentId,
  deviceId,
  disabled,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly deviceId: string;
  readonly disabled: boolean;
  readonly onSelect: (id: string, driver: "usb" | "zwo") => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [devices, setDevices] = useState<ReadonlyArray<typeof ObservatoryCameraDevice.Type> | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scan = () => {
    if (prepared._tag === "None") return;
    setBusy(true);
    setError(null);
    void runEnvironmentSpeech(controlObservatoryCameraServer(prepared.value, "devices"))
      .then((result) => {
        if (result.detail) setError(result.detail);
        else setDevices(result.devices ?? []);
      })
      .catch(() => setError(gt("Could not list cameras.")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="grid gap-2">
      <Button size="sm" variant="outline" disabled={disabled || busy} onClick={scan}>
        {busy ? <T>Preparing camera list…</T> : <T>Find cameras</T>}
      </Button>
      {devices && devices.length > 0 ? (
        <Select
          items={devices.map((device) => ({ value: device.id, label: device.name }))}
          value={deviceId || null}
          onValueChange={(value) => {
            if (value !== null)
              onSelect(value, devices.find((device) => device.id === value)?.driver ?? "usb");
          }}
          disabled={disabled || busy}
        >
          <SelectTrigger aria-label={gt("Pier camera device")}>
            <SelectValue placeholder={gt("Choose a camera")} />
          </SelectTrigger>
          <SelectPopup>
            {devices.map((device) => (
              <SelectItem key={device.id} value={device.id}>
                {device.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {devices?.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>
            No cameras found. For ZWO ASI cameras, install NINA or set Camera SDK location under
            Advanced camera settings.
          </T>
        </p>
      ) : null}
      {deviceId && devices === null ? (
        <p className="text-muted-foreground text-sm">
          <T>A camera is selected. Find cameras to change it.</T>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
