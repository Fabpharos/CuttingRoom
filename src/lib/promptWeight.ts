// NovelAI weight syntax in a prompt box: Ctrl + / Ctrl - (`adjustWeight`)
// and the emphasis highlight behind the text (`emphasisRuns`).
//
// A group is `N::text::` (or `lo~hi::text::`, the prompt engine's random
// weight); an unclosed one runs to the end of the text, as NovelAI reads it.
// Groups don't nest: the next `::` closes the open one.

export const WEIGHT_STEP = 0.1;

type Group = {
  /** Where the number starts. */
  open: number;
  contentStart: number;
  contentEnd: number;
  /** After the closing `::` (the text's end when unclosed). */
  close: number;
  lo: number;
  hi: number | null;
};

const NUM = /(-?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*~\s*(-?(?:\d+(?:\.\d+)?|\.\d+)))?::/y;

export function weightGroups(text: string): Group[] {
  const groups: Group[] = [];
  let open: Omit<Group, "contentEnd" | "close"> | null = null;
  let i = 0;
  while (i < text.length) {
    if (!open) {
      NUM.lastIndex = i;
      const m = (i === 0 || !/[\w.~]/.test(text[i - 1])) && NUM.exec(text);
      if (m) {
        open = { open: i, contentStart: i + m[0].length, lo: Number(m[1]), hi: m[2] === undefined ? null : Number(m[2]) };
        i += m[0].length;
        continue;
      }
    } else if (text.startsWith("::", i)) {
      groups.push({ ...open, contentEnd: i, close: i + 2 });
      open = null;
      i += 2;
      continue;
    }
    i++;
  }
  if (open) groups.push({ ...open, contentEnd: text.length, close: text.length });
  return groups;
}

const fmt = (w: number) => String(Number(w.toFixed(2)));

export type WeightEdit = {
  /** The range of the old text to replace, and what goes there. */
  from: number;
  to: number;
  insert: string;
  /** The selection afterwards, in the new text. */
  selStart: number;
  selEnd: number;
};

// Ends a tag or a sentence: commas, line breaks, `|`, and sentence
// punctuation followed by a space (or the end), which stays outside the group.
function isEnd(text: string, i: number): boolean {
  const c = text[i];
  if (c === "," || c === "\n" || c === "|") return true;
  return (c === "." || c === "!" || c === "?") && (i + 1 >= text.length || /\s/.test(text[i + 1]));
}

/**
 * Raises (`delta` > 0) or lowers the weight of what's selected, or of the
 * tag or sentence at the cursor. Inside a group, its number changes (reaching
 * 1 removes the group); otherwise the text is wrapped as `1.1::text::`, with
 * a sentence's closing period left after the `::`. Null when there's nothing
 * to weight, or the selection takes in part of a group.
 */
export function adjustWeight(text: string, selStart: number, selEnd: number, delta: number): WeightEdit | null {
  const groups = weightGroups(text);
  const collapsed = selStart === selEnd;
  const inside = groups.find((g) => g.open <= selStart && selEnd <= g.close && (collapsed || selStart < g.close));
  if (inside) return reweigh(inside, text, selStart, selEnd, delta);
  if (groups.some((g) => g.open < selEnd && selStart < g.close)) return null;

  let a = selStart;
  let b = selEnd;
  if (collapsed) {
    while (a > 0 && !isEnd(text, a - 1)) a--;
    while (b < text.length && !isEnd(text, b)) b++;
  }
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  // A selected sentence keeps its period outside: "1.1::She smiles::."
  while (b > a && /[.!?]/.test(text[b - 1]) && !/\d/.test(text[b - 2] ?? "")) b--;
  while (b > a && /\s/.test(text[b - 1])) b--;
  if (a === b) return null;

  const prefix = `${fmt(1 + delta)}::`;
  const unit = text.slice(a, b);
  const shift = (p: number) => a + prefix.length + Math.min(Math.max(p - a, 0), unit.length);
  return {
    from: a,
    to: b,
    insert: `${prefix}${unit}::`,
    selStart: collapsed ? shift(selStart) : a + prefix.length,
    selEnd: collapsed ? shift(selStart) : a + prefix.length + unit.length,
  };
}

function reweigh(g: Group, text: string, selStart: number, selEnd: number, delta: number): WeightEdit {
  const content = text.slice(g.contentStart, g.contentEnd);
  const lo = Number((g.lo + delta).toFixed(2));
  const hi = g.hi === null ? null : Number((g.hi + delta).toFixed(2));
  const collapsed = selStart === selEnd;
  // Where a position in the content lands once the prefix is `prefixLen` long.
  const place = (p: number, prefixLen: number) =>
    g.open + prefixLen + Math.min(Math.max(p - g.contentStart, 0), content.length);

  if (hi === null && lo === 1) {
    // Back to normal strength: the group goes, its text stays.
    const s = collapsed ? place(selStart, 0) : g.open;
    return { from: g.open, to: g.close, insert: content, selStart: s, selEnd: collapsed ? s : g.open + content.length };
  }
  const prefix = hi === null ? `${fmt(lo)}::` : `${fmt(lo)}~${fmt(hi)}::`;
  const s = collapsed ? place(selStart, prefix.length) : g.open + prefix.length;
  return {
    from: g.open,
    to: g.contentStart,
    insert: prefix,
    selStart: s,
    selEnd: collapsed ? s : g.open + prefix.length + content.length,
  };
}

export type EmphasisRun = { text: string; weight: number };

/**
 * The text split into runs of equal strength: `N::…::` groups (a random
 * weight counts as its middle) times 1.05 per `{}` and ÷1.05 per `[]`. The
 * syntax characters belong to the run they mark.
 */
export function emphasisRuns(text: string): EmphasisRun[] {
  const w = new Array<number>(text.length).fill(1);
  for (const g of weightGroups(text)) {
    const v = g.hi === null ? g.lo : (g.lo + g.hi) / 2;
    for (let k = g.open; k < g.close; k++) w[k] = v;
  }
  let depth = 0;
  for (let k = 0; k < text.length; k++) {
    // A bracket is as strong as the text it encloses.
    const c = text[k];
    if (c === "{") depth++;
    else if (c === "[") depth--;
    w[k] *= 1.05 ** depth;
    if (c === "}") depth--;
    else if (c === "]") depth++;
  }
  const runs: EmphasisRun[] = [];
  for (let k = 0; k < text.length; k++) {
    const last = runs[runs.length - 1];
    if (last && Math.abs(last.weight - w[k]) < 1e-9) last.text += text[k];
    else runs.push({ text: text[k], weight: w[k] });
  }
  return runs;
}
