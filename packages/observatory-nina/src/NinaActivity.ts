import type { ImageSummary, SequenceActivity } from "@t3tools/observatory-core/driver";

// The Advanced API leaves `/sequence/json` and `/image-history` untyped, so read them field by
// field and give up quietly on anything unexpected rather than failing the whole status.

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Follows RUNNING containers down to the running instruction. */
export const sequenceActivity = (response: unknown): SequenceActivity | undefined => {
  if (!Array.isArray(response)) return undefined;
  const runningPath: Array<string> = [];
  let level: ReadonlyArray<unknown> = response;
  for (;;) {
    const running = level
      .map(record)
      .find((node) => text(node?.["Status"])?.toUpperCase() === "RUNNING");
    if (running === undefined) break;
    const name = text(running["Name"]);
    if (name !== undefined && name !== "") runningPath.push(name);
    const items = running["Items"];
    if (!Array.isArray(items)) break;
    level = items;
  }
  return { running: runningPath.length > 0, runningPath };
};

/** `/image-history?index=` answers with the entry, or a one-entry list on some plugin versions. */
export const imageSummary = (index: number, response: unknown): ImageSummary | undefined => {
  const entry = record(Array.isArray(response) ? response.at(-1) : response);
  if (entry === undefined) return undefined;
  const exposureSec = number(entry["ExposureTime"]);
  if (exposureSec === undefined) return undefined;
  return {
    index,
    imageType: text(entry["ImageType"]) ?? "LIGHT",
    takenAt: text(entry["Date"]) ?? "",
    targetName: text(entry["TargetName"]) ?? "",
    filter: text(entry["Filter"]) ?? "",
    exposureSec,
    hfr: number(entry["HFR"]),
    stars: number(entry["Stars"]),
  };
};
