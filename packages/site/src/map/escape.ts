// The only way text enters popup HTML. Headlines, places and notes come from other people's pages, so they are
// always text, never markup (the old CS1 map built its popups from raw strings).
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Changes only <, >, & and both quotes; every other character, Cyrillic and emoji included, stays as it is. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ENTITIES[c] as string);
}
