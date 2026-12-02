import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sendObservatorySequenceCommand } from "@t3tools/client-runtime/observatory/status";
import type {
  EnvironmentId,
  ObservatorySequence,
  ObservatorySequenceCommand,
  ThreadId,
} from "@t3tools/contracts";
import { PencilIcon, PlayIcon, PlusIcon, SquareIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useThreadShell } from "../../state/entities";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { ObservatorySequenceEditor } from "./ObservatorySequenceEditor";
import { findLoadedSavedSequenceName } from "./observatorySequenceEditor.logic";

type Outcome =
  | { readonly type: "idle" }
  | { readonly type: "busy" }
  | { readonly type: "done"; readonly message: string }
  | { readonly type: "failed"; readonly message: string };

interface PendingConfirm {
  readonly command: ObservatorySequenceCommand;
  readonly done: string;
}

const summary = (sequence: ObservatorySequence) =>
  sequence.exposures
    .map((row) => `${row.filter ?? ""} ${row.count}×${row.exposureSec}s`.trim())
    .join(" · ");

/** Saved sequences on one rig. Agents create them; here a person creates, edits, loads, starts or removes them. */
export function ObservatorySequences({
  environmentId,
  instanceId,
  sequences,
  loadedSequenceName,
  canOperate,
  canEdit = false,
  availableFilters,
  onSave,
  onDelete,
  controllerThreadId,
  activeThreadId,
  onAfterCommand,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly sequences: ReadonlyArray<ObservatorySequence>;
  readonly loadedSequenceName?: string | undefined;
  readonly canOperate: boolean;
  readonly canEdit?: boolean | undefined;
  readonly availableFilters?: ReadonlyArray<string> | undefined;
  readonly onSave?: ((sequence: ObservatorySequence, previousName?: string) => void) | undefined;
  readonly onDelete?: ((name: string) => void) | undefined;
  readonly controllerThreadId?: ThreadId | undefined;
  readonly activeThreadId?: ThreadId | undefined;
  readonly onAfterCommand?: (() => void) | undefined;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [outcome, setOutcome] = useState<Outcome>({ type: "idle" });
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [editor, setEditor] = useState<
    | { readonly mode: "closed" }
    | { readonly mode: "create"; readonly key: number }
    | { readonly mode: "edit"; readonly sequence: ObservatorySequence; readonly key: number }
  >({ mode: "closed" });
  const [nextEditorKey, setNextEditorKey] = useState(1);

  const visibleSequences = sequences.filter(
    (sequence) =>
      sequence.instanceId === undefined ||
      instanceId === undefined ||
      sequence.instanceId === instanceId,
  );

  const otherControllerId =
    controllerThreadId !== undefined && controllerThreadId !== activeThreadId
      ? controllerThreadId
      : undefined;
  const controllerShell = useThreadShell(
    otherControllerId ? scopeThreadRef(environmentId, otherControllerId) : null,
  );
  const confirmNotice = otherControllerId !== undefined ? pendingConfirm : null;

  const send = (command: ObservatorySequenceCommand, done: string) => {
    if (prepared._tag === "None") return;
    setPendingConfirm(null);
    setOutcome({ type: "busy" });
    void runEnvironmentSpeech(
      sendObservatorySequenceCommand(prepared.value, command, { instance: instanceId }),
    )
      .then((result) => {
        setOutcome(
          result.ok ? { type: "done", message: done } : { type: "failed", message: result.detail },
        );
        onAfterCommand?.();
      })
      .catch(() => setOutcome({ type: "failed", message: gt("The rig could not be reached.") }));
  };

  const requestCommand = (command: ObservatorySequenceCommand, done: string) => {
    if (
      otherControllerId !== undefined &&
      (command.action === "load" || command.action === "start")
    ) {
      setPendingConfirm({ command, done });
      return;
    }
    send(command, done);
  };

  const openCreateEditor = () => {
    setNextEditorKey(nextEditorKey + 1);
    setEditor({ mode: "create", key: nextEditorKey });
  };

  const openEditEditor = (sequence: ObservatorySequence) => {
    setNextEditorKey(nextEditorKey + 1);
    setEditor({ mode: "edit", sequence, key: nextEditorKey });
  };

  const busy = outcome.type === "busy" || !canOperate;
  const matchedLoadedName = findLoadedSavedSequenceName(visibleSequences, loadedSequenceName);
  const externalLoadedName =
    loadedSequenceName !== undefined && loadedSequenceName !== "" && matchedLoadedName === undefined
      ? loadedSequenceName
      : undefined;

  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="font-medium text-sm">
          <T>Sequences</T>
        </p>
        <span className="flex flex-wrap gap-1">
          {onSave ? (
            <Button size="sm" variant="outline" disabled={!canEdit} onClick={openCreateEditor}>
              <PlusIcon className="size-3.5" />
              <T>New</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => requestCommand({ action: "start" }, gt("Sequence started."))}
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
      {confirmNotice === null ? null : (
        <div
          role="alert"
          className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-surface px-2.5 py-2 text-warning-foreground text-xs"
        >
          <span>
            {controllerShell?.title ? (
              <T>
                <Var>{controllerShell.title}</Var> is driving this rig. Take over?
              </T>
            ) : (
              <T>Another chat is driving this rig. Take over?</T>
            )}
          </span>
          <span className="flex gap-1">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => send(confirmNotice.command, confirmNotice.done)}
            >
              <T>Confirm</T>
            </Button>
            <Button size="xs" variant="ghost-muted" onClick={() => setPendingConfirm(null)}>
              <T>Cancel</T>
            </Button>
          </span>
        </div>
      )}
      {externalLoadedName === undefined ? null : (
        <div className="mb-1.5 flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 p-2 text-xs">
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            <span className="truncate font-medium">{externalLoadedName}</span>
          </span>
          <span className="shrink-0 text-muted-foreground">
            <T>Loaded in NINA</T>
          </span>
        </div>
      )}
      {visibleSequences.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>
            No saved sequences yet. Add one here or ask an agent to plan a target, and it appears
            here.
          </T>
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {visibleSequences.map((sequence) => {
            const isLoaded = sequence.name === matchedLoadedName;
            return (
              <li
                key={sequence.name}
                className={
                  isLoaded
                    ? "flex items-center gap-2 rounded-md border border-ring/40 bg-muted/50 p-2 text-xs"
                    : "flex items-center gap-2 rounded-md bg-muted/40 p-2 text-xs"
                }
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    {isLoaded ? (
                      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
                    ) : null}
                    <span className="truncate font-medium">{sequence.name}</span>
                    {isLoaded ? (
                      <span className="shrink-0 text-success">
                        <T>Loaded</T>
                      </span>
                    ) : null}
                  </span>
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
                    requestCommand(
                      { action: "load", name: sequence.name },
                      gt("{name} is loaded in NINA. Start it when the rig is ready.", {
                        name: sequence.name,
                      }),
                    )
                  }
                >
                  <UploadIcon />
                </Button>
                {onSave ? (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={!canEdit}
                    aria-label={gt("Edit {name}", { name: sequence.name })}
                    onClick={() => openEditEditor(sequence)}
                  >
                    <PencilIcon />
                  </Button>
                ) : null}
                {onDelete ? (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={!canEdit}
                    aria-label={gt("Delete {name}", { name: sequence.name })}
                    onClick={() => onDelete(sequence.name)}
                  >
                    <Trash2Icon />
                  </Button>
                ) : null}
              </li>
            );
          })}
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
      {onSave ? (
        <ObservatorySequenceEditor
          environmentId={environmentId}
          open={editor.mode !== "closed"}
          draftKey={editor.mode === "closed" ? "closed" : `${editor.mode}-${editor.key}`}
          initialSequence={editor.mode === "edit" ? editor.sequence : null}
          existingNames={sequences.map((sequence) => sequence.name)}
          availableFilters={availableFilters}
          onOpenChange={(open) => {
            if (!open) setEditor({ mode: "closed" });
          }}
          onSave={(sequence, previousName) => {
            const scoped =
              sequence.instanceId === undefined && instanceId !== undefined
                ? { ...sequence, instanceId }
                : sequence;
            onSave(scoped, previousName);
            setEditor({ mode: "closed" });
          }}
        />
      ) : null}
    </div>
  );
}
