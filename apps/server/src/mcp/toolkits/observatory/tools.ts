import { OrchestratorMcpFailure } from "@t3tools/contracts";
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

const RigSelection = {
  rig: Schema.optionalKey(
    Schema.String.annotate({
      description: "Rig id. Required when more than one telescope rig is configured.",
    }),
  ),
};

const StatusTool = Tool.make("t3_observatory_status", {
  ...shared,
  description:
    "Read the telescope: mount position and park state, camera, filter names, safety monitor, site, and the sequence templates the control software can load. Call before planning or moving anything.",
  parameters: Schema.Struct(RigSelection),
  success: Schema.Struct({
    rig: Schema.Struct({ id: Schema.String, name: Schema.String }),
    availableRigs: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, hasPierCamera: Schema.Boolean }),
    ),
    driver: Schema.String,
    sequencing: Schema.Literals(["templates", "none"]),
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
    templates: Schema.Array(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const CameraStatusTool = Tool.make("t3_observatory_camera_status", {
  ...shared,
  dependencies: [...shared.dependencies, PierCamera.PierCamera],
  description:
    "Check whether the rig's pier camera answers, without starting its video. Use to confirm the camera is up before asking someone to look at the rig.",
  parameters: Schema.Struct(RigSelection),
  success: Schema.Struct({
    rig: Schema.String,
    state: Schema.Literals(["notConfigured", "online", "offline"]),
    codec: Schema.optionalKey(Schema.String),
    detail: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PlanTool = Tool.make("t3_observatory_plan", {
  ...shared,
  description:
    "Plan a night on one target from the telescope's own site: resolve the name, find astronomical darkness and the longest stretch the target stays above `minAltitudeDeg`, report the Moon, and split that time into frame counts per filter. Changes nothing.",
  parameters: Schema.Struct({
    ...RigSelection,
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

const SequenceReadTool = Tool.make("t3_observatory_sequence_read", {
  ...shared,
  description:
    "Read the sequence loaded in the control software as its native tree. Use it after `t3_observatory_sequence_prepare` loads a template to find the paths of exposure counts and times.",
  parameters: Schema.Struct(RigSelection),
  success: Schema.Struct({ sequence: Schema.Unknown }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SequencePrepareTool = Tool.make("t3_observatory_sequence_prepare", {
  ...shared,
  description:
    "Load a sequence template, point its first target at `target`, then apply `edits` in order. Does not start it. Replaces whatever sequence was loaded, so never call it while a sequence runs.",
  parameters: Schema.Struct({
    ...RigSelection,
    template: Schema.String.annotate({ description: "A name from `templates` in status." }),
    target: Target,
    edits: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          path: Schema.String.annotate({
            description:
              'A path into the tree from `t3_observatory_sequence_read`, such as "Imaging-Items-0-Items-2-ExposureTime".',
          }),
          value: Schema.String,
        }),
      ),
    ),
  }),
  success: Schema.Struct({ prepared: Schema.Boolean }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SequenceRunTool = Tool.make("t3_observatory_sequence_run", {
  ...shared,
  description:
    "Start or stop the loaded sequence. Start moves the telescope and runs unattended, so only start what the user approved; it is refused while the safety monitor reports unsafe.",
  parameters: Schema.Struct({
    ...RigSelection,
    action: Schema.Literals(["start", "stop"]),
  }),
  success: Schema.Struct({ action: Schema.Literals(["start", "stop"]) }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MountTool = Tool.make("t3_observatory_mount", {
  ...shared,
  description:
    "Move the mount: park, unpark, stop a slew, or slew to `target` (with `center` to plate solve and center). Only when the user asks.",
  parameters: Schema.Struct({
    ...RigSelection,
    action: Schema.Literals(["park", "unpark", "stop", "slew"]),
    target: Schema.optionalKey(Target.annotate({ description: "Required for slew." })),
    center: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ result: Schema.String }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ObservatoryToolkit = Toolkit.make(
  StatusTool,
  CameraStatusTool,
  PlanTool,
  SequenceReadTool,
  SequencePrepareTool,
  SequenceRunTool,
  MountTool,
);
