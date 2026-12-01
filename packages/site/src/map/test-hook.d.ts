import type { MapHandle } from "./main.ts";

declare global {
  interface Window {
    /** Dev and test builds only (PUBLIC_OO_TEST): the map, for the browser tests. */
    __ooMap?: MapHandle;
  }
}
