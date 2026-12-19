// Edit's "Save copy" writes `<name>_edited.<ext>`, then `<name>_edited 2` …
// (copy_path in edit.rs), next to the original. Previous/Next step over those.

const stemOf = (name: string) => name.replace(/\.[^.]*$/, "").toLowerCase();

/** True for an edited copy whose original is also in the folder (the extension may differ). */
function isEditedCopy(name: string, stems: Set<string>): boolean {
  const m = /^(.+)_edited(?: \d+)?$/.exec(stemOf(name));
  return m !== null && stems.has(m[1]);
}

/**
 * The image before (`step` -1) or after (1) `current`, skipping edited copies,
 * or null at the end of the folder.
 */
export function neighbourImage(names: string[], current: string, step: 1 | -1): string | null {
  const at = names.indexOf(current);
  if (at < 0) return null;
  const stems = new Set(names.map(stemOf));
  for (let i = at + step; i >= 0 && i < names.length; i += step) {
    if (!isEditedCopy(names[i], stems)) return names[i];
  }
  return null;
}
