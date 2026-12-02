import type { ObservatoryEquipmentCommand } from "@t3tools/contracts";

/** Safety or abort commands run without pausing for controller takeover confirmation. */
export function isImmediateEquipmentStop(command: ObservatoryEquipmentCommand): boolean {
  switch (command.target) {
    case "mount":
    case "guider":
    case "dome":
      return command.action === "stop";
    case "camera":
      return command.action === "abort";
    case "focuser":
      return command.action === "stop" || command.action === "cancelAutofocus";
    default:
      return false;
  }
}

export function parsePositiveNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseOptionalNonNegativeInt(raw: string): number | undefined | null {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseCoolingTempC(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= -50 && parsed <= 30 ? parsed : null;
}

export function parseIntInRange(raw: string, min: number, max = Infinity): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}
