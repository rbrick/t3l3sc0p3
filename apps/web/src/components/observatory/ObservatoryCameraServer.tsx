import { useEffect, useState } from "react";
import { T } from "gt-react";
import type { EnvironmentId, ObservatoryCameraServerStatus } from "@t3tools/contracts";
import { controlObservatoryCameraServer } from "@t3tools/client-runtime/observatory/status";

import { refreshObservatoryStatus } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { Button } from "../ui/button";
import { ObservatoryCameraPreview } from "./ObservatoryCameraPreview";

export function ObservatoryCameraServer({
  environmentId,
  instanceId,
  canOperate,
  preview = false,
  cameraConfigured = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly canOperate: boolean;
  readonly preview?: boolean;
  readonly cameraConfigured?: boolean;
}) {
  const prepared = usePreparedConnection(environmentId);
  const [status, setStatus] = useState<ObservatoryCameraServerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks the host-owned camera process, including unexpected exits.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    let pending = false;
    const read = () => {
      if (pending) return;
      pending = true;
      void runEnvironmentSpeech(
        controlObservatoryCameraServer(prepared.value, "status", { instance: instanceId }),
        {
          signal: abort.signal,
        },
      )
        .then((next) => {
          if (!abort.signal.aborted) {
            setStatus(next);
            setError(false);
          }
        })
        .catch(() => {
          if (!abort.signal.aborted) setError(true);
        })
        .finally(() => {
          pending = false;
        });
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [instanceId, prepared]);

  const command = (action: "start" | "stop" | "download") => {
    if (prepared._tag === "None") return;
    setBusy(true);
    setError(false);
    void runEnvironmentSpeech(
      controlObservatoryCameraServer(prepared.value, action, { instance: instanceId }),
    )
      .then((next) => {
        setStatus(next);
        // Rig status only reports a pier camera while its server runs; show the camera button now.
        refreshObservatoryStatus(environmentId, instanceId);
      })
      .catch(() => setError(true))
      .finally(() => setBusy(false));
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {status?.installed === false ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!canOperate || busy}
            onClick={() => command("download")}
          >
            <T>Download RTSP server</T>
          </Button>
        ) : null}
        <span className="text-muted-foreground text-sm">
          {status?.running ? <T>Local RTSP server running</T> : <T>Local RTSP server stopped</T>}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!canOperate || busy || status === null}
          onClick={() => command(status?.running ? "stop" : "start")}
        >
          {busy ? (
            <T>Working…</T>
          ) : status?.running ? (
            <T>Stop RTSP server</T>
          ) : (
            <T>Start RTSP server</T>
          )}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          <T>Could not reach the camera server controls.</T>
        </p>
      ) : null}
      {status?.detail ? (
        <p role="status" className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
          {status.detail}
        </p>
      ) : null}
      {preview && (status?.running || cameraConfigured) ? (
        <ObservatoryCameraPreview key={String(status?.running)} environmentId={environmentId} />
      ) : null}
    </div>
  );
}
