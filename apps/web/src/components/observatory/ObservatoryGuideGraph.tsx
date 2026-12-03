import { getObservatoryGuiding } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryGuiding } from "@t3tools/contracts";
import { T, Var } from "gt-react";
import { useEffect, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";

/** PHD2 reports a step every few seconds; polling faster would only redraw the same points. */
const REFRESH_MS = 5_000;
/** Collapsed cards poll for every rig at once, so they refresh less often. */
const COMPACT_REFRESH_MS = 15_000;
const WIDTH = 600;
const HEIGHT = 160;

const polyline = (values: ReadonlyArray<number>, limit: number, step: number): string =>
  values
    .map((value, index) => {
      const clamped = Math.max(-limit, Math.min(limit, value));
      return `${(index * step).toFixed(1)},${(HEIGHT / 2 - (clamped / limit) * (HEIGHT / 2)).toFixed(1)}`;
    })
    .join(" ");

function Graph({
  guiding,
  compact,
}: {
  readonly guiding: ObservatoryGuiding;
  readonly compact: boolean;
}) {
  const { steps, rmsArcsec } = guiding;
  const peak = Math.max(
    ...steps.flatMap((step) => [Math.abs(step.raArcsec), Math.abs(step.decArcsec)]),
    0,
  );
  // Whole arcseconds keep the scale steady between refreshes; never tighter than ±2".
  const limit = Math.max(2, Math.ceil(peak));
  const step = steps.length > 1 ? WIDTH / (steps.length - 1) : 0;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {compact ? null : (
          <>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded bg-info" />
              <T>
                RA <Var>{rmsArcsec.ra.toFixed(2)}</Var>″
              </T>
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded bg-destructive" />
              <T>
                Dec <Var>{rmsArcsec.dec.toFixed(2)}</Var>″
              </T>
            </span>
          </>
        )}
        <span className="text-muted-foreground">
          <T>
            Total RMS <Var>{rmsArcsec.total.toFixed(2)}</Var>″
          </T>
        </span>
        {compact || guiding.state === undefined ? null : (
          <span className="ml-auto text-muted-foreground">{guiding.state}</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className={
          compact ? "h-14 w-full rounded-md bg-muted/40" : "h-40 w-full rounded-md bg-muted/40"
        }
        role="img"
      >
        <line
          x1={0}
          x2={WIDTH}
          y1={HEIGHT / 2}
          y2={HEIGHT / 2}
          className="stroke-muted-foreground/40"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        {steps.map((point, index) =>
          point.dither ? (
            <line
              // oxlint-disable-next-line react/no-array-index-key -- Guide steps have no identity beyond their position in the window.
              key={index}
              x1={index * step}
              x2={index * step}
              y1={0}
              y2={HEIGHT}
              className="stroke-muted-foreground/50"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          ) : null,
        )}
        <polyline
          points={polyline(
            steps.map((point) => point.raArcsec),
            limit,
            step,
          )}
          fill="none"
          className="stroke-info"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={polyline(
            steps.map((point) => point.decArcsec),
            limit,
            step,
          )}
          fill="none"
          className="stroke-destructive"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {compact ? null : (
        <p className="text-muted-foreground text-xs">
          <T>
            ±<Var>{limit}</Var>″ · last <Var>{steps.length}</Var> steps
          </T>
        </p>
      )}
    </div>
  );
}

/** The rig's guide error over its recent steps, as NINA reports it. */
export function ObservatoryGuideGraph({
  environmentId,
  instanceId,
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  /** A small graph for a collapsed rig card, shown only while the guider is guiding. */
  readonly compact?: boolean;
}) {
  const prepared = usePreparedConnection(environmentId);
  const [guiding, setGuiding] = useState<ObservatoryGuiding | null | undefined>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the remote rig's guider while this card is open.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    const read = () =>
      void runEnvironmentSpeech(getObservatoryGuiding(prepared.value, { instance: instanceId }), {
        signal: abort.signal,
      })
        .then((result) => {
          if (!abort.signal.aborted) setGuiding(result.guiding ?? null);
        })
        .catch(() => {
          if (!abort.signal.aborted) setGuiding(null);
        });
    read();
    const timer = window.setInterval(read, compact ? COMPACT_REFRESH_MS : REFRESH_MS);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [compact, instanceId, prepared]);

  if (compact) {
    const guidingNow =
      guiding != null &&
      guiding.steps.length > 0 &&
      (guiding.state === undefined || guiding.state.toLowerCase() === "guiding");
    return guidingNow ? <Graph guiding={guiding} compact /> : null;
  }

  return (
    <section className="grid gap-2 rounded-lg border border-border/60 bg-card/40 p-3">
      <p className="font-medium text-sm">
        <T>Guiding</T>
      </p>
      {guiding === undefined ? null : guiding === null || guiding.steps.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>No guide data. Connect a guider in NINA and start guiding.</T>
        </p>
      ) : (
        <Graph guiding={guiding} compact={false} />
      )}
    </section>
  );
}
