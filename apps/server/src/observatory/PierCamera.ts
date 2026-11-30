import * as NodeSocket from "@effect/platform-node/NodeSocket";
import type { AccessUnit } from "@t3tools/observatory-camera/h264";
import * as RtspSession from "@t3tools/observatory-camera/RtspSession";
import { PierCameraError } from "@t3tools/observatory-camera/RtspSession";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import type * as Scope from "effect/Scope";
import type * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";

import * as Observatory from "./Observatory.ts";

export { PierCameraError };

export type PierCameraStatus =
  | { readonly state: "notConfigured" }
  | { readonly state: "online"; readonly codec: string | undefined }
  | {
      readonly state: "offline";
      readonly reason: PierCameraError["reason"];
      readonly detail: string;
    };

export interface PierCameraFeed {
  readonly codec: string | undefined;
  /** Starts at the latest keyframe so a new viewer can decode at once. */
  readonly units: Stream.Stream<AccessUnit>;
}

export class PierCamera extends Context.Service<
  PierCamera,
  {
    readonly status: (rigId?: string) => Effect.Effect<PierCameraStatus, ObservatoryDriverError>;
    /** One camera connection per address, shared by every viewer and closed shortly after the last leaves. */
    readonly watch: (
      rigId?: string,
    ) => Effect.Effect<PierCameraFeed, PierCameraError | ObservatoryDriverError, Scope.Scope>;
  }
>()("t3/observatory/PierCamera") {}

const CONNECT_TIMEOUT = "5 seconds";
const PROBE_TIMEOUT = "10 seconds";
const IDLE_TIME_TO_LIVE = "10 seconds";
const SUBSCRIBER_BUFFER = 256;
// A long night exposure re-sends the same frame; cap the cached group so memory stays bounded.
const MAX_CACHED_UNITS = 600;

interface Indexed {
  readonly index: number;
  readonly unit: AccessUnit;
}

interface Feed {
  readonly codec: () => string | undefined;
  readonly pubsub: PubSub.PubSub<Indexed>;
  readonly group: () => ReadonlyArray<Indexed>;
}

const dial = (url: string): Effect.Effect<Socket.Socket, PierCameraError> => {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed === undefined || parsed.protocol !== "rtsp:") {
    return Effect.fail(
      new PierCameraError({
        reason: "unsupported",
        detail:
          parsed?.protocol === "rtsps:"
            ? "Encrypted RTSP (rtsps://) is not supported yet."
            : "Pier camera address is not an rtsp:// URL.",
      }),
    );
  }
  return NodeSocket.makeNet({
    host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: parsed.port === "" ? 554 : Number(parsed.port),
    openTimeout: CONNECT_TIMEOUT,
  }).pipe(
    Effect.mapError(
      () => new PierCameraError({ reason: "unreachable", detail: "Pier camera is unreachable." }),
    ),
  );
};

const cameraUrl = Effect.fnUntraced(function* (
  observatory: Observatory.Observatory["Service"],
  rigId?: string,
) {
  const rig = yield* observatory.rig(rigId);
  return rig.pierCameraRtspUrl;
});

const make = Effect.gen(function* () {
  const observatory = yield* Observatory.Observatory;

  const feeds = yield* RcMap.make({
    idleTimeToLive: IDLE_TIME_TO_LIVE,
    lookup: Effect.fnUntraced(function* (
      url: string,
    ): Effect.fn.Return<Feed, PierCameraError, Scope.Scope> {
      const session = yield* RtspSession.play(url, yield* dial(url));
      const pubsub = yield* PubSub.sliding<Indexed>(SUBSCRIBER_BUFFER);
      yield* Effect.addFinalizer(() => PubSub.shutdown(pubsub));
      let index = 0;
      let group: Array<Indexed> = [];
      yield* session.next.pipe(
        Effect.flatMap((units) =>
          Effect.forEach(
            units,
            (unit) => {
              const indexed = { index: ++index, unit };
              if (unit.keyframe) group = [indexed];
              else if (group.length > 0 && group.length < MAX_CACHED_UNITS) group.push(indexed);
              else group = [];
              return PubSub.publish(pubsub, indexed);
            },
            { discard: true },
          ),
        ),
        Effect.forever,
        // A dropped camera ends every viewer's stream; the next viewer reconnects.
        Effect.ensuring(Effect.andThen(RcMap.invalidate(feeds, url), PubSub.shutdown(pubsub))),
        Effect.ignore,
        Effect.forkScoped,
      );
      return { codec: () => session.description().codec, pubsub, group: () => group };
    }),
  });

  const status: PierCamera["Service"]["status"] = Effect.fn("PierCamera.status")(function* (rigId) {
    const url = yield* cameraUrl(observatory, rigId);
    if (url === undefined) return { state: "notConfigured" } as const;
    return yield* dial(url).pipe(
      Effect.flatMap((socket) => RtspSession.probe(url, socket)),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: PROBE_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new PierCameraError({ reason: "timeout", detail: "Pier camera did not answer." }),
          ),
      }),
      Effect.map(({ codec }): PierCameraStatus => ({ state: "online", codec })),
      Effect.catchTags({
        PierCameraError: (error) =>
          Effect.succeed<PierCameraStatus>({
            state: "offline",
            reason: error.reason,
            detail: error.detail,
          }),
      }),
    );
  });

  const watch: PierCamera["Service"]["watch"] = Effect.fn("PierCamera.watch")(function* (rigId) {
    const url = yield* cameraUrl(observatory, rigId);
    if (url === undefined) {
      return yield* new PierCameraError({
        reason: "unsupported",
        detail: "This rig has no pier camera configured.",
      });
    }
    const feed = yield* RcMap.get(feeds, url);
    const subscription = yield* PubSub.subscribe(feed.pubsub);
    // Units published after subscribing may also be in the snapshot; the index drops duplicates.
    const replay = feed.group();
    const last = replay.at(-1)?.index ?? 0;
    return {
      codec: feed.codec(),
      units: Stream.concat(
        Stream.fromIterable(replay),
        Stream.fromSubscription(subscription).pipe(Stream.filter((item) => item.index > last)),
      ).pipe(Stream.map((item) => item.unit)),
    };
  });

  return PierCamera.of({ status, watch });
});

export const layer = Layer.effect(PierCamera, make);
