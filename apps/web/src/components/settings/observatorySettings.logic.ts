import type {
  ObservatoryNinaInstance,
  ObservatoryRemoteRig,
  ObservatorySettings,
} from "@t3tools/contracts";

/** A whole-number TCP port, or null when the text is not one. */
export function parseApiPort(text: string): number | null {
  const value = text.trim();
  if (!/^\d+$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65_535 ? port : null;
}

/** Empty clears the pier camera; otherwise only plain RTSP is accepted. */
export function isPierCameraUrl(text: string): boolean {
  const value = text.trim();
  if (value === "") return true;
  try {
    return new URL(value).protocol === "rtsp:";
  } catch {
    return false;
  }
}

/** Remote rig servers speak http:// or https://. */
export function isRemoteRigUrl(text: string): boolean {
  const value = text.trim();
  if (value === "") return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host !== "";
  } catch {
    return false;
  }
}

export function nextRemoteRigId(
  existing: ReadonlyArray<ObservatoryRemoteRig>,
  name: string,
): string {
  const used = new Set(existing.map((rig) => rig.id));
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "remote-rig";
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export function upsertRemoteRig(
  existing: ReadonlyArray<ObservatoryRemoteRig>,
  next: ObservatoryRemoteRig,
): ReadonlyArray<ObservatoryRemoteRig> {
  const index = existing.findIndex((item) => item.id === next.id);
  if (index === -1) return [...existing, next];
  return existing.map((item) => (item.id === next.id ? next : item));
}

/** Adds another NINA instance; seeding from single-instance settings on the first split. */
export function appendNinaInstance(
  nina: ObservatorySettings["nina"],
): ReadonlyArray<ObservatoryNinaInstance> {
  const existing = nina.instances;
  const base: ReadonlyArray<ObservatoryNinaInstance> =
    existing.length === 0
      ? [
          {
            id: "rig-1",
            name: "Rig 1",
            port: nina.port,
            profileId: "",
            autoStart: nina.autoStart,
          },
        ]
      : existing;
  const usedIds = new Set(base.map((item) => item.id));
  const usedPorts = new Set(base.map((item) => item.port));
  let index = base.length + 1;
  while (usedIds.has(`rig-${index}`)) index += 1;
  let port = Math.min(65_535, Math.max(1, (base.at(-1)?.port ?? nina.port) + 1));
  while (usedPorts.has(port) && port < 65_535) port += 1;
  return [
    ...base,
    {
      id: `rig-${index}`,
      name: `Rig ${index}`,
      port,
      profileId: "",
      autoStart: false,
    },
  ];
}
