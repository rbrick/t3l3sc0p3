import type { ObservatoryRig } from "@t3tools/contracts";

export interface ObservatoryRigDraft {
  readonly id: string;
  readonly name: string;
  readonly ninaUrl: string;
  readonly pierCameraRtspUrl: string;
}

export type ObservatoryRigDraftError = "id" | "name" | "ninaUrl" | "pierCameraRtspUrl";

const hasProtocol = (value: string, protocols: ReadonlySet<string>) => {
  try {
    return protocols.has(new URL(value).protocol);
  } catch {
    return false;
  }
};

export function observatoryRigDraftError(
  draft: ObservatoryRigDraft,
): ObservatoryRigDraftError | null {
  if (draft.id.trim() === "") return "id";
  if (draft.name.trim() === "") return "name";
  if (!hasProtocol(draft.ninaUrl.trim(), new Set(["http:", "https:"]))) return "ninaUrl";
  const camera = draft.pierCameraRtspUrl.trim();
  if (camera !== "" && !hasProtocol(camera, new Set(["rtsp:", "rtsps:"]))) {
    return "pierCameraRtspUrl";
  }
  return null;
}

export function observatoryRigFromDraft(draft: ObservatoryRigDraft): ObservatoryRig {
  const camera = draft.pierCameraRtspUrl.trim();
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    ninaUrl: draft.ninaUrl.trim(),
    ...(camera === "" ? {} : { pierCameraRtspUrl: camera }),
  };
}

export function saveObservatoryRig(
  rigs: ReadonlyArray<ObservatoryRig>,
  originalId: string | null,
  rig: ObservatoryRig,
): ReadonlyArray<ObservatoryRig> {
  const withoutOriginal =
    originalId === null ? rigs : rigs.filter((candidate) => candidate.id !== originalId);
  const duplicate = withoutOriginal.findIndex((candidate) => candidate.id === rig.id);
  if (duplicate === -1) return [...withoutOriginal, rig];
  return withoutOriginal.map((candidate, index) => (index === duplicate ? rig : candidate));
}

export const observatoryRigDraft = (rig?: ObservatoryRig): ObservatoryRigDraft => ({
  id: rig?.id ?? "",
  name: rig?.name ?? "",
  ninaUrl: rig?.ninaUrl ?? "",
  pierCameraRtspUrl: rig?.pierCameraRtspUrl ?? "",
});
