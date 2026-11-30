import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Site } from "./planner.ts";
import type { Target } from "./target.ts";

export class ObservatoryDriverError extends Schema.TaggedError<
  ObservatoryDriverError,
  { readonly brand: unique symbol }
>()("ObservatoryDriverError", {
  operation: Schema.String,
  detail: Schema.String,
  /** Unreachable means the control software is off or the network is down, not a refusal. */
  reason: Schema.Literals(["unreachable", "refused", "notConfigured"]),
}) {
  override get message(): string {
    return `${this.operation}: ${this.detail}`;
  }
}

export const DEVICE_KINDS = [
  "mount",
  "camera",
  "filterWheel",
  "focuser",
  "rotator",
  "guider",
  "dome",
  "flatPanel",
  "switch",
  "weather",
  "safetyMonitor",
] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export interface DeviceState {
  readonly kind: DeviceKind;
  readonly connected: boolean;
  /** Empty when the control software has no device of this kind chosen. */
  readonly name: string;
}

export interface ObservatoryStatus {
  readonly driver: string;
  readonly devices: ReadonlyArray<DeviceState>;
  readonly site: Site | undefined;
  readonly mount: {
    readonly connected: boolean;
    readonly raDeg: number;
    readonly decDeg: number;
    readonly altitudeDeg: number;
    readonly azimuthDeg: number;
    readonly sideOfPier: "east" | "west" | "unknown";
    readonly parked: boolean;
    readonly tracking: boolean;
    readonly slewing: boolean;
  };
  readonly camera: {
    readonly connected: boolean;
    readonly name: string;
    readonly temperatureC: number | undefined;
    readonly exposing: boolean;
  };
  readonly filters: ReadonlyArray<string>;
  /** Undefined when no safety monitor is connected; unattended runs should then be refused. */
  readonly safe: boolean | undefined;
}

export type MountAction =
  | { readonly action: "park" }
  | { readonly action: "unpark" }
  | { readonly action: "stop" }
  | { readonly action: "slew"; readonly target: Target; readonly center: boolean };

export interface SequenceEdit {
  /** A driver-specific path into the loaded sequence, as `readSequence` shows it. */
  readonly path: string;
  readonly value: string;
}

/**
 * One control backend (NINA, Ekos, INDI, ASCOM Alpaca, ASIAIR). Backends without a sequencer
 * declare `sequencing: "none"`; the server then refuses sequence work instead of emulating it.
 */
export class ObservatoryDriver extends Context.Service<
  ObservatoryDriver,
  {
    readonly name: string;
    readonly sequencing: "templates" | "none";
    /** Succeeds once the control software answers; fails `unreachable` while it is down. */
    readonly ping: Effect.Effect<void, ObservatoryDriverError>;
    readonly status: Effect.Effect<ObservatoryStatus, ObservatoryDriverError>;
    readonly mount: (action: MountAction) => Effect.Effect<string, ObservatoryDriverError>;
    readonly listTemplates: Effect.Effect<ReadonlyArray<string>, ObservatoryDriverError>;
    readonly readSequence: Effect.Effect<unknown, ObservatoryDriverError>;
    /** Loads `template`, points it at `target`, then applies `edits` in order. Does not start it. */
    readonly prepareSequence: (input: {
      readonly template: string;
      readonly target: Target;
      readonly edits: ReadonlyArray<SequenceEdit>;
    }) => Effect.Effect<void, ObservatoryDriverError>;
    readonly runSequence: (action: "start" | "stop") => Effect.Effect<void, ObservatoryDriverError>;
  }
>()("@t3tools/observatory-core/driver/ObservatoryDriver") {}
