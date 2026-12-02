import { resolveObservatoryTarget } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  fieldOfView,
  project,
  sensorCorners,
  unproject,
  type PlaneOffset,
  type SkyPoint,
} from "@t3tools/observatory-core/framing";
import { T, useGT, Var } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useRef, useState, type PointerEvent } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useObservatoryStatus } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** Cutouts are requested square at this size; the overlay shares the same coordinates. */
const VIEW_PX = 600;
const ZOOMS = [1.5, 2.5, 4] as const;
/** A frame dragged this far from the middle recenters the survey image around it. */
const RECENTER_FRACTION = 0.3;

export interface Framing {
  readonly targetName?: string;
  readonly raDeg: number;
  readonly decDeg: number;
  readonly positionAngleDeg: number;
}

/** A DSS2 color cutout from CDS's hips2fits service, north up and east left. */
const surveyUrl = (center: SkyPoint, fovDeg: number) =>
  `https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${new URLSearchParams({
    hips: "CDS/P/DSS2/color",
    width: String(VIEW_PX),
    height: String(VIEW_PX),
    fov: fovDeg.toFixed(4),
    projection: "TAN",
    coordsys: "icrs",
    ra: center.raDeg.toFixed(5),
    dec: center.decDeg.toFixed(5),
    format: "jpg",
  })}`;

/**
 * Frames a target with the rig's own field of view over sky survey imagery: drag the sensor
 * outline to move the center, and rotate it to set the position angle.
 */
export function ObservatoryFraming({
  environmentId,
  instanceId,
  value,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly value: Framing | null;
  readonly onChange: (framing: Framing) => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const load = useObservatoryStatus(environmentId, true, instanceId);
  const optics = load.type === "loaded" ? load.status.optics : undefined;
  const fov = optics ? fieldOfView(optics) : undefined;
  const [query, setQuery] = useState(value?.targetName ?? "");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(2.5);
  const [view, setView] = useState<SkyPoint | null>(
    value ? { raDeg: value.raDeg, decDeg: value.decDeg } : null,
  );
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ startX: number; startY: number; start: PlaneOffset } | null>(null);

  if (fov === undefined) {
    return (
      <p className="text-muted-foreground text-xs">
        <T>
          Framing needs the rig's camera and focal length. Connect the camera in NINA and set the
          telescope's focal length in its profile.
        </T>
      </p>
    );
  }

  const viewFovDeg = Math.max(fov.widthDeg, fov.heightDeg) * zoom;
  const fovLabel = `${fov.widthDeg.toFixed(2)}° × ${fov.heightDeg.toFixed(2)}°, ${fov.arcsecPerPx.toFixed(2)}″/px`;
  // Tangent-plane degrees per image pixel, matching the cutout's TAN projection.
  const planePerPx = (2 * Math.tan((viewFovDeg / 2) * (Math.PI / 180))) / (Math.PI / 180) / VIEW_PX;
  const toPx = (offset: PlaneOffset) => ({
    x: VIEW_PX / 2 - offset.east / planePerPx,
    y: VIEW_PX / 2 - offset.north / planePerPx,
  });
  const toPlane = (x: number, y: number): PlaneOffset => ({
    east: (VIEW_PX / 2 - x) * planePerPx,
    north: (VIEW_PX / 2 - y) * planePerPx,
  });

  const search = () => {
    const name = query.trim();
    if (name === "" || prepared._tag === "None") return;
    setSearching(true);
    setSearchError(null);
    void runEnvironmentSpeech(
      resolveObservatoryTarget(prepared.value, name, { instance: instanceId }),
    )
      .then((target) => {
        setView({ raDeg: target.raDeg, decDeg: target.decDeg });
        onChange({
          targetName: target.name,
          raDeg: target.raDeg,
          decDeg: target.decDeg,
          positionAngleDeg: value?.positionAngleDeg ?? 0,
        });
      })
      .catch(() => setSearchError(gt("No catalog object matches that name.")))
      .finally(() => setSearching(false));
  };

  // Not a <form>: the wizard sits inside the sequence editor's form, and a nested form submits
  // the page instead.
  const searchRow = (
    <div className="flex gap-2">
      <Input
        aria-label={gt("Find a target")}
        placeholder={gt("Find a target, e.g. M31 or Soul Nebula")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          search();
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={searching} onClick={search}>
        <SearchIcon className="size-3.5" />
        <T>Find</T>
      </Button>
    </div>
  );

  if (value === null || view === null) {
    return (
      <div className="grid gap-2">
        {searchRow}
        {searchError ? <p className="text-destructive text-xs">{searchError}</p> : null}
      </div>
    );
  }

  const frame = { raDeg: value.raDeg, decDeg: value.decDeg };
  const center = toPx(project(view, frame));
  const outline = sensorCorners(fov, value.positionAngleDeg)
    .map((corner) => toPx(project(view, unproject(frame, corner))))
    .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(" ");

  const viewBoxPoint = (event: PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * VIEW_PX,
      y: ((event.clientY - rect.top) / rect.height) * VIEW_PX,
    };
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = viewBoxPoint(event);
    drag.current = { startX: point.x, startY: point.y, start: project(view, frame) };
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (drag.current === null) return;
    const point = viewBoxPoint(event);
    const startPx = toPx(drag.current.start);
    const next = unproject(
      view,
      toPlane(startPx.x + point.x - drag.current.startX, startPx.y + point.y - drag.current.startY),
    );
    onChange({ ...value, raDeg: next.raDeg, decDeg: next.decDeg });
  };
  const onPointerUp = () => {
    drag.current = null;
    if (Math.hypot(center.x - VIEW_PX / 2, center.y - VIEW_PX / 2) > VIEW_PX * RECENTER_FRACTION) {
      setView(frame);
    }
  };

  return (
    <div className="grid gap-2">
      {searchRow}
      {searchError ? <p className="text-destructive text-xs">{searchError}</p> : null}
      <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-border/60 bg-black">
        <img
          src={surveyUrl(view, viewFovDeg)}
          alt=""
          className="absolute inset-0 size-full object-cover"
          draggable={false}
        />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VIEW_PX} ${VIEW_PX}`}
          className="absolute inset-0 size-full cursor-move touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <polygon
            points={outline}
            className="fill-primary/10 stroke-primary"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          <circle cx={center.x} cy={center.y} r={4} className="fill-primary" />
          <text x={8} y={20} className="fill-white/80 text-sm">
            N ↑ E ←
          </text>
        </svg>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex flex-1 items-center gap-2">
          <T>Rotation</T>
          <input
            type="range"
            min={0}
            max={359}
            step={1}
            className="min-w-24 flex-1"
            value={Math.round(value.positionAngleDeg)}
            onChange={(event) =>
              onChange({ ...value, positionAngleDeg: Number(event.target.value) })
            }
          />
          <span className="w-10 text-right font-mono tabular-nums">
            {Math.round(value.positionAngleDeg)}°
          </span>
        </label>
        <div className="flex gap-1">
          {ZOOMS.map((option) => (
            <Button
              key={option}
              type="button"
              size="xs"
              variant={option === zoom ? "secondary" : "ghost-muted"}
              aria-pressed={option === zoom}
              onClick={() => setZoom(option)}
            >
              {option}×
            </Button>
          ))}
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        <T>
          Field <Var>{fovLabel}</Var> · sky imagery: DSS2 via CDS
        </T>
      </p>
    </div>
  );
}
