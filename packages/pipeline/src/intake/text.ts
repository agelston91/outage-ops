// Plain text out of the markup that feeds and GDELT send. The results are still other people's text: they are
// escaped again wherever they reach HTML.

const XML_NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const HTML_NAMED: Record<string, string> = {
  ...XML_NAMED,
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  middot: "·",
  bull: "•",
  aacute: "á",
  agrave: "à",
  acirc: "â",
  auml: "ä",
  ccedil: "ç",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  euml: "ë",
  iacute: "í",
  iuml: "ï",
  ntilde: "ñ",
  oacute: "ó",
  ocirc: "ô",
  ouml: "ö",
  uacute: "ú",
  uuml: "ü",
  szlig: "ß",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Ntilde: "Ñ",
  Oacute: "Ó",
  Uacute: "Ú",
};

function decodeWith(named: Record<string, string>, s: string): string {
  // One pass: "&amp;#39;" becomes "&#39;", not "'".
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, ref: string) => {
    if (ref.startsWith("#")) {
      const code = ref[1] === "x" || ref[1] === "X" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      // Control characters (an escape sequence spelled &#27;[2K) stay as written: they'd reach a terminal or a log.
      const control = (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f);
      const ok = Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) && !control;
      return ok ? String.fromCodePoint(code) : whole;
    }
    return named[ref] ?? whole;
  });
}

/** Decodes XML's five named references and numeric ones, once. */
export const decodeXml = (s: string) => decodeWith(XML_NAMED, s);
/** Decodes HTML character references once: numeric ones and the common named ones. Unknown names stay as written. */
export const decodeEntities = (s: string) => decodeWith(HTML_NAMED, s);

const INLINE = /^(a|abbr|b|cite|code|em|font|i|mark|q|s|small|span|strong|sub|sup|u)$/i;
/** Removes tags: inline ones (<b>, <em>) without a trace, others (<p>, <br>) leaving a space. A lone "<" stays. */
export function stripTags(s: string): string {
  return s.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^<>]*>/g, (_tag, name: string) => (INLINE.test(name) ? "" : " "));
}

/** Removes control characters, collapses runs of whitespace (no-break spaces included) and trims. */
export const squeeze = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/[\s ]+/g, " ")
    .trim();

/** Text from an HTML fragment: tags out, entities decoded, spaces collapsed. */
export const textFromHtml = (html: string) => squeeze(decodeEntities(stripTags(html)));

/**
 * GDELT's titles have spaces before punctuation ("Hall , Bruin Plaza", "storm ."); takes them out. Numbers are not
 * joined: "30 , 500" may be one number or a date and a count ("Nov . 30 , 500 homes"), and a wrong join changes
 * the meaning where a stray space only looks odd.
 */
export function tidyTitle(title: string): string {
  return squeeze(decodeEntities(title))
    .replace(/ ([,.;:!?%)\]])/g, "$1")
    .replace(/([([]) /g, "$1");
}

/** Cuts text to at most `max` characters, at a word where it can, ending with "…". */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
