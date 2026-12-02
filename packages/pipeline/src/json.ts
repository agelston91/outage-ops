// How data files are written: incidents, queue items and run lines all use these bytes.

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};
/** Sorted keys, two-space indent, trailing newline: the same input always gives the same bytes. */
export const stableJson = (value: unknown) => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
