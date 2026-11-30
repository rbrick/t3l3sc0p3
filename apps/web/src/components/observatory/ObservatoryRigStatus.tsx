import { getObservatoryStatus } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryDeviceKind, ObservatoryStatus } from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";

type LoadState =
  | { readonly type: "loading" }
  | { readonly type: "loaded"; readonly status: ObservatoryStatus }
  | { readonly type: "error" };

const StateDot = ({ active }: { readonly active: boolean }) => (
  <span
    aria-hidden
    className={
      active
        ? "size-2 shrink-0 rounded-full bg-success"
        : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
    }
  />
);

function DeviceLabel({ kind }: { readonly kind: ObservatoryDeviceKind }) {
  switch (kind) {
    case "mount":
      return <T>Mount</T>;
    case "camera":
      return <T>Imaging camera</T>;
    case "filterWheel":
      return <T>Filter wheel</T>;
    case "focuser":
      return <T>Focuser</T>;
    case "rotator":
      return <T>Rotator</T>;
    case "guider":
      return <T>Guider</T>;
    case "dome":
      return <T>Dome</T>;
    case "flatPanel":
      return <T>Flat panel</T>;
    case "switch":
      return <T>Switch</T>;
    case "weather":
      return <T>Weather</T>;
    case "safetyMonitor":
      return <T>Safety monitor</T>;
  }
}

export function ObservatoryRigStatusView(props: { readonly environmentId: EnvironmentId }) {
  const [reads, setReads] = useState(0);
  // Remounting starts a fresh read from the loading state.
  return <RigStatus key={reads} {...props} refresh={() => setReads((count) => count + 1)} />;
}

function RigStatus({
  environmentId,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [load, setLoad] = useState<LoadState>({ type: "loading" });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening the rig view reads its current state from the remote host.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getObservatoryStatus(prepared.value), { signal: abort.signal })
      .then((status) => {
        if (!abort.signal.aborted) setLoad({ type: "loaded", status });
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoad({ type: "error" });
      });
    return () => abort.abort();
  }, [prepared]);

  const header = (
    <div className="mb-3 flex items-center justify-between gap-2">
      <p className="font-medium text-sm">
        <T>Rig status</T>
      </p>
      <Button size="icon-sm" variant="ghost-muted" aria-label={gt("Refresh")} onClick={refresh}>
        <RefreshCwIcon />
      </Button>
    </div>
  );

  if (load.type !== "loaded") {
    return (
      <div className="rounded-lg border border-border/60 bg-card/40 p-3">
        {header}
        <p className="text-muted-foreground text-sm">
          {load.type === "loading" ? (
            <T>Connecting to the rig. Starting NINA can take a minute…</T>
          ) : (
            <T>The rig could not be reached.</T>
          )}
        </p>
      </div>
    );
  }
  const { status } = load;
  const chosen = status.devices.filter((device) => device.connected || device.name !== "");
  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      {header}
      <div className="mb-3 flex items-start gap-2 text-sm">
        <StateDot active={status.control.state === "online"} />
        <span className="-mt-1">
          {status.control.state === "online" ? (
            <T>
              Connected to <Var>{status.control.driver}</Var>
            </T>
          ) : status.control.state === "offline" ? (
            <span className="text-muted-foreground">{status.control.detail}</span>
          ) : (
            <span className="text-muted-foreground">
              <T>No control software is set up.</T>
            </span>
          )}
        </span>
      </div>
      {status.control.state === "online" ? (
        chosen.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            <T>No equipment is chosen in NINA's equipment tab yet.</T>
          </p>
        ) : (
          <ul className="grid gap-1.5 text-xs sm:grid-cols-2">
            {chosen.map((device) => (
              <li
                key={device.kind}
                className="flex min-w-0 items-center gap-2 rounded-md bg-muted/40 p-2"
              >
                <StateDot active={device.connected} />
                <span className="shrink-0">
                  <DeviceLabel kind={device.kind} />
                </span>
                <span className="truncate text-muted-foreground">{device.name}</span>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {status.mount || status.camera || status.safe !== undefined ? (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          {status.mount ? (
            <>
              <dt className="text-muted-foreground">
                <T>Mount position</T>
              </dt>
              <dd className="text-right font-mono">
                {status.mount.altitudeDeg.toFixed(1)}° / {status.mount.azimuthDeg.toFixed(1)}°
              </dd>
              <dt className="text-muted-foreground">
                <T>Parked</T>
              </dt>
              <dd className="text-right">{status.mount.parked ? <T>Yes</T> : <T>No</T>}</dd>
            </>
          ) : null}
          {status.camera ? (
            <>
              <dt className="text-muted-foreground">
                <T>Exposure</T>
              </dt>
              <dd className="text-right">
                {status.camera.exposing ? <T>Running</T> : <T>Idle</T>}
              </dd>
              {status.camera.temperatureC === undefined ? null : (
                <>
                  <dt className="text-muted-foreground">
                    <T>Camera temperature</T>
                  </dt>
                  <dd className="text-right">{status.camera.temperatureC.toFixed(1)} °C</dd>
                </>
              )}
            </>
          ) : null}
          {status.safe === undefined ? null : (
            <>
              <dt className="text-muted-foreground">
                <T>Conditions</T>
              </dt>
              <dd className="text-right">{status.safe ? <T>Safe</T> : <T>Unsafe</T>}</dd>
            </>
          )}
        </dl>
      ) : null}
    </div>
  );
}
