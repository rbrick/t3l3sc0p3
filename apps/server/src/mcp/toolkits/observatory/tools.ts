import {
  ObservatoryCameraServerAction,
  ObservatoryCameraServerStatus,
  ObservatoryInstanceSummary,
  ObservatorySequence,
  ObservatoryTargetKind,
  ObservatoryTargetSort,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { Target } from "@t3tools/observatory-core/target";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Observatory from "../../../observatory/Observatory.ts";
import * as PierCamera from "../../../observatory/PierCamera.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Observatory.Observatory,
    PierCamera.PierCamera,
  ],
};

const Site = Schema.Struct({
  latitudeDeg: Schema.Number,
  longitudeDeg: Schema.Number,
  elevationM: Schema.Number,
});

const FilterRequest = Schema.Struct({
  name: Schema.String.annotate({ description: "A filter name from `t3_observatory_status`." }),
  exposureSec: Schema.Number.check(Schema.isGreaterThan(0)),
  weight: Schema.optionalKey(
    Schema.Number.check(Schema.isGreaterThan(0)).annotate({
      description: "Relative share of the window. Omit for equal time.",
    }),
  ),
});

const instanceParam = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "NINA instance or remote rig id from `t3_observatory_status`. Required when multiple rigs/instances are configured.",
  }),
);

const StatusTool = Tool.make("t3_observatory_status", {
  ...shared,
  description:
    "Read a host's telescope rig (or list all configured NINA instances / remote rigs on that host): connected devices, mount position and park state, camera, filter names, safety monitor, site, pier camera, and saved sequences. Starts the control software if auto-start is on. Call before planning or moving anything.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instance: instanceParam,
  }),
  success: Schema.Struct({
    instanceId: Schema.optionalKey(Schema.String),
    instanceName: Schema.optionalKey(Schema.String),
    instances: Schema.optionalKey(Schema.Array(ObservatoryInstanceSummary)),
    driver: Schema.String,
    devices: Schema.Array(
      Schema.Struct({ kind: Schema.String, connected: Schema.Boolean, name: Schema.String }),
    ),
    pierCamera: Schema.Struct({
      state: Schema.Literals(["notConfigured", "online", "offline"]),
      detail: Schema.optionalKey(Schema.String),
    }),
    site: Schema.optionalKey(Site),
    mount: Schema.Struct({
      connected: Schema.Boolean,
      raDeg: Schema.Number,
      decDeg: Schema.Number,
      altitudeDeg: Schema.Number,
      azimuthDeg: Schema.Number,
      sideOfPier: Schema.Literals(["east", "west", "unknown"]),
      parked: Schema.Boolean,
      tracking: Schema.Boolean,
      slewing: Schema.Boolean,
    }),
    camera: Schema.Struct({
      connected: Schema.Boolean,
      name: Schema.String,
      temperatureC: Schema.optionalKey(Schema.Number),
      exposing: Schema.Boolean,
    }),
    filters: Schema.Array(Schema.String),
    safe: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Absent when no safety monitor is connected." }),
    ),
    savedSequences: Schema.Array(Schema.String),
    loadedSequence: Schema.optionalKey(
      Schema.String.annotate({
        description: "Sequence or target currently loaded in the sequencer. Absent when empty.",
      }),
    ),
    runningPath: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "What the sequencer is running now, outermost first. Absent when idle.",
      }),
    ),
    recentImages: Schema.Array(
      Schema.Struct({
        takenAt: Schema.String,
        targetName: Schema.String,
        filter: Schema.String,
        exposureSec: Schema.Number,
        hfr: Schema.optionalKey(Schema.Number),
        stars: Schema.optionalKey(Schema.Number),
      }),
    ).annotate({
      description: "This session's last frames, oldest first. Rising HFR means focus drift.",
    }),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PlanTool = Tool.make("t3_observatory_plan", {
  ...shared,
  description:
    "Plan a night on one target from the telescope's own site: resolve the name, find astronomical darkness and the longest stretch the target stays above `minAltitudeDeg`, report the Moon, and split that time into frame counts per filter. Changes nothing.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instance: instanceParam,
    target: Schema.String.annotate({
      description: 'A designation or common name, such as "M42" or "Heart Nebula".',
    }),
    filters: Schema.Array(FilterRequest).check(Schema.isMinLength(1)),
    minAltitudeDeg: Schema.optionalKey(Schema.Number.annotate({ description: "Default 30." })),
    from: Schema.optionalKey(
      Schema.String.annotate({
        description: "ISO time to plan the next night after. Default now.",
      }),
    ),
    setupMinutes: Schema.optionalKey(
      Schema.Number.annotate({
        description: "Slew, plate solve, autofocus and guiding settle time. Default 15.",
      }),
    ),
    overheadSec: Schema.optionalKey(
      Schema.Number.annotate({ description: "Download and dither per frame. Default 8." }),
    ),
  }),
  success: Schema.Struct({
    target: Target,
    site: Site,
    dark: Schema.optionalKey(Schema.Struct({ start: Schema.String, end: Schema.String })),
    window: Schema.optionalKey(
      Schema.Struct({
        start: Schema.String,
        end: Schema.String,
        minutes: Schema.Number,
        peakAltitudeDeg: Schema.Number,
      }),
    ),
    moon: Schema.Struct({ illumination: Schema.Number, separationDeg: Schema.Number }),
    exposures: Schema.Array(
      Schema.Struct({ name: Schema.String, exposureSec: Schema.Number, count: Schema.Number }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const TargetsTool = Tool.make("t3_observatory_targets", {
  ...shared,
  description:
    "Find deep-sky targets up in the rig's sky now (at dusk when it isn't dark yet), ranked for tonight by dark time left above `minAltitudeDeg` and how well they fill the camera's field. Searches a bundled catalog of about 4,000 objects: Messier, Caldwell, NGC/IC, Sharpless, LBN, Barnard and LDN dark nebulae, van den Bergh, Abell and other planetaries, and optical supernova remnants. With `query`, searches names and designations across the whole sky instead. Put `block` in your reply verbatim: the chat shows each target with a sky preview at the rig's framing, and the user picks one to frame or image. Use it whenever the user asks what to image, or wants to image tonight without naming a target, then end your turn for their pick.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instance: instanceParam,
    kinds: Schema.optionalKey(
      Schema.Array(ObservatoryTargetKind).annotate({ description: "Default all kinds." }),
    ),
    query: Schema.optionalKey(
      Schema.String.annotate({ description: 'A name or designation, such as "Sh2-129" or "Bat".' }),
    ),
    minAltitudeDeg: Schema.optionalKey(Schema.Number.annotate({ description: "Default 30." })),
    sort: Schema.optionalKey(ObservatoryTargetSort.annotate({ description: "Default best." })),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 })).annotate({
        description: "Default 8.",
      }),
    ),
  }),
  success: Schema.Struct({
    evaluatedAt: Schema.String,
    moon: Schema.Struct({ illumination: Schema.Number, altitudeDeg: Schema.Number }),
    targets: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.optionalKey(Schema.String),
        kind: ObservatoryTargetKind,
        raDeg: Schema.Number,
        decDeg: Schema.Number,
        sizeArcmin: Schema.Number,
        altitudeDeg: Schema.Number,
        hoursUp: Schema.Number,
        fill: Schema.optionalKey(Schema.Number),
        moonSeparationDeg: Schema.Number,
      }),
    ),
    total: Schema.Int,
    block: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const FrameTool = Tool.make("t3_observatory_frame", {
  ...shared,
  description:
    "Let the user frame a target: returns a block to put in your reply verbatim, which the chat shows as the rig's field of view over sky imagery to drag and rotate. Offer it before loading a sequence when the user wants to set the framing, then end your turn; their reply gives the center and position angle to use.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    target: Schema.String.annotate({ description: "The target's name." }),
    raDeg: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 360 })),
    decDeg: Schema.Number.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
    positionAngleDeg: Schema.optionalKey(
      Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 360 })).annotate({
        description: "A suggested starting angle. Default 0.",
      }),
    ),
  }),
  success: Schema.Struct({ block: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SequenceReadTool = Tool.make("t3_observatory_sequence_read", {
  ...shared,
  description:
    "Read the sequence loaded in the control software as its native tree, with each item's progress.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instance: instanceParam,
  }),
  success: Schema.Struct({ sequence: Schema.Unknown }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const takeover = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "Only after the user agreed to take the rig from the thread controlling it.",
  }),
);

const SequenceLoadTool = Tool.make("t3_observatory_sequence_load", {
  ...shared,
  description:
    "Build a sequence for one target (startup steps, slew or plate-solve center, optional autofocus, frames per filter with optional dither, then teardown steps; set `startup` and `teardown` to fit the rig's devices) and load it into the control software without starting it. Give `saved` to load a saved sequence, or `sequence` to load a new one (saved under its name by default so it appears in the Sequences list; pass `save: false` to skip saving). Replaces whatever was loaded, so never call it while a sequence runs.",
  parameters: Schema.Struct({
    saved: Schema.optionalKey(
      Schema.String.annotate({ description: "A name from `savedSequences` in status." }),
    ),
    sequence: Schema.optionalKey(
      ObservatorySequence.annotate({
        description:
          "Use `t3_observatory_plan` for the target's coordinates and frame counts, and filter names from status.",
      }),
    ),
    save: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Save `sequence` under its name in the rig's Sequences list. Default true; pass false for a one-off.",
      }),
    ),
    instance: instanceParam,
    takeover,
  }),
  success: Schema.Struct({ loaded: Schema.String }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SequenceRunTool = Tool.make("t3_observatory_sequence_run", {
  ...shared,
  description:
    "Start or stop the loaded sequence. Start moves the telescope and runs unattended, so only start what the user approved; it is refused while the safety monitor reports unsafe.",
  parameters: Schema.Struct({
    action: Schema.Literals(["start", "stop"]),
    instance: instanceParam,
    takeover,
  }),
  success: Schema.Struct({ action: Schema.Literals(["start", "stop"]) }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MountTool = Tool.make("t3_observatory_mount", {
  ...shared,
  description:
    "Move the mount: home, park, unpark, stop a slew, or slew to `target` (with `center` to plate solve and center). To put the scope away, prefer home: NINA's park position may not face north like home does. Only when the user asks.",
  parameters: Schema.Struct({
    action: Schema.Literals(["home", "park", "unpark", "stop", "slew"]),
    target: Schema.optionalKey(Target.annotate({ description: "Required for slew." })),
    center: Schema.optionalKey(Schema.Boolean),
    instance: instanceParam,
    takeover,
  }),
  success: Schema.Struct({ result: Schema.String }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CameraServerTool = Tool.make("t3_observatory_camera_server", {
  ...shared,
  description:
    "Manage this host's pier camera: status, download the Windows streaming server, list USB video devices (devices downloads the server if needed), start on loopback using saved settings, or stop T3's process. Leaves independently started servers alone. Failures return detail. Start only when the user asks to stream the camera.",
  parameters: Schema.Struct({
    action: ObservatoryCameraServerAction,
    instance: instanceParam,
  }),
  success: ObservatoryCameraServerStatus,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ObservatoryToolkit = Toolkit.make(
  CameraServerTool,
  StatusTool,
  PlanTool,
  TargetsTool,
  FrameTool,
  SequenceReadTool,
  SequenceLoadTool,
  SequenceRunTool,
  MountTool,
);
