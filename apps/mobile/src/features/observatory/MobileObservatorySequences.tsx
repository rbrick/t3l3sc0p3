import { sendObservatorySequenceCommand } from "@t3tools/client-runtime/observatory/status";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type {
  EnvironmentId,
  ObservatorySequence,
  ObservatorySequenceCommand,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { runMobileObservatoryEffect } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";

function summarizeSequence(sequence: ObservatorySequence): string {
  return sequence.exposures
    .map((row) => `${row.filter ?? ""} ${row.count}×${row.exposureSec}s`.trim())
    .join(" · ");
}

export function MobileObservatorySequences({
  environmentId,
  instanceId,
  sequences,
  loadedSequenceName,
  running,
  online,
  canOperate,
  controllerThreadId,
  onAfterCommand,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly sequences: ReadonlyArray<ObservatorySequence>;
  readonly loadedSequenceName?: string | undefined;
  readonly running: boolean;
  readonly online: boolean;
  readonly canOperate: boolean;
  readonly controllerThreadId?: ThreadId | undefined;
  readonly onAfterCommand: () => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const visibleSequences = sequences.filter(
    (sequence) =>
      sequence.instanceId === undefined ||
      instanceId === undefined ||
      sequence.instanceId === instanceId,
  );

  const runCommand = (command: ObservatorySequenceCommand, doneMessage: string) => {
    if (prepared._tag === "None" || busy) return;
    setBusy(true);
    setOutcome(null);
    void runMobileObservatoryEffect(
      sendObservatorySequenceCommand(prepared.value, command, { instance: instanceId }),
    )
      .then((result) => {
        setOutcome(
          result.ok ? { ok: true, message: doneMessage } : { ok: false, message: result.detail },
        );
        onAfterCommand();
      })
      .catch((cause) => {
        setOutcome({
          ok: false,
          message: errorDisplayMessage(cause) ?? gt("The rig could not be reached."),
        });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const requestCommand = (command: ObservatorySequenceCommand, doneMessage: string) => {
    if (
      controllerThreadId !== undefined &&
      (command.action === "load" || command.action === "start")
    ) {
      Dialog.confirm({
        title: gt("Take over rig control?"),
        message: gt("A chat session is currently driving this rig."),
        confirmText: gt("Continue"),
        onConfirm: () => runCommand(command, doneMessage),
      });
      return;
    }
    runCommand(command, doneMessage);
  };

  const controlsDisabled = busy || !canOperate || !online;

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <AppText textRole="headline" className="font-t3-semibold text-foreground">
          <T>Sequences</T>
        </AppText>
        <View className="flex-row items-center gap-2">
          <Button
            size="compact"
            tone="primary"
            icon="play"
            label={gt("Start")}
            disabled={controlsDisabled || running}
            onPress={() => requestCommand({ action: "start" }, gt("Sequence started."))}
          />
          <Button
            size="compact"
            tone="danger"
            icon="stop.fill"
            label={gt("Stop")}
            disabled={controlsDisabled || !running}
            onPress={() => runCommand({ action: "stop" }, gt("Sequence stopped."))}
          />
        </View>
      </View>

      {loadedSequenceName ? (
        <View className="flex-row items-center justify-between gap-2 rounded-xl bg-subtle px-3 py-2">
          <AppText textRole="footnote" className="flex-1 text-foreground">
            <T>
              Loaded: <Var>{loadedSequenceName}</Var>
            </T>
          </AppText>
          {running ? (
            <AppText textRole="caption" className="font-t3-semibold text-primary-text">
              <T>Running</T>
            </AppText>
          ) : null}
        </View>
      ) : null}

      {visibleSequences.length === 0 ? (
        <AppText textRole="footnote" className="text-foreground-muted">
          <T>No saved sequences on this rig yet.</T>
        </AppText>
      ) : (
        <View className="gap-2">
          {visibleSequences.map((sequence) => {
            const isLoaded = loadedSequenceName === sequence.name;
            return (
              <View
                key={sequence.name}
                className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-subtle p-3"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <AppText
                    textRole="footnote"
                    className="font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {sequence.name}
                  </AppText>
                  <AppText textRole="caption" className="text-foreground-muted" numberOfLines={1}>
                    {`${sequence.target.name} · ${summarizeSequence(sequence)}`}
                  </AppText>
                </View>
                <Button
                  size="compact"
                  tone={isLoaded ? "primary" : "secondary"}
                  label={isLoaded ? gt("Loaded") : gt("Load")}
                  disabled={controlsDisabled}
                  onPress={() =>
                    requestCommand(
                      { action: "load", name: sequence.name },
                      gt("Loaded sequence {name}.", { name: sequence.name }),
                    )
                  }
                />
              </View>
            );
          })}
        </View>
      )}

      {outcome ? (
        <AppText
          textRole="caption"
          className={outcome.ok ? "text-foreground-muted" : "text-danger-foreground"}
        >
          {outcome.message}
        </AppText>
      ) : null}
    </View>
  );
}
