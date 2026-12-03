// Which of the desk's keys a key press is, if any. Pure code with no DOM types, so Node's tests can call it.

/** As much of a KeyboardEvent as the desk reads. */
export type KeyPress = {
  key: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
};
export type KeyMap = Record<string, () => void>;

/** Keys that may act again while held: moving. */
const REPEATABLE = new Set(["j", "k", "ArrowDown", "ArrowUp"]);

/**
 * The action for a key press; "swallow" for a held key's repeat that only moving may use (the press is the desk's,
 * so the browser shouldn't act on it either, but it does nothing: holding A can't approve the cards behind this one);
 * undefined for a key the desk leaves alone: typed into a field, pressed with Ctrl, Alt or the command key, or not one
 * of its keys. A letter matches whatever its case (Shift, Caps Lock).
 */
export function keyAction(keys: KeyMap, press: KeyPress): (() => void) | "swallow" | undefined {
  if (press.ctrlKey || press.metaKey || press.altKey) return undefined;
  const target = press.target;
  if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName ?? ""))) return undefined;
  const name = Object.hasOwn(keys, press.key) ? press.key : press.key.toLowerCase();
  const action = Object.hasOwn(keys, name) ? keys[name] : undefined;
  if (!action) return undefined;
  return press.repeat && !REPEATABLE.has(name) ? "swallow" : action;
}
