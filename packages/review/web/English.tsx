// A headline or quote in another language (T4.1b): its English first, marked as a machine translation, then the
// original, so a reviewer who reads only English can decide the card. Third-party text both, so React text only.
import type { ReactNode } from "react";

export const MT_LABEL = "machine-translated";

/** The label that goes beside every English the model gave. */
export const MachineTranslated = () => <span className="badge mt">{MT_LABEL}</span>;

/**
 * `en` as the model gave it: a string is the English, shown first with the label and then the original; null (the
 * original is English) or absent (not checked) shows the original alone. `wrap` puts quote marks around both.
 */
export function English({ en, original, wrap }: { en: string | null | undefined; original: string; wrap?: (text: string) => ReactNode }) {
  const show = wrap ?? ((text: string) => text);
  if (typeof en !== "string") return <>{show(original)}</>;
  return (
    <>
      <span lang="en">{show(en)}</span> <MachineTranslated /> <span className="original">{show(original)}</span>
    </>
  );
}
