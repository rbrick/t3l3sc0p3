import { sendObservatorySequenceCommand } from "@t3tools/client-runtime/observatory/status";
import type {
  EnvironmentId,
  ObservatorySequence,
  ObservatorySequenceCommand,
} from "@t3tools/contracts";
import { PlayIcon, SquareIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";

type Outcome =
  | { readonly type: "idle" }
  | { readonly type: "busy" }
  | { readonly type: "done"; readonly message: string }
  | { readonly type: "failed"; readonly message: string };

const summary = (sequence: ObservatorySequence) =>
  sequence.exposures
    .map((row) => `${row.filter ?? ""} ${row.count}×${row.exposureSec}s`.trim())
    .join(" · ");

/** Saved sequences on one rig. Agents create them; here a person loads, starts or removes them. */
export function ObservatorySequences({
  environmentId,
  sequences,
  canOperate,
  canEdit,
  onDelete,
}: {
  readonly environmentId: EnvironmentId;
  readonly sequences: ReadonlyArray<ObservatorySequence>;
  readonly canOperate: boolean;
  readonly canEdit: boolean;
  readonly onDelete: (name: string) => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [outcome, setOutcome] = useState<Outcome>({ type: "idle" });

  const send = (command: ObservatorySequenceCommand, done: string) => {
    if (prepared._tag === "None") return;
    setOutcome({ type: "busy" });
    void runEnvironmentSpeech(sendObservatorySequenceCommand(prepared.value, command))
      .then((result) =>
        setOutcome(
          result.ok ? { type: "done", message: done } : { type: "failed", message: result.detail },
        ),
      )
      .catch(() => setOutcome({ type: "failed", message: gt("The rig could not be reached.") }));
  };
  const busy = outcome.type === "busy" || !canOperate;

  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="font-medium text-sm">
          <T>Sequences</T>
        </p>
        <span className="flex gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => send({ action: "start" }, gt("Sequence started."))}
          >
            <PlayIcon className="size-3.5" />
            <T>Start</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => send({ action: "stop" }, gt("Sequence stopped."))}
          >
            <SquareIcon className="size-3.5" />
            <T>Stop</T>
          </Button>
        </span>
      </div>
      {sequences.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>
            No saved sequences yet. Ask an agent to plan a target and save the sequence, and it
            appears here.
          </T>
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {sequences.map((sequence) => (
            <li
              key={sequence.name}
              className="flex items-center gap-2 rounded-md bg-muted/40 p-2 text-xs"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{sequence.name}</span>
                <span className="block truncate text-muted-foreground">
                  {sequence.target.name} · {summary(sequence)}
                </span>
              </span>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                disabled={busy}
                aria-label={gt("Load {name} into NINA", { name: sequence.name })}
                onClick={() =>
                  send(
                    { action: "load", name: sequence.name },
                    gt("{name} is loaded in NINA. Start it when the rig is ready.", {
                      name: sequence.name,
                    }),
                  )
                }
              >
                <UploadIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                disabled={!canEdit}
                aria-label={gt("Delete {name}", { name: sequence.name })}
                onClick={() => onDelete(sequence.name)}
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {outcome.type === "done" || outcome.type === "failed" ? (
        <p
          role="status"
          className={
            outcome.type === "failed"
              ? "mt-2 text-destructive text-xs"
              : "mt-2 text-muted-foreground text-xs"
          }
        >
          {outcome.message}
        </p>
      ) : null}
    </div>
  );
}
