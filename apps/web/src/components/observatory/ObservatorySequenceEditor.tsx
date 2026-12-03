import type {
  EnvironmentId,
  ObservatorySequence,
  ObservatorySessionStep,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  OBSERVATORY_SESSION_STEPS,
  SESSION_STEP_LABELS,
  emptyExposureRowDraft,
  emptySequenceDraft,
  formatSequenceDraftError,
  moveSessionStep,
  parseSequenceDraft,
  sequenceToDraft,
  type ExposureRowDraft,
  type SequenceDraft,
  type SequenceDraftError,
} from "./observatorySequenceEditor.logic";
import { ObservatoryFraming, type Framing } from "./ObservatoryFraming";

function withStepKeys(steps: ReadonlyArray<ObservatorySessionStep>) {
  const counts = new Map<ObservatorySessionStep, number>();
  return steps.map((step) => {
    const count = (counts.get(step) ?? 0) + 1;
    counts.set(step, count);
    return { key: `${step}-${count}`, step };
  });
}

function StepListEditor({
  title,
  steps,
  onChange,
}: {
  readonly title: string;
  readonly steps: ReadonlyArray<ObservatorySessionStep>;
  readonly onChange: (next: ReadonlyArray<ObservatorySessionStep>) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const keyedSteps = withStepKeys(steps);

  return (
    <div className="grid gap-1.5 rounded-md border border-border/60 bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-xs">{title}</span>
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="outline" />}>
            <PlusIcon className="size-3" />
            <T>Add step</T>
          </MenuTrigger>
          <MenuPopup align="end">
            {OBSERVATORY_SESSION_STEPS.map((step) => (
              <MenuItem key={step} onClick={() => onChange([...steps, step])}>
                {resolve(SESSION_STEP_LABELS[step])}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
      {keyedSteps.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>Uses default steps.</T>
        </p>
      ) : (
        <ol className="grid gap-1">
          {keyedSteps.map(({ key, step }, index) => {
            const label = resolve(SESSION_STEP_LABELS[step]);
            return (
              <li
                key={key}
                className="flex items-center gap-1 rounded bg-background/60 px-2 py-1 text-xs"
              >
                <span className="w-5 shrink-0 font-mono text-muted-foreground">{index + 1}.</span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === 0}
                  aria-label={gt`Move ${{ step: label }} up`}
                  onClick={() => onChange(moveSessionStep(steps, index, -1))}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === steps.length - 1}
                  aria-label={gt`Move ${{ step: label }} down`}
                  onClick={() => onChange(moveSessionStep(steps, index, 1))}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Remove ${{ step: label }}`}
                  onClick={() =>
                    onChange(steps.filter((_, candidateIndex) => candidateIndex !== index))
                  }
                >
                  <Trash2Icon />
                </Button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** The draft's target as a framing, once it has usable coordinates. */
function draftFraming(draft: SequenceDraft): Framing | null {
  const raDeg = Number(draft.raDeg);
  const decDeg = Number(draft.decDeg);
  if (draft.raDeg.trim() === "" || draft.decDeg.trim() === "") return null;
  if (!Number.isFinite(raDeg) || !Number.isFinite(decDeg)) return null;
  const positionAngleDeg = Number(draft.positionAngleDeg);
  return {
    targetName: draft.targetName,
    raDeg,
    decDeg,
    positionAngleDeg: Number.isFinite(positionAngleDeg) ? positionAngleDeg : 0,
  };
}

function SequenceEditorForm({
  environmentId,
  initialSequence,
  existingNames,
  availableFilters,
  onCancel,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialSequence: ObservatorySequence | null;
  readonly existingNames: ReadonlyArray<string>;
  readonly availableFilters?: ReadonlyArray<string> | undefined;
  readonly onCancel: () => void;
  readonly onSave: (sequence: ObservatorySequence, previousName?: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const formId = useId();
  const baseId = useId();
  const editingName = initialSequence?.name;
  const [draft, setDraft] = useState<SequenceDraft>(() =>
    initialSequence ? sequenceToDraft(initialSequence) : emptySequenceDraft(availableFilters?.[0]),
  );
  const [nextRowId, setNextRowId] = useState(() => (initialSequence?.exposures.length ?? 1) + 1);
  const [error, setError] = useState<SequenceDraftError | null>(null);
  const filterChoices = availableFilters ?? [];

  const updateDraft = (patch: Partial<SequenceDraft>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const updateExposure = (id: string, patch: Partial<ExposureRowDraft>) => {
    setError(null);
    setDraft((current) => ({
      ...current,
      exposures: current.exposures.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    }));
  };

  const addExposure = () => {
    setError(null);
    const id = `row-${nextRowId}`;
    setNextRowId(nextRowId + 1);
    setDraft((current) => ({
      ...current,
      exposures: [...current.exposures, emptyExposureRowDraft(filterChoices[0] ?? "", id)],
    }));
  };

  const removeExposure = (id: string) => {
    setError(null);
    setDraft((current) => ({
      ...current,
      exposures: current.exposures.filter((row) => row.id !== id),
    }));
  };

  const submit = () => {
    const result = parseSequenceDraft(draft, existingNames, editingName);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSave(result.sequence, editingName);
    onCancel();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{initialSequence ? <T>Edit sequence</T> : <T>New sequence</T>}</DialogTitle>
        <DialogDescription>
          <T>Save a reusable imaging plan that can be loaded directly into NINA.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`${baseId}-name`}>
              <T>Sequence name</T>
            </Label>
            <Input
              id={`${baseId}-name`}
              placeholder={gt`e.g. M31 LRGB`}
              value={draft.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
              autoFocus
            />
          </div>

          <fieldset className="grid gap-2.5">
            <legend className="font-medium text-sm">
              <T>Target</T>
            </legend>
            <div className="grid gap-1.5">
              <Label htmlFor={`${baseId}-target-name`}>
                <T>Target name</T>
              </Label>
              <Input
                id={`${baseId}-target-name`}
                placeholder={gt`e.g. Andromeda Galaxy`}
                value={draft.targetName}
                onChange={(event) => updateDraft({ targetName: event.target.value })}
              />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-ra`}>
                  <T>RA (deg, 0–360)</T>
                </Label>
                <Input
                  id={`${baseId}-ra`}
                  type="number"
                  step="any"
                  font="mono"
                  placeholder="10.6847"
                  value={draft.raDeg}
                  onChange={(event) => updateDraft({ raDeg: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-dec`}>
                  <T>Dec (deg, -90–90)</T>
                </Label>
                <Input
                  id={`${baseId}-dec`}
                  type="number"
                  step="any"
                  font="mono"
                  placeholder="41.2687"
                  value={draft.decDeg}
                  onChange={(event) => updateDraft({ decDeg: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-pa`}>
                  <T>Position angle (deg)</T>
                </Label>
                <Input
                  id={`${baseId}-pa`}
                  type="number"
                  step="any"
                  font="mono"
                  placeholder={gt`Optional`}
                  value={draft.positionAngleDeg}
                  onChange={(event) => updateDraft({ positionAngleDeg: event.target.value })}
                />
              </div>
            </div>
            <details open={initialSequence === null}>
              <summary className="cursor-pointer text-sm">
                <T>Frame on the sky</T>
              </summary>
              <div className="mt-2">
                <ObservatoryFraming
                  environmentId={environmentId}
                  value={draftFraming(draft)}
                  onChange={(framing) =>
                    updateDraft({
                      ...(framing.targetName ? { targetName: framing.targetName } : {}),
                      raDeg: framing.raDeg.toFixed(5),
                      decDeg: framing.decDeg.toFixed(5),
                      positionAngleDeg: String(Math.round(framing.positionAngleDeg)),
                    })
                  }
                />
              </div>
            </details>
          </fieldset>

          <fieldset className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <legend className="font-medium text-sm">
                <T>Exposures</T>
              </legend>
              <Button type="button" size="xs" variant="outline" onClick={addExposure}>
                <PlusIcon className="size-3" />
                <T>Add exposure</T>
              </Button>
            </div>
            <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_auto] gap-2 px-1 text-muted-foreground text-xs sm:grid">
              <span>
                <T>Filter</T>
              </span>
              <span>
                <T>Exposure (s)</T>
              </span>
              <span>
                <T>Count</T>
              </span>
              <span>
                <T>Gain</T>
              </span>
              <span>
                <T>Bin</T>
              </span>
              <span className="w-7" aria-hidden />
            </div>
            <div className="grid gap-2">
              {draft.exposures.map((row, index) => (
                <div
                  key={row.id}
                  className="grid grid-cols-2 gap-2 rounded-md border border-border/60 p-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_auto] sm:items-center sm:border-0 sm:p-0"
                >
                  <div className="col-span-2 flex items-center gap-1 sm:col-span-1">
                    <Input
                      size="sm"
                      aria-label={gt`Filter for exposure ${{ row: index + 1 }}`}
                      placeholder={gt`None`}
                      value={row.filter}
                      onChange={(event) => updateExposure(row.id, { filter: event.target.value })}
                    />
                    {filterChoices.length > 0 ? (
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="outline"
                              aria-label={gt`Choose filter for exposure ${{ row: index + 1 }}`}
                            />
                          }
                        >
                          <ChevronDownIcon />
                        </MenuTrigger>
                        <MenuPopup align="end">
                          <MenuItem onClick={() => updateExposure(row.id, { filter: "" })}>
                            <T>No filter</T>
                          </MenuItem>
                          {filterChoices.map((filterName) => (
                            <MenuItem
                              key={filterName}
                              onClick={() => updateExposure(row.id, { filter: filterName })}
                            >
                              {filterName}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : null}
                  </div>
                  <Input
                    size="sm"
                    type="number"
                    step="any"
                    font="mono"
                    aria-label={gt`Exposure duration in seconds for row ${{ row: index + 1 }}`}
                    placeholder="300"
                    value={row.exposureSec}
                    onChange={(event) =>
                      updateExposure(row.id, { exposureSec: event.target.value })
                    }
                  />
                  <Input
                    size="sm"
                    type="number"
                    step="1"
                    font="mono"
                    aria-label={gt`Frame count for exposure ${{ row: index + 1 }}`}
                    placeholder="20"
                    value={row.count}
                    onChange={(event) => updateExposure(row.id, { count: event.target.value })}
                  />
                  <Input
                    size="sm"
                    type="number"
                    step="1"
                    font="mono"
                    aria-label={gt`Gain for exposure ${{ row: index + 1 }}`}
                    placeholder={gt`Gain`}
                    value={row.gain}
                    onChange={(event) => updateExposure(row.id, { gain: event.target.value })}
                  />
                  <Input
                    size="sm"
                    type="number"
                    step="1"
                    font="mono"
                    aria-label={gt`Binning for exposure ${{ row: index + 1 }}`}
                    placeholder="1–4"
                    value={row.binning}
                    onChange={(event) => updateExposure(row.id, { binning: event.target.value })}
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={draft.exposures.length <= 1}
                    aria-label={gt`Remove exposure ${{ row: index + 1 }}`}
                    onClick={() => removeExposure(row.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
            </div>
          </fieldset>

          <fieldset className="grid gap-3">
            <legend className="font-medium text-sm">
              <T>Imaging options</T>
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-cool`}>
                  <T>Cool camera to (°C)</T>
                </Label>
                <Input
                  id={`${baseId}-cool`}
                  type="number"
                  step="any"
                  font="mono"
                  placeholder={gt`Leave blank for uncooled`}
                  value={draft.coolToC}
                  onChange={(event) => updateDraft({ coolToC: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-dither`}>
                  <T>Dither every (frames)</T>
                </Label>
                <Input
                  id={`${baseId}-dither`}
                  type="number"
                  step="1"
                  font="mono"
                  placeholder={gt`Never`}
                  value={draft.ditherEvery}
                  onChange={(event) => updateDraft({ ditherEvery: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-altitude`}>
                  <T>Wait until target above (°)</T>
                </Label>
                <Input
                  id={`${baseId}-altitude`}
                  type="number"
                  step="any"
                  font="mono"
                  placeholder={gt`Don't wait`}
                  value={draft.minAltitudeDeg}
                  onChange={(event) => updateDraft({ minAltitudeDeg: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${baseId}-dawn`}>
                  <T>Minutes after nautical dawn</T>
                </Label>
                <Input
                  id={`${baseId}-dawn`}
                  type="number"
                  step="1"
                  font="mono"
                  placeholder="0"
                  value={draft.dawnOffsetMin}
                  onChange={(event) => updateDraft({ dawnOffsetMin: event.target.value })}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.autofocus}
                  onCheckedChange={(checked) => updateDraft({ autofocus: checked === true })}
                />
                <T>Autofocus</T>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.center}
                  onCheckedChange={(checked) => updateDraft({ center: checked === true })}
                />
                <T>Plate-solve and center</T>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.guide}
                  onCheckedChange={(checked) => updateDraft({ guide: checked === true })}
                />
                <T>Guide</T>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.waitForDusk}
                  onCheckedChange={(checked) => updateDraft({ waitForDusk: checked === true })}
                />
                <T>Wait for dusk</T>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.park}
                  onCheckedChange={(checked) => updateDraft({ park: checked === true })}
                />
                <T>Send mount home at end</T>
              </label>
            </div>
          </fieldset>

          <details
            open={
              (initialSequence?.startup?.length ?? 0) > 0 ||
              (initialSequence?.teardown?.length ?? 0) > 0 ||
              (initialSequence?.onUnsafe?.length ?? 0) > 0
            }
          >
            <summary className="cursor-pointer font-medium text-sm">
              <T>Startup & teardown steps</T>
            </summary>
            <div className="mt-2 grid gap-2">
              <p className="text-muted-foreground text-xs">
                <T>
                  Optional ordered steps before and after imaging. Leaving a list empty uses the
                  default sequence (unpark and cool to start; warm and find home to finish). Prefer
                  Find home over Park: home faces north, the park position may not. Disconnecting
                  frees devices from NINA and ASCOM without powering them off.
                </T>
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <StepListEditor
                  title={gt`Startup`}
                  steps={draft.startup}
                  onChange={(startup) => updateDraft({ startup })}
                />
                <StepListEditor
                  title={gt`Teardown`}
                  steps={draft.teardown}
                  onChange={(teardown) => updateDraft({ teardown })}
                />
              </div>
              <p className="text-muted-foreground text-xs">
                <T>
                  When the safety monitor turns unsafe while imaging, such as the roof closing, the
                  running exposure stops and these steps run. Needs NINA's Sequencer Powerups
                  plugin; leave empty without it.
                </T>
              </p>
              <StepListEditor
                title={gt`When unsafe`}
                steps={draft.onUnsafe}
                onChange={(onUnsafe) => updateDraft({ onUnsafe })}
              />
            </div>
          </details>

          {error === null ? null : (
            <p role="alert" className="text-destructive text-xs">
              {formatSequenceDraftError(error, resolve)}
            </p>
          )}
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button type="button" variant="outline" onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" form={formId}>
          {initialSequence ? <T>Save changes</T> : <T>Save sequence</T>}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Modal form for creating or editing a saved observatory imaging sequence. */
export function ObservatorySequenceEditor({
  environmentId,
  open,
  draftKey,
  initialSequence,
  existingNames,
  availableFilters,
  onOpenChange,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly draftKey: string;
  readonly initialSequence: ObservatorySequence | null;
  readonly existingNames: ReadonlyArray<string>;
  readonly availableFilters?: ReadonlyArray<string> | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (sequence: ObservatorySequence, previousName?: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        {open ? (
          <SequenceEditorForm
            key={draftKey}
            environmentId={environmentId}
            initialSequence={initialSequence}
            existingNames={existingNames}
            availableFilters={availableFilters}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
