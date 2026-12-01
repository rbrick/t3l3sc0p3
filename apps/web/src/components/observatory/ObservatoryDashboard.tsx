import {
  getObservatoryImage,
  getObservatoryProfiles,
  getObservatoryStatus,
  sendObservatorySequenceCommand,
} from "@t3tools/client-runtime/observatory/status";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, PowerIcon, TelescopeIcon, VideoIcon, VideoOffIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { environmentSummaries, useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentsWithScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ObservatoryCameraPreview } from "./ObservatoryCameraPreview";
import { ObservatoryCameraServer } from "./ObservatoryCameraServer";
import { ObservatoryGuideGraph } from "./ObservatoryGuideGraph";
import { ObservatoryRigStatusView } from "./ObservatoryRigStatus";

/** Each status read touches a dozen NINA routes per rig; half a minute keeps that light. */
const REFRESH_MS = 30_000;

type Load =
  | { readonly type: "loading" }
  | { readonly type: "loaded"; readonly status: ObservatoryStatus }
  | { readonly type: "error" };

const Dot = ({ tone }: { readonly tone: "ok" | "warn" | "off" }) => (
  <span
    aria-hidden
    className={
      tone === "ok"
        ? "size-2 shrink-0 rounded-full bg-success"
        : tone === "warn"
          ? "size-2 shrink-0 rounded-full bg-warning"
          : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
    }
  />
);

type ObservatoryImage = NonNullable<ObservatoryStatus["recentImages"]>[number];

const imageDetails = (image: ObservatoryImage) =>
  [
    image.targetName,
    image.filter,
    `${image.exposureSec} s`,
    image.hfr === undefined ? null : `HFR ${image.hfr.toFixed(2)}`,
    image.stars === undefined ? null : `★ ${image.stars}`,
  ].filter((part) => part !== null && part !== "");

/** The newest frame, or an earlier one picked from the strip below it. */
function RecentImages({
  environmentId,
  images,
}: {
  readonly environmentId: EnvironmentId;
  readonly images: ReadonlyArray<ObservatoryImage>;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const shown = images.find((image) => image.index === picked) ?? images.at(-1);
  if (shown === undefined) return null;
  return (
    <div className="grid gap-1.5">
      <LatestImage environmentId={environmentId} image={shown} />
      {images.length > 1 ? (
        <div className="flex gap-1 overflow-x-auto pb-1">
          {images.toReversed().map((image) => (
            <Button
              key={image.index}
              size="xs"
              variant={image.index === shown.index ? "secondary" : "ghost-muted"}
              aria-pressed={image.index === shown.index}
              title={imageDetails(image).join(" · ")}
              onClick={() => setPicked(image.index === images.at(-1)?.index ? null : image.index)}
            >
              {image.filter || `${image.exposureSec} s`}
              {image.hfr === undefined ? null : ` ${image.hfr.toFixed(1)}`}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LatestImage({
  environmentId,
  image,
}: {
  readonly environmentId: EnvironmentId;
  readonly image: ObservatoryImage;
}) {
  const prepared = usePreparedConnection(environmentId);
  const [source, setSource] = useState<{ readonly index: number; readonly url: string } | null>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Downloads the rig's newest frame from the remote host when a new one lands.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getObservatoryImage(prepared.value, image.index), {
      signal: abort.signal,
    })
      .then(({ jpegBase64 }) => {
        if (!abort.signal.aborted) {
          setSource({ index: image.index, url: `data:image/jpeg;base64,${jpegBase64}` });
        }
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [prepared, image.index]);

  const details = imageDetails(image);

  return (
    <figure className="grid gap-1.5">
      <div className="aspect-[3/2] overflow-hidden rounded-md bg-black">
        {source === null ? null : (
          <img src={source.url} alt="" className="size-full object-contain" />
        )}
      </div>
      <figcaption className="truncate text-muted-foreground text-xs">
        {details.join(" · ")}
      </figcaption>
    </figure>
  );
}

function RigCard({
  environmentId,
  isRig,
  onConfigured,
}: {
  readonly environmentId: EnvironmentId;
  /** Seen as a rig before, so an unreachable host still gets its card. */
  readonly isRig: boolean;
  readonly onConfigured: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const canOperate = useEnvironmentsWithScope(
    [{ environmentId }],
    AuthOrchestrationOperateScope,
  ).has(environmentId);
  const [load, setLoad] = useState<Load>({ type: "loading" });
  const [watching, setWatching] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }> | null>(null);
  const [expanded, setExpanded] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the remote rig's status while the dashboard is open.
  useEffect(() => {
    if (prepared._tag === "None") return;
    const abort = new AbortController();
    const read = () =>
      void runEnvironmentSpeech(getObservatoryStatus(prepared.value), { signal: abort.signal })
        .then((status) => {
          if (abort.signal.aborted) return;
          setLoad({ type: "loaded", status });
          if (status.control.state !== "notConfigured") onConfigured(environmentId);
        })
        .catch(() => {
          if (!abort.signal.aborted) setLoad({ type: "error" });
        });
    read();
    const timer = window.setInterval(read, REFRESH_MS);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [prepared, environmentId, onConfigured]);

  if (load.type === "loaded" && load.status.control.state === "notConfigured") return null;
  if (load.type === "loading" || (load.type === "error" && !isRig)) return null;

  const label = presentation?.entry.target.label ?? environmentId;
  const status = load.type === "loaded" ? load.status : null;
  const control = status?.control;
  const chosen = status?.devices.filter((device) => device.connected || device.name !== "") ?? [];
  const disconnected = chosen.filter((device) => !device.connected);
  const running = status?.sequence?.running === true;

  const loadProfiles = () => {
    if (prepared._tag === "None" || profiles !== null) return;
    void runEnvironmentSpeech(getObservatoryProfiles(prepared.value))
      .then((result) => setProfiles(result.profiles))
      .catch(() => setProfiles([]));
  };

  const startNina = (profileId?: string) => {
    if (prepared._tag === "None") return;
    setStarting(true);
    setStartError(null);
    const connection = prepared.value;
    void runEnvironmentSpeech(
      sendObservatorySequenceCommand(connection, {
        action: "launch",
        ...(profileId === undefined ? {} : { profileId }),
      }),
    )
      .then((result) => {
        if (!result.ok) setStartError(result.detail);
        return runEnvironmentSpeech(getObservatoryStatus(connection));
      })
      .then((next) => setLoad({ type: "loaded", status: next }))
      .catch(() => undefined)
      .finally(() => setStarting(false));
  };

  return (
    <article
      className={
        expanded
          ? "grid content-start gap-3 rounded-xl border border-border bg-card/60 p-4 md:col-span-2 xl:col-span-3"
          : "grid content-start gap-3 rounded-xl border border-border/60 bg-card/40 p-4"
      }
    >
      <header className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Dot tone={control?.state === "online" ? (running ? "ok" : "warn") : "off"} />
          <h2 className="truncate font-medium text-sm">{label}</h2>
          <ChevronDownIcon
            className={
              expanded ? "size-4 rotate-180 text-muted-foreground" : "size-4 text-muted-foreground"
            }
          />
        </button>
        {status?.pierCamera.state === "notConfigured" || status === null ? null : (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={watching ? gt("Stop pier camera") : gt("Watch pier camera")}
            onClick={() => setWatching(!watching)}
          >
            {watching ? <VideoOffIcon /> : <VideoIcon />}
          </Button>
        )}
      </header>

      {status?.controllerThreadId === undefined ? null : (
        <p className="text-muted-foreground text-xs">
          <T>
            A chat is driving this rig.{" "}
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: status.controllerThreadId }}
              className="underline"
            >
              Open it
            </Link>
          </T>
        </p>
      )}

      {expanded ? (
        <ObservatoryCameraServer environmentId={environmentId} canOperate={canOperate} />
      ) : null}
      {control === undefined ? (
        <p className="text-muted-foreground text-sm">
          <T>This environment could not be reached.</T>
        </p>
      ) : control.state === "offline" ? (
        <div className="grid gap-2">
          <p className="text-muted-foreground text-sm">{startError ?? control.detail}</p>
          <span className="flex gap-1 justify-self-start">
            <Button
              size="sm"
              variant="outline"
              disabled={!canOperate || starting}
              onClick={() => startNina()}
            >
              <PowerIcon className="size-3.5" />
              {starting ? <T>Starting NINA…</T> : <T>Start NINA</T>}
            </Button>
            <Menu onOpenChange={(open) => open && loadProfiles()}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="outline"
                    disabled={!canOperate || starting}
                    aria-label={gt("Start NINA with a profile")}
                  />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start">
                {profiles === null ? (
                  <MenuItem disabled>
                    <T>Reading profiles…</T>
                  </MenuItem>
                ) : profiles.length === 0 ? (
                  <MenuItem disabled>
                    <T>No NINA profiles found</T>
                  </MenuItem>
                ) : (
                  profiles.map((profile) => (
                    <MenuItem key={profile.id} onClick={() => startNina(profile.id)}>
                      {profile.name}
                    </MenuItem>
                  ))
                )}
              </MenuPopup>
            </Menu>
          </span>
        </div>
      ) : control.state === "online" ? (
        <>
          <p className="text-sm">
            {running ? (
              <T>
                Running <Var>{status?.sequence?.runningPath.slice(1).join(" › ")}</Var>
              </T>
            ) : (
              <span className="text-muted-foreground">
                <T>Idle</T>
              </span>
            )}
          </p>
          <p className="text-muted-foreground text-xs">
            {disconnected.length === 0 ? (
              <T>
                All <Var>{chosen.length}</Var> devices connected
              </T>
            ) : (
              <T>
                Disconnected: <Var>{disconnected.map((device) => device.name).join(", ")}</Var>
              </T>
            )}
            {status?.safe === false ? (
              <span className="text-destructive">
                {" · "}
                <T>Unsafe</T>
              </span>
            ) : null}
          </p>
          {expanded ? null : <ObservatoryGuideGraph environmentId={environmentId} compact />}
          {status?.recentImages ? (
            <RecentImages environmentId={environmentId} images={status.recentImages} />
          ) : null}
        </>
      ) : null}

      {watching ? <ObservatoryCameraPreview environmentId={environmentId} /> : null}
      {expanded ? (
        <div className="grid gap-3 lg:grid-cols-2">
          <ObservatoryGuideGraph environmentId={environmentId} />
          <ObservatoryRigStatusView environmentId={environmentId} />
        </div>
      ) : null}
    </article>
  );
}

/** One rig's card on its own, for the Telescope panel beside a chat. */
export function ObservatoryRigPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <div className="grid h-full content-start overflow-y-auto p-3">
      <RigCard environmentId={environmentId} isRig onConfigured={() => undefined} />
    </div>
  );
}

export function ObservatoryDashboard() {
  const environmentIds = useAtomValue(environmentSummaries.environmentIdsAtom);
  const [rigs, setRigs] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const markConfigured = (environmentId: EnvironmentId) =>
    setRigs((current) =>
      current.has(environmentId) ? current : new Set([...current, environmentId]),
    );

  return (
    <div className="mx-auto grid w-full max-w-6xl content-start gap-4 overflow-y-auto p-4 sm:p-6">
      <header className="flex items-center gap-2">
        <TelescopeIcon className="size-5 text-muted-foreground" />
        <h1 className="font-semibold text-lg">
          <T>Observatory</T>
        </h1>
      </header>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {environmentIds.map((environmentId) => (
          <RigCard
            key={environmentId}
            environmentId={environmentId}
            isRig={rigs.has(environmentId)}
            onConfigured={markConfigured}
          />
        ))}
      </div>
      {rigs.size === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>
            No rigs yet. Set one up in{" "}
            <Link to="/settings/devices" className="underline">
              Settings › Devices › Telescope
            </Link>{" "}
            on each computer that runs a telescope.
          </T>
        </p>
      ) : null}
    </div>
  );
}
