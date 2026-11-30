import { Fragment, useState } from "react";
import { T, useGT } from "gt-react";
import { EyeIcon, EyeOffIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { AuthAccessWriteScope, type ObservatoryRig } from "@t3tools/contracts";

import { useEnvironmentsWithScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ObservatoryCameraPreview } from "../observatory/ObservatoryCameraPreview";
import { ObservatoryRigStatusView } from "../observatory/ObservatoryRigStatus";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import {
  observatoryRigDraft,
  observatoryRigDraftError,
  observatoryRigFromDraft,
  saveObservatoryRig,
  type ObservatoryRigDraft,
} from "./observatorySettings.logic";

interface EditingRig {
  readonly originalId: string | null;
  readonly draft: ObservatoryRigDraft;
}

function RigEditor({
  editing,
  existing,
  disabled,
  onChange,
  onSave,
  onCancel,
}: {
  readonly editing: EditingRig;
  readonly existing: ReadonlyArray<ObservatoryRig>;
  readonly disabled: boolean;
  readonly onChange: (draft: ObservatoryRigDraft) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const error = observatoryRigDraftError(editing.draft);
  const normalizedId = editing.draft.id.trim();
  const duplicateId = existing.some(
    (rig) => rig.id === normalizedId && rig.id !== editing.originalId,
  );
  const field = (key: keyof ObservatoryRigDraft, value: string) =>
    onChange({ ...editing.draft, [key]: value });

  return (
    <div className="space-y-4 rounded-xl border border-border/60 bg-card/40 p-4 shadow-xs/5">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="observatory-rig-id">
            <T>Rig ID</T>
          </Label>
          <Input
            id="observatory-rig-id"
            value={editing.draft.id}
            placeholder="widefield"
            disabled={disabled}
            aria-invalid={error === "id" || duplicateId}
            onValueChange={(value) => field("id", value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="observatory-rig-name">
            <T>Name</T>
          </Label>
          <Input
            id="observatory-rig-name"
            value={editing.draft.name}
            placeholder={gt("Widefield rig")}
            disabled={disabled}
            aria-invalid={error === "name"}
            onValueChange={(value) => field("name", value)}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="observatory-nina-url">
          <T>NINA Advanced API URL</T>
        </Label>
        <Input
          id="observatory-nina-url"
          value={editing.draft.ninaUrl}
          placeholder="http://imaging-pc:1888"
          disabled={disabled}
          aria-invalid={error === "ninaUrl"}
          onValueChange={(value) => field("ninaUrl", value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="observatory-camera-url">
          <T>Pier camera RTSP URL</T>
        </Label>
        <Input
          id="observatory-camera-url"
          value={editing.draft.pierCameraRtspUrl}
          placeholder="rtsp://camera-pc:8554/piercam"
          disabled={disabled}
          aria-invalid={error === "pierCameraRtspUrl"}
          onValueChange={(value) => field("pierCameraRtspUrl", value)}
        />
        <span className="font-normal text-muted-foreground text-xs">
          <T>Optional. Keep this stream private; T3 will proxy it through authenticated access.</T>
        </span>
      </div>
      {duplicateId ? (
        <p className="text-destructive text-sm">
          <T>Rig IDs must be unique.</T>
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={disabled} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button disabled={disabled || error !== null || duplicateId} onClick={onSave}>
          <T>Save rig</T>
        </Button>
      </div>
    </div>
  );
}

export function ObservatorySettings() {
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["observatoryRigs"]);
  const { connectedEnvironments } = useSettingsScope();
  const writable = useEnvironmentsWithScope(connectedEnvironments, AuthAccessWriteScope);
  const canWrite =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((environment) => writable.has(environment.environmentId));
  const [editing, setEditing] = useState<EditingRig | null>(null);
  const [viewingRigId, setViewingRigId] = useState<string | null>(null);
  const rigs = settings.observatoryRigs;
  const previewEnvironmentId =
    connectedEnvironments.length === 1 ? connectedEnvironments[0]!.environmentId : null;

  const save = () => {
    if (editing === null || observatoryRigDraftError(editing.draft) !== null) return;
    const rig = observatoryRigFromDraft(editing.draft);
    const next = saveObservatoryRig(rigs, editing.originalId, rig);
    updateSettings({ observatoryRigs: next }, { onFailed: () => setEditing(editing) });
    setEditing(null);
  };

  const remove = (id: string) => {
    updateSettings({ observatoryRigs: rigs.filter((rig) => rig.id !== id) });
    if (editing?.originalId === id) setEditing(null);
  };

  const addAction = (
    <Button
      size="sm"
      variant="outline"
      disabled={!canWrite || mixed || editing !== null}
      onClick={() => setEditing({ originalId: null, draft: observatoryRigDraft() })}
    >
      <PlusIcon className="size-3.5" />
      <T>Add rig</T>
    </Button>
  );

  return (
    <SettingsSection id="observatory-rigs" title={gt("Telescope rigs")} headerAction={addAction}>
      <p className="px-4 py-3 text-muted-foreground text-sm">
        <T>
          Connect each telescope to its NINA Advanced API. Agents select a rig explicitly before
          moving hardware or running a sequence.
        </T>
      </p>
      {mixed ? (
        <SettingsRow
          serverScoped
          mixed
          settingKeys={["observatoryRigs"]}
          title={gt("Different rigs are configured")}
          description={gt("Select one environment to edit its telescope rigs.")}
        />
      ) : rigs.length === 0 && editing === null ? (
        <p className="px-4 py-3 text-muted-foreground text-sm">
          <T>No telescope rigs configured.</T>
        </p>
      ) : (
        <SettingsGroup variant="plain" className="px-2 pb-2">
          {rigs.map((rig) => (
            <Fragment key={rig.id}>
              <SettingsRow
                serverScoped
                settingKeys={["observatoryRigs"]}
                title={rig.name}
                description={
                  <span className="grid gap-0.5 font-mono text-xs">
                    <span>{rig.id}</span>
                    <span>{rig.ninaUrl}</span>
                    {rig.pierCameraRtspUrl ? <span>{rig.pierCameraRtspUrl}</span> : null}
                  </span>
                }
                control={
                  <span className="flex gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={
                        rig.pierCameraRtspUrl === undefined || previewEnvironmentId === null
                      }
                      aria-label={
                        viewingRigId === rig.id
                          ? gt("Stop watching {name}", { name: rig.name })
                          : gt("Watch {name}", { name: rig.name })
                      }
                      onClick={() => setViewingRigId(viewingRigId === rig.id ? null : rig.id)}
                    >
                      {viewingRigId === rig.id ? <EyeOffIcon /> : <EyeIcon />}
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={!canWrite || editing !== null}
                      aria-label={gt("Edit {name}", { name: rig.name })}
                      onClick={() =>
                        setEditing({ originalId: rig.id, draft: observatoryRigDraft(rig) })
                      }
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={!canWrite || editing !== null}
                      aria-label={gt("Remove {name}", { name: rig.name })}
                      onClick={() => remove(rig.id)}
                    >
                      <Trash2Icon />
                    </Button>
                  </span>
                }
              />
              {viewingRigId === rig.id && previewEnvironmentId !== null ? (
                <div className="px-2 pb-3">
                  <div className="grid gap-3 lg:grid-cols-2">
                    <ObservatoryCameraPreview environmentId={previewEnvironmentId} rigId={rig.id} />
                    <ObservatoryRigStatusView environmentId={previewEnvironmentId} rigId={rig.id} />
                  </div>
                </div>
              ) : null}
            </Fragment>
          ))}
        </SettingsGroup>
      )}
      {editing ? (
        <div className="p-3">
          <RigEditor
            editing={editing}
            existing={rigs}
            disabled={!canWrite}
            onChange={(draft) => setEditing({ ...editing, draft })}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        </div>
      ) : null}
    </SettingsSection>
  );
}
