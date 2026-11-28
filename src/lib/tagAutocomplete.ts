// Danbooru tag suggestions for prompt boxes: the tag index, search, and
// editing the prompt text. Ported from the NovelAI Krita plugin (nai_krita
// tags.py), which built the tag list.
//
// The list (src/data/tags.tsv.gz, bundled with the app, so no network) has
// one line per tag: name, category, post count, aliases ("|"-separated),
// already in NovelAI form (spaces, not underscores), most used first.
//
// Search matches the start of a tag ("long h" → long hair), the start of an
// alias ("twin tails" → twintails), and the start of any later word in a tag
// ("hair" → long hair, after the direct matches). Results are ranked exact
// match first, then by post count, a later-word match counting a tenth.

import tagsUrl from "../data/tags.tsv.gz?url";

export const MIN_QUERY = 2;
export const MAX_RESULTS = 12;
const WORD_WEIGHT = 0.1;

// match kinds, best first
const EXACT = 0;
const PREFIX = 1;
const ALIAS = 2;
const WORD = 3;

const SEPARATORS = [",", "\n", "|"];
const OPENERS = "{[(";
const CLOSERS = "}])";
const WEIGHT_PREFIX = /^-?\d*\.?\d+::/;

export type TagMatch = {
  name: string;
  category: string;
  count: number;
  /** The alias that matched, if any. */
  alias: string;
  /**
   * "prefix": an action prefix (source#, target#, mutual#), inserted with no
   * comma so a tag can follow; "partner": completes another character's
   * action tag (source#hug there → target#hug here).
   */
  kind?: "prefix" | "partner";
};

/**
 * NovelAI's action tags for interactions between characters: the character
 * doing it gets `source#hug`, the one it's done to `target#hug`, and both get
 * `mutual#holding hands` when they do it together.
 */
export const ACTION_PREFIXES = ["source#", "target#", "mutual#"] as const;
const ACTION = /^(source|target|mutual)#/;
/** Typed letters before an action prefix is offered ("tar" → target#), so "so" still means solo. */
const PREFIX_MIN = 3;

export const normalize = (text: string) => text.replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return n ? String(n) : "";
}

export class TagIndex {
  private names: string[] = [];
  private categories: string[] = [];
  private counts: number[] = [];
  private keys: string[] = [];
  /** Lined up with `keys`: [tag index, kind, alias]. */
  private entries: [number, number, string][] = [];

  /** rows: [name, category, count, aliases], most used first. */
  constructor(rows: [string, string, number, string[]][]) {
    const keyed: [string, number, number, string][] = [];
    rows.forEach(([name, category, count, aliases], i) => {
      this.names.push(name);
      this.categories.push(category);
      this.counts.push(count);
      const low = name.toLowerCase();
      keyed.push([low, i, PREFIX, ""]);
      for (const a of aliases) keyed.push([a.toLowerCase(), i, ALIAS, a]);
      for (const m of low.matchAll(/[ (]+/g)) {
        const rest = low.slice(m.index! + m[0].length);
        if (rest.length >= MIN_QUERY) keyed.push([rest, i, WORD, ""]);
      }
    });
    keyed.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
    this.keys = keyed.map((k) => k[0]);
    this.entries = keyed.map((k) => [k[1], k[2], k[3]]);
  }

  get size() {
    return this.names.length;
  }

  static parse(text: string): TagIndex {
    const rows: [string, string, number, string[]][] = [];
    for (const line of text.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const parts = line.replace(/\r$/, "").split("\t");
      if (parts.length < 3) continue;
      rows.push([parts[0], parts[1], Number(parts[2]) || 0, parts[3] ? parts[3].split("|") : []]);
    }
    return new TagIndex(rows);
  }

  private lowerBound(q: string): number {
    let lo = 0;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.keys[mid] < q) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  search(query: string, exclude: Set<string> = new Set(), minimum = MIN_QUERY, limit = MAX_RESULTS): TagMatch[] {
    const q = normalize(query);
    if (q.length < Math.max(1, minimum)) return [];
    const best = new Map<number, [number, string]>();
    for (let k = this.lowerBound(q); k < this.keys.length && this.keys[k].startsWith(q); k++) {
      const [i, kind0, alias] = this.entries[k];
      const kind = kind0 === PREFIX && this.keys[k] === q ? EXACT : kind0;
      const prev = best.get(i);
      if (!prev || kind < prev[0]) best.set(i, [kind, alias]);
    }
    const score = (i: number, kind: number) => this.counts[i] * (kind === WORD ? WORD_WEIGHT : 1);
    const ranked = [...best.entries()].sort(([i, [ka]], [j, [kb]]) => {
      if ((ka === EXACT) !== (kb === EXACT)) return ka === EXACT ? -1 : 1;
      return score(j, kb) - score(i, ka) || i - j;
    });
    const out: TagMatch[] = [];
    for (const [i, [, alias]] of ranked) {
      if (exclude.has(this.names[i].toLowerCase())) continue;
      out.push({ name: this.names[i], category: this.categories[i], count: this.counts[i], alias });
      if (out.length >= limit) break;
    }
    return out;
  }
}

// --- shared, loaded the first time a prompt box needs it

let loading: Promise<TagIndex> | null = null;

export function loadTagIndex(): Promise<TagIndex> {
  loading ??= (async () => {
    const bytes = new Uint8Array(await (await fetch(tagsUrl)).arrayBuffer());
    // gzip, unless something on the way already unpacked it
    const text =
      bytes[0] === 0x1f && bytes[1] === 0x8b
        ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
        : new TextDecoder().decode(bytes);
    return TagIndex.parse(text);
  })();
  loading.catch(() => (loading = null));
  return loading;
}

// --- text editing

/**
 * [start, end] of the tag being typed at `cursor`. It starts after the last
 * separator (comma, newline, |), skipping spaces, emphasis brackets and a
 * weight like "1.3::", and ends at the cursor: text after the cursor is never
 * replaced.
 */
export function currentToken(text: string, cursor: number): [number, number] {
  if (cursor <= 0) return [0, 0];
  let start = Math.max(...SEPARATORS.map((s) => text.lastIndexOf(s, cursor - 1))) + 1;
  const k = cursor >= 2 ? text.lastIndexOf("::", cursor - 2) : -1;
  if (k >= start) start = k + 2; // "1.3::tag" or "tag::" closing a weight
  while (start < cursor && (" \t" + OPENERS).includes(text[start])) start++;
  const m = WEIGHT_PREFIX.exec(text.slice(start, cursor));
  if (m) start += m[0].length;
  return [start, cursor];
}

const SENTENCE_END = ".!?";

/**
 * `start`, then the start of each later word that follows the end of a
 * sentence ("A girl in the rain. lo" → "lo"): where a tag could begin when the
 * text before it has no comma. Not every word, or a phrase that isn't a tag
 * would restart suggestions at each word.
 */
function wordStarts(text: string, start: number, cursor: number): number[] {
  const out = [start];
  for (let i = start + 1; i < cursor; i++) {
    if (" \t".includes(text[i - 1]) && !" \t".includes(text[i])) {
      const before = text.slice(start, i).trimEnd();
      if (before && SENTENCE_END.includes(before[before.length - 1])) out.push(i);
    }
  }
  return out;
}

/** Lower-case tags already in a prompt, to leave out of suggestions. */
export function tagsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (let part of text.split(/[,\n|]/)) {
    part = part.replace(/^[\s{}[\]()]+|[\s{}[\]()]+$/g, "").replace(WEIGHT_PREFIX, "");
    part = part.replace(/::/g, "").replace(/^[\s{}[\]()]+|[\s{}[\]()]+$/g, "");
    if (part) out.add(normalize(part));
  }
  return out;
}

/** The action tags (source#…, target#…, mutual#…) in a prompt, lower case, in order. */
export function actionTagsIn(text: string): string[] {
  return [...tagsIn(text)].filter((t) => ACTION.test(t) && t.length > t.indexOf("#") + 1);
}

/**
 * The action tags that would complete other characters' ones in a character
 * whose prompt is `own`: target#x for their source#x, source#x for their
 * target#x, mutual#x for their mutual#x. Ones `own` already has are left out.
 */
export function partnerTags(others: string[], own: string): string[] {
  const have = tagsIn(own);
  const out: string[] = [];
  for (const other of others) {
    for (const t of actionTagsIn(other)) {
      const hash = t.indexOf("#");
      const kind = t.slice(0, hash);
      const partner = kind === "source" ? "target" : kind === "target" ? "source" : "mutual";
      const tag = `${partner}#${t.slice(hash + 1)}`;
      if (!have.has(tag) && !out.includes(tag)) out.push(tag);
    }
  }
  return out;
}

/**
 * Suggestions for the tag being typed: the stretch since the last comma first
 * ("school un" → school uniform), then what follows a sentence end. Null when
 * nothing matches.
 *
 * `others` are the other prompt boxes' texts (the other characters): their
 * action tags are offered first, completed for this one. After an action
 * prefix ("source#hu") the tag after it is completed and the prefix kept;
 * typing the start of a prefix ("tar") offers the prefix.
 */
export function findSuggestions(
  index: TagIndex,
  text: string,
  cursor: number,
  force = false,
  others: string[] = [],
  /** Offer the action prefixes themselves (character prompts). */
  offerPrefixes = others.length > 0,
): { start: number; end: number; matches: TagMatch[] } | null {
  const [segStart, end] = currentToken(text, cursor);
  const minimum = force ? 1 : MIN_QUERY;
  const partners = partnerTags(others, text.slice(0, segStart) + text.slice(end));
  for (const start of wordStarts(text, segStart, cursor)) {
    const query = normalize(text.slice(start, cursor));
    const first = start === segStart;
    // Ctrl+Space on an empty tag still offers the other characters' action tags.
    if (query.length < minimum && !(force && first && partners.length > 0)) break;
    const exclude = tagsIn(text.slice(0, start) + text.slice(end));
    const out: TagMatch[] = [];
    if (first) {
      for (const p of partners) {
        const tag = p.slice(p.indexOf("#") + 1);
        if (!query || p.startsWith(query) || (query.length >= MIN_QUERY && tag.startsWith(query)))
          out.push({ name: p, category: "action", count: 0, alias: "", kind: "partner" });
      }
    }
    const action = ACTION.exec(query);
    if (action) {
      // "source#hu": complete the tag after the prefix, keeping the prefix.
      const prefix = action[0];
      const rest = query.slice(prefix.length);
      if (rest.length >= 1) {
        const taken = new Set([...exclude].filter((t) => t.startsWith(prefix)).map((t) => t.slice(prefix.length)));
        for (const m of index.search(rest, taken, 1)) out.push({ ...m, name: prefix + m.name });
      }
    } else {
      if (offerPrefixes && query.length >= PREFIX_MIN) {
        for (const p of ACTION_PREFIXES) {
          if (p.startsWith(query)) out.push({ name: p, category: "action", count: 0, alias: "", kind: "prefix" });
        }
      }
      if (query.length >= minimum) out.push(...index.search(query, exclude, minimum));
    }
    const seen = new Set<string>();
    const matches = out.filter((m) => !seen.has(m.name) && seen.add(m.name)).slice(0, MAX_RESULTS);
    if (matches.length > 0) return { start, end, matches };
  }
  return null;
}

/**
 * Replaces text[start, end) (the tag being typed) with `tag` and a comma that
 * fits what follows; everything after it stays. Returns the new text and cursor.
 */
export function applyCompletion(text: string, start: number, end: number, tag: string): [string, number] {
  const before = text.slice(0, start);
  let after = text.slice(end);
  // An action prefix waits for its tag: no comma.
  if ((ACTION_PREFIXES as readonly string[]).includes(tag)) return [before + tag + after, before.length + tag.length];
  let insert: string;
  if (after.replace(/[ \t]/g, "") === "") {
    insert = `${tag}, `;
    after = "";
  } else if (("," + CLOSERS).includes(after[0]) || after.startsWith("::")) insert = tag;
  else if (" \t\n".includes(after[0])) insert = `${tag},`;
  else insert = `${tag}, `;
  return [before + insert + after, before.length + insert.length];
}
