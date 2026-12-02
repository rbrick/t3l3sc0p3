import { getObservatoryGuiding } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryGuiding } from "@t3tools/contracts";
import { T, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import Svg, { Line, Path } from "react-native-svg";

import { AppText } from "../../components/ui/AppText";
import { runMobileObservatoryEffect } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";

const GUIDING_REFRESH_MS = 6_000;
const SVG_WIDTH = 320;
const SVG_HEIGHT = 120;

function buildPath(values: ReadonlyArray<number>, limit: number, step: number): string {
  if (values.length === 0) return "";
  return values
    .map((value, index) => {
      const clamped = Math.max(-limit, Math.min(limit, value));
      const x = (index * step).toFixed(1);
      const y = (SVG_HEIGHT / 2 - (clamped / limit) * (SVG_HEIGHT / 2)).toFixed(1);
      return `${index === 0 ? "M" : "L"}${x},${y}`;
    })
    .join(" ");
}

export function MobileGuideGraph({
  environmentId,
  instanceId,
  active,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly active: boolean;
}) {
  const prepared = usePreparedConnection(environmentId);
  const [guiding, setGuiding] = useState<ObservatoryGuiding | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls external PHD2 guiding history while the screen is active.
  useEffect(() => {
    if (!active || prepared._tag === "None") return;
    const abort = new AbortController();
    let inFlight = false;

    const read = () => {
      if (abort.signal.aborted || inFlight) return;
      inFlight = true;
      void runMobileObservatoryEffect(
        getObservatoryGuiding(prepared.value, { instance: instanceId }),
        { signal: abort.signal },
      )
        .then((res) => {
          if (!abort.signal.aborted) setGuiding(res.guiding ?? null);
        })
        .catch(() => {
          // Retain last graph points during transient polling hiccups.
        })
        .finally(() => {
          inFlight = false;
        });
    };

    read();
    const timer = setInterval(read, GUIDING_REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [active, instanceId, prepared]);

  if (guiding === null) return null;

  const { steps, rmsArcsec } = guiding;
  const peak = Math.max(
    ...steps.flatMap((step) => [Math.abs(step.raArcsec), Math.abs(step.decArcsec)]),
    0,
  );
  const limit = Math.max(2, Math.ceil(peak));
  const stepWidth = steps.length > 1 ? SVG_WIDTH / (steps.length - 1) : 0;
  const raPath = buildPath(
    steps.map((point) => point.raArcsec),
    limit,
    stepWidth,
  );
  const decPath = buildPath(
    steps.map((point) => point.decArcsec),
    limit,
    stepWidth,
  );

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <AppText textRole="headline" className="font-t3-semibold text-foreground">
          <T>Guiding</T>
        </AppText>
        {guiding.state ? (
          <AppText textRole="caption" className="text-foreground-muted">
            {guiding.state}
          </AppText>
        ) : null}
      </View>

      <View className="flex-row flex-wrap items-center gap-4">
        <View className="flex-row items-center gap-1.5">
          <View className="h-0.5 w-3 rounded" style={{ backgroundColor: "#38bdf8" }} />
          <AppText textRole="caption" className="text-foreground">
            <T>
              RA <Var>{rmsArcsec.ra.toFixed(2)}</Var>″
            </T>
          </AppText>
        </View>
        <View className="flex-row items-center gap-1.5">
          <View className="h-0.5 w-3 rounded" style={{ backgroundColor: "#f43f5e" }} />
          <AppText textRole="caption" className="text-foreground">
            <T>
              Dec <Var>{rmsArcsec.dec.toFixed(2)}</Var>″
            </T>
          </AppText>
        </View>
        <AppText textRole="caption" className="text-foreground-muted">
          <T>
            Total RMS <Var>{rmsArcsec.total.toFixed(2)}</Var>″
          </T>
        </AppText>
      </View>

      <View className="overflow-hidden rounded-xl bg-subtle p-1">
        <Svg viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`} width="100%" height={120}>
          <Line
            x1={0}
            x2={SVG_WIDTH}
            y1={SVG_HEIGHT / 2}
            y2={SVG_HEIGHT / 2}
            stroke="#71717a"
            strokeOpacity={0.4}
            strokeWidth={1}
          />
          {steps.map((point, index) =>
            point.dither ? (
              <Line
                // oxlint-disable-next-line react/no-array-index-key -- Guide steps are positional samples within the rolling window.
                key={index}
                x1={index * stepWidth}
                x2={index * stepWidth}
                y1={0}
                y2={SVG_HEIGHT}
                stroke="#71717a"
                strokeOpacity={0.5}
                strokeDasharray="3 3"
                strokeWidth={1}
              />
            ) : null,
          )}
          {raPath ? <Path d={raPath} fill="none" stroke="#38bdf8" strokeWidth={1.75} /> : null}
          {decPath ? <Path d={decPath} fill="none" stroke="#f43f5e" strokeWidth={1.75} /> : null}
        </Svg>
      </View>
    </View>
  );
}
