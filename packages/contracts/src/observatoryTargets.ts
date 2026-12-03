import * as Schema from "effect/Schema";

export const ObservatoryTargetKind = Schema.Literals([
  "galaxy",
  "openCluster",
  "globularCluster",
  "clusterNebula",
  "planetary",
  "emission",
  "reflection",
  "nebula",
  "dark",
  "snr",
]);
export type ObservatoryTargetKind = typeof ObservatoryTargetKind.Type;

export const ObservatoryTargetSort = Schema.Literals(["best", "altitude", "size", "time"]);
export type ObservatoryTargetSort = typeof ObservatoryTargetSort.Type;

/** A catalog object with where it is in the rig's sky. */
export const ObservatoryTargetCandidate = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  kind: ObservatoryTargetKind,
  raDeg: Schema.Number,
  decDeg: Schema.Number,
  majorArcmin: Schema.Number,
  minorArcmin: Schema.Number,
  magnitude: Schema.optionalKey(Schema.Number),
  aliases: Schema.Array(Schema.String),
  altitudeDeg: Schema.Number,
  azimuthDeg: Schema.Number,
  minutesUp: Schema.Number.annotate({
    description: "Dark minutes left tonight above the minimum altitude.",
  }),
  fill: Schema.optionalKey(
    Schema.Number.annotate({
      description: "Long axis over the sensor's short side: about 0.2-1.4 frames well.",
    }),
  ),
  moonSeparationDeg: Schema.Number,
});
export type ObservatoryTargetCandidate = typeof ObservatoryTargetCandidate.Type;

export const ObservatoryTargets = Schema.Struct({
  evaluatedAt: Schema.String.annotate({ description: "Now, or dusk when it isn't dark yet." }),
  dark: Schema.optionalKey(Schema.Struct({ start: Schema.String, end: Schema.String })),
  moon: Schema.Struct({ illumination: Schema.Number, altitudeDeg: Schema.Number }),
  fov: Schema.optionalKey(Schema.Struct({ widthDeg: Schema.Number, heightDeg: Schema.Number })),
  targets: Schema.Array(ObservatoryTargetCandidate),
  total: Schema.Int,
  /** Why nothing could be listed, such as the mount's site being unknown. */
  problem: Schema.optionalKey(Schema.String),
});
export type ObservatoryTargets = typeof ObservatoryTargets.Type;
