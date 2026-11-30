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
