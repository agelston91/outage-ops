// The desk's keys: one handler for the whole page (keyAction says which key a press is). The latest key map is kept
// in a ref, set as each render commits (a layout effect), so a key always acts on the card that is on screen.
import { useEffect, useLayoutEffect, useRef } from "react";
import { keyAction } from "./keys.ts";
import type { KeyMap, KeyPress } from "./keys.ts";

export function useKeys(keys: KeyMap): void {
  const current = useRef(keys);
  useLayoutEffect(() => {
    current.current = keys;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = keyAction(current.current, event as unknown as KeyPress);
      if (action === undefined) return;
      event.preventDefault();
      if (action !== "swallow") action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
