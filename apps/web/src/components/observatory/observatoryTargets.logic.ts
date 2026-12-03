import type { ObservatoryTargetCandidate, ObservatoryTargetKind } from "@t3tools/contracts";
import { msg } from "gt-react";

/** What a target card needs; the chat's `t3-targets` block carries this much. */
export interface TargetSummary {
  readonly id: string;
  readonly name?: string | undefined;
  readonly kind: ObservatoryTargetKind;
  readonly raDeg: number;
  readonly decDeg: number;
  readonly sizeArcmin: number;
  readonly altitudeDeg: number;
  readonly hoursUp: number;
  readonly fill?: number | undefined;
}

export interface FieldSize {
  readonly widthDeg: number;
  readonly heightDeg: number;
}

export const summarizeTarget = (target: ObservatoryTargetCandidate): TargetSummary => ({
  id: target.id,
  name: target.name,
  kind: target.kind,
  raDeg: target.raDeg,
  decDeg: target.decDeg,
  sizeArcmin: target.majorArcmin,
  altitudeDeg: target.altitudeDeg,
  hoursUp: target.minutesUp / 60,
  fill: target.fill,
});

export const TARGET_KIND_LABELS: Record<ObservatoryTargetKind, string> = {
  galaxy: msg("Galaxy"),
  openCluster: msg("Open cluster"),
  globularCluster: msg("Globular cluster"),
  clusterNebula: msg("Cluster and nebula"),
  planetary: msg("Planetary nebula"),
  emission: msg("Emission nebula"),
  reflection: msg("Reflection nebula"),
  nebula: msg("Nebula"),
  dark: msg("Dark nebula"),
  snr: msg("Supernova remnant"),
};

export const TARGET_KIND_GROUPS: ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly kinds: ReadonlyArray<ObservatoryTargetKind>;
}> = [
  { key: "all", label: msg("All"), kinds: [] },
  { key: "emission", label: msg("Emission"), kinds: ["emission", "nebula", "clusterNebula"] },
  { key: "galaxy", label: msg("Galaxies"), kinds: ["galaxy"] },
  { key: "reflection", label: msg("Reflection"), kinds: ["reflection"] },
  { key: "dark", label: msg("Dark"), kinds: ["dark"] },
  { key: "planetary", label: msg("Planetary"), kinds: ["planetary"] },
  { key: "cluster", label: msg("Clusters"), kinds: ["openCluster", "globularCluster"] },
  { key: "snr", label: msg("Remnants"), kinds: ["snr"] },
];

const PREVIEW_WIDTH_PX = 320;

/**
 * A DSS2 color cutout from CDS's hips2fits service, north up. With the rig's field of view it
 * shows the target as the camera would; otherwise a field a few times the target's size.
 */
export const targetPreviewUrl = (target: TargetSummary, fov: FieldSize | undefined) => {
  const widthDeg = fov?.widthDeg ?? Math.max((target.sizeArcmin * 2.5) / 60, 0.3);
  const aspect = fov === undefined ? 2 / 3 : fov.heightDeg / fov.widthDeg;
  return `https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${new URLSearchParams({
    hips: "CDS/P/DSS2/color",
    width: String(PREVIEW_WIDTH_PX),
    height: String(Math.round(PREVIEW_WIDTH_PX * aspect)),
    fov: widthDeg.toFixed(4),
    projection: "TAN",
    coordsys: "icrs",
    ra: target.raDeg.toFixed(5),
    dec: target.decDeg.toFixed(5),
    format: "jpg",
  })}`;
};

export const previewAspect = (fov: FieldSize | undefined) =>
  fov === undefined ? 3 / 2 : fov.widthDeg / fov.heightDeg;

/** Agent-facing text, so it stays in English like the rest of the prompt it joins. */
export const imageTargetPrompt = (target: TargetSummary) =>
  `Plan tonight's imaging of ${target.name ? `${target.name} (${target.id})` : target.id} at RA ${target.raDeg.toFixed(4)}°, Dec ${target.decDeg.toFixed(4)}°.`;
