import { getObservatoryTargets } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryTargets, ObservatoryTargetSort } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ObservatoryTargetGrid } from "./ObservatoryTargetGrid";
import {
  summarizeTarget,
  TARGET_KIND_GROUPS,
  type TargetSummary,
} from "./observatoryTargets.logic";

const SORTS: ReadonlyArray<{ readonly value: ObservatoryTargetSort; readonly label: string }> = [
  { value: "best", label: msg("Best tonight") },
  { value: "altitude", label: msg("Highest now") },
  { value: "time", label: msg("Longest up") },
  { value: "size", label: msg("Largest") },
];

type Load =
  | { readonly type: "idle" }
  | { readonly type: "loading" }
  | { readonly type: "loaded"; readonly result: ObservatoryTargets; readonly atDusk: boolean }
  | { readonly type: "failed" };

/** The browser's filters and results; a host starts it with `open` when it is first shown. */
export function useObservatoryTargets(
  environmentId: EnvironmentId,
  instanceId: string | undefined,
) {
  const prepared = usePreparedConnection(environmentId);
  const [load, setLoad] = useState<Load>({ type: "idle" });
  const [groupKey, setGroupKey] = useState("all");
  const [sort, setSort] = useState<ObservatoryTargetSort>("best");
  const [query, setQuery] = useState("");

  const fetchTargets = (next: { groupKey: string; sort: ObservatoryTargetSort; query: string }) => {
    if (prepared._tag === "None") return;
    setLoad({ type: "loading" });
    const kinds = TARGET_KIND_GROUPS.find((group) => group.key === next.groupKey)?.kinds ?? [];
    void runEnvironmentSpeech(
      getObservatoryTargets(
        prepared.value,
        { kinds, sort: next.sort, query: next.query, limit: 24 },
        { instance: instanceId },
      ),
    )
      .then((result) =>
        setLoad({
          type: "loaded",
          result,
          atDusk: new Date(result.evaluatedAt).getTime() - Date.now() > 5 * 60_000,
        }),
      )
      .catch(() => setLoad({ type: "failed" }));
  };

  const chooseGroup = (key: string) => {
    setGroupKey(key);
    fetchTargets({ groupKey: key, sort, query });
  };
  const chooseSort = (value: ObservatoryTargetSort) => {
    setSort(value);
    fetchTargets({ groupKey, sort: value, query });
  };
  const search = () => fetchTargets({ groupKey, sort, query });
  const open = () => {
    if (load.type === "idle") search();
  };

  return { load, groupKey, sort, query, setQuery, chooseGroup, chooseSort, search, open };
}

/**
 * Browse what is up in the rig's sky now, from the rig's own catalog, with a sky preview of each
 * target at the camera's framing.
 */
export function ObservatoryTargetBrowser({
  targets,
  onFrame,
  onImage,
}: {
  readonly targets: ReturnType<typeof useObservatoryTargets>;
  readonly onFrame?: ((target: TargetSummary) => void) | undefined;
  readonly onImage?: ((target: TargetSummary) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { load, groupKey, sort, query, setQuery, chooseGroup, chooseSort, search } = targets;
  const result = load.type === "loaded" ? load.result : undefined;
  const atDusk = load.type === "loaded" && load.atDusk;

  return (
    <div className="grid gap-2">
      <div className="flex gap-2">
        <Input
          aria-label={gt`Search targets`}
          placeholder={gt`Search, e.g. Sh2-129 or Bat`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            search();
          }}
        />
        <Button type="button" size="sm" variant="outline" onClick={search}>
          <SearchIcon className="size-3.5" />
          <T>Search</T>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {TARGET_KIND_GROUPS.map((group) => (
          <Button
            key={group.key}
            size="xs"
            variant={group.key === groupKey ? "secondary" : "ghost-muted"}
            aria-pressed={group.key === groupKey}
            onClick={() => chooseGroup(group.key)}
          >
            {resolve(group.label)}
          </Button>
        ))}
        <select
          aria-label={gt`Sort targets`}
          className="ms-auto rounded-md border border-border/60 bg-background px-1.5 py-0.5 text-xs"
          value={sort}
          onChange={(event) => chooseSort(event.target.value as ObservatoryTargetSort)}
        >
          {SORTS.map((option) => (
            <option key={option.value} value={option.value}>
              {resolve(option.label)}
            </option>
          ))}
        </select>
      </div>

      {load.type === "loading" ? (
        <p className="text-muted-foreground text-xs">
          <T>Finding targets…</T>
        </p>
      ) : load.type === "failed" ? (
        <p className="text-destructive text-xs">
          <T>The rig could not be reached.</T>
        </p>
      ) : result?.problem ? (
        <p className="text-muted-foreground text-xs">{result.problem}</p>
      ) : result !== undefined ? (
        <>
          <p className="text-muted-foreground text-xs">
            {atDusk ? <T>Not dark yet: showing what is up at dusk.</T> : null}{" "}
            <T>
              Moon <Var>{Math.round(result.moon.illumination * 100)}</Var>% lit,{" "}
              <Var>{Math.round(result.moon.altitudeDeg)}</Var>° altitude. Showing{" "}
              <Var>{result.targets.length}</Var> of <Var>{result.total}</Var>.
            </T>
          </p>
          {result.targets.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              <T>Nothing matches.</T>
            </p>
          ) : (
            <ObservatoryTargetGrid
              targets={result.targets.map(summarizeTarget)}
              fov={result.fov}
              onFrame={onFrame}
              onImage={onImage}
            />
          )}
        </>
      ) : null}
    </div>
  );
}

/** The browser in the Telescope panel. Opens closed so previews only load when someone looks. */
export function ObservatoryTargetsSection({
  environmentId,
  instanceId,
  onFrame,
  onImage,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly onFrame: (target: TargetSummary) => void;
  readonly onImage?: ((target: TargetSummary) => void) | undefined;
}) {
  const targets = useObservatoryTargets(environmentId, instanceId);
  return (
    <details
      className="rounded-lg border border-border/60 p-3"
      onToggle={(event) => {
        if (event.currentTarget.open) targets.open();
      }}
    >
      <summary className="cursor-pointer font-medium text-sm">
        <T>Targets up now</T>
      </summary>
      <div className="mt-2">
        <ObservatoryTargetBrowser targets={targets} onFrame={onFrame} onImage={onImage} />
      </div>
    </details>
  );
}
