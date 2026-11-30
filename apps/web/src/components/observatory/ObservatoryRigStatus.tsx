import { getObservatoryRigStatus } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryRigStatus } from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";

type LoadState =
  | { readonly type: "loading" }
  | { readonly type: "loaded"; readonly status: ObservatoryRigStatus }
  | { readonly type: "error" };

const StateDot = ({ active }: { readonly active: boolean }) => (
  <span
    aria-hidden
    className={
      active ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-muted-foreground/40"
    }
  />
);

export function ObservatoryRigStatusView(props: {
  readonly environmentId: EnvironmentId;
  readonly rigId: string;
}) {
  const [reads, setReads] = useState(0);
  // Remounting starts a fresh read from the loading state.
  return <RigStatus key={reads} {...props} refresh={() => setReads((count) => count + 1)} />;
}

function RigStatus({
  environmentId,
  rigId,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly rigId: string;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [load, setLoad] = useState<LoadState>({ type: "loading" });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening a rig viewer reads its current state from the remote observatory.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getObservatoryRigStatus(prepared.value, rigId), {
      signal: abort.signal,
    })
      .then((status) => {
        if (!abort.signal.aborted) setLoad({ type: "loaded", status });
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoad({ type: "error" });
      });
    return () => abort.abort();
  }, [prepared, rigId]);

  if (load.type !== "loaded") {
    return (
      <div className="flex min-h-24 items-center justify-center rounded-lg border border-border/60 p-4 text-muted-foreground text-sm">
        {load.type === "loading" ? (
          <T>Reading telescope status…</T>
        ) : (
          <div className="flex items-center gap-2">
            <T>Telescope status is unavailable.</T>
            <Button size="compact" variant="outline" onClick={refresh}>
              <T>Retry</T>
            </Button>
          </div>
        )}
      </div>
    );
  }
  const { status } = load;
  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <p className="font-medium text-sm">{status.rig.name}</p>
          <p className="text-muted-foreground text-xs">{status.driver}</p>
        </div>
        <Button size="icon-sm" variant="ghost-muted" aria-label={gt("Refresh")} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <div className="flex items-center gap-2 rounded-md bg-muted/40 p-2">
          <StateDot active={status.mount.connected} />
          <T>Mount</T>
        </div>
        <div className="flex items-center gap-2 rounded-md bg-muted/40 p-2">
          <StateDot active={status.camera.connected} />
          <T>Imaging camera</T>
        </div>
        <div className="flex items-center gap-2 rounded-md bg-muted/40 p-2">
          <StateDot active={status.pierCamera.state === "online"} />
          <T>Pier camera</T>
        </div>
        <div className="flex items-center gap-2 rounded-md bg-muted/40 p-2">
          <StateDot active={status.safe === true} />
          {status.safe === undefined ? (
            <T>No safety monitor</T>
          ) : status.safe ? (
            <T>Safe</T>
          ) : (
            <T>Unsafe</T>
          )}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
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
        <dt className="text-muted-foreground">
          <T>Exposure</T>
        </dt>
        <dd className="text-right">{status.camera.exposing ? <T>Running</T> : <T>Idle</T>}</dd>
        {status.camera.temperatureC === undefined ? null : (
          <>
            <dt className="text-muted-foreground">
              <T>Camera temperature</T>
            </dt>
            <dd className="text-right">{status.camera.temperatureC.toFixed(1)} °C</dd>
          </>
        )}
      </dl>
    </div>
  );
}
