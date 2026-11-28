import { LazyStore } from "@tauri-apps/plugin-store";
import {
  MODELS,
  SIZES,
  SIZE_STEP,
  MAX_SIDE,
  MAX_CHARACTERS_ANY,
  maxCharactersFor,
  SAMPLERS,
  NOISE_SCHEDULES,
  DEFAULT_SAMPLER,
  DEFAULT_NOISE_SCHEDULE,
  MAX_STEPS,
  MAX_SCALE,
  MAX_BATCH,
  MAX_VIBES,
  DEFAULT_VIBE_STRENGTH,
  DEFAULT_STEPS,
  DEFAULT_SCALE,
  CENTER,
  DEFAULT_IMPORT_PARTS,
  parseImportParts,
  type ImportParts,
  type CharacterPosition,
  type PreciseReference,
} from "./novelai";
import type { PromptFileMode } from "./promptFile";
import { parseCardLink, type CardLink } from "./characterCards";
import { fileTokenName, isValidTokenName, tokenFor } from "./promptTokens";
import { parseAutomation, DEFAULT_AUTOMATION, type AutomationSettings } from "../components/AutomationCard";
import { parseAdvance, type SlotAdvance } from "./characterPool";
import { DEFAULT_CREEP, parseCreep, type CreepSettings } from "./creep";
import { DEFAULT_PLAN, parsePlan, type WorkflowPlan } from "../components/WorkflowCard";

// One store for everything the Generate tab saves, shared with the prompt
// file's sequential positions. The API token is never stored here — it
// lives only in Windows Credential Manager.
export const generateStore = new LazyStore("generate-settings.json");

/** A vibe as remembered between sessions; the file is read again on load. */
export type SavedVibe = {
  path: string;
  index: number;
  strength: number;
  informationExtracted: number | null;
  enabled: boolean;
};

/** A prompt file as remembered between sessions; it's read again on load. */
export type SavedPromptFile = {
  path: string;
  name: string;
  mode: PromptFileMode;
};

export type GenerateSettings = {
  model: string;
  /** One of SIZES, or SIZES.length (CUSTOM_SIZE) for the custom size. */
  sizeIndex: number;
  customWidth: number;
  customHeight: number;
  prompt: string;
  negativePrompt: string;
  characters: string[];
  /** Each character's undesired content, the same length as `characters`. */
  characterNegatives: string[];
  /** On: characters go where `characterPositions` says ("Custom"); off: "AI's choice". */
  useCoords: boolean;
  /** Each character's position, the same length as `characters`. */
  characterPositions: CharacterPosition[];
  /** The character card each character was loaded from (null if none), the same length as `characters`. */
  characterCardLinks: (CardLink | null)[];
  /** Image to image's starting picture, or null for text to image. */
  sourceImage: string | null;
  /** How much image to image may change the picture, 0–1. */
  img2imgStrength: number;
  steps: number;
  scale: number;
  /** The seed every image uses, or null for a random one each (parameter creep can still change it). */
  fixedSeed: number | null;
  /** What importing an image's settings brings in (the tickboxes in its dialog). */
  importParts: ImportParts;
  sampler: string;
  noiseSchedule: string;
  /** Variety+: skip guidance at high noise levels for more varied images. */
  varietyPlus: boolean;
  count: number;
  outputDir: string | null;
  promptFiles: SavedPromptFile[];
  vibes: SavedVibe[];
  automation: AutomationSettings;
  /** Each character's auto-advance (null: fixed), the same length as `characters`. */
  characterAdvance: (SlotAdvance | null)[];
  /** Characters switched off: kept in the form, left out of what's sent. */
  characterOff: boolean[];
  /** Use every .txt in a wildcards folder without adding them one by one. */
  wildcardFolder: { enabled: boolean; dir: string | null };
  /** Random or sequential, for files found in the wildcards folder (random when absent). */
  folderModes: Record<string, PromptFileMode>;
  /** A free-standing Precise Reference (a style, usually). */
  /** Precise References set in the form (character cards can bring their own). */
  references: PreciseReference[];
  /** Send the reference images that come with loaded character cards. */
  useCardReferences: boolean;
  /** Character cards (by file, or name) whose reference is switched off. */
  cardReferencesOff: string[];
  creep: CreepSettings;
  /** Fixed: every ticked vibe (up to 4). Random / next: K of the ticked ones per image. */
  vibeRotation: VibeRotation;
  /** Where encoded vibes are saved and the library is read from (null: the card folder's "vibes"). */
  vibeLibraryDir: string | null;
  workflow: WorkflowPlan;
};

export type VibeRotation = { mode: "fixed" | "random" | "next"; k: number; every: number };

export const DEFAULT_SETTINGS: GenerateSettings = {
  model: MODELS[0].id,
  sizeIndex: 0,
  customWidth: 1024,
  customHeight: 1024,
  prompt: "",
  negativePrompt: "",
  characters: [],
  characterNegatives: [],
  useCoords: false,
  characterPositions: [],
  characterCardLinks: [],
  sourceImage: null,
  img2imgStrength: 0.7,
  steps: DEFAULT_STEPS,
  scale: DEFAULT_SCALE,
  fixedSeed: null,
  importParts: DEFAULT_IMPORT_PARTS,
  sampler: DEFAULT_SAMPLER,
  noiseSchedule: DEFAULT_NOISE_SCHEDULE,
  varietyPlus: false,
  count: 1,
  outputDir: null,
  promptFiles: [],
  vibes: [],
  automation: DEFAULT_AUTOMATION,
  characterAdvance: [],
  characterOff: [],
  wildcardFolder: { enabled: false, dir: null },
  folderModes: {},
  references: [],
  useCardReferences: true,
  cardReferencesOff: [],
  creep: DEFAULT_CREEP,
  vibeRotation: { mode: "fixed", k: 2, every: 1 },
  vibeLibraryDir: null,
  workflow: DEFAULT_PLAN,
};

const SETTINGS_KEY = "form";

/** Saved Precise References, dropping any that aren't readable. */
export function parseReferences(raw: unknown): PreciseReference[] {
  if (!Array.isArray(raw)) return [];
  const kinds: PreciseReference["kind"][] = ["character", "style", "outfit", "character&style"];
  return raw.flatMap((x): PreciseReference[] => {
    const r = x as Record<string, unknown> | null;
    if (!r || typeof r !== "object" || typeof r.path !== "string" || !r.path) return [];
    return [
      {
        path: r.path,
        kind: kinds.includes(r.kind as PreciseReference["kind"]) ? (r.kind as PreciseReference["kind"]) : "style",
        strength: clamp(r.strength, 0, 5, 1),
        fidelity: clamp(r.fidelity, 0, 1, 1),
        preferSameOutfit: r.preferSameOutfit === true,
        enabled: r.enabled !== false,
      },
    ];
  });
}

const clamp = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
const side = (v: unknown, fallback: number) =>
  Math.round(clamp(v, SIZE_STEP, MAX_SIDE, fallback) / SIZE_STEP) * SIZE_STEP;
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);

// A list the user builds by hand stays small; this only guards against a
// corrupted file.
const MAX_SAVED_VIBES = 32;

function sanitizeVibes(raw: unknown, capEnabled = true): SavedVibe[] {
  if (!Array.isArray(raw)) return [];
  const vibes: SavedVibe[] = [];
  for (const v of raw.slice(0, MAX_SAVED_VIBES)) {
    if (typeof v !== "object" || v === null) continue;
    const r = v as Record<string, unknown>;
    if (typeof r.path !== "string" || typeof r.index !== "number" || !Number.isInteger(r.index) || r.index < 0) {
      continue;
    }
    const ie = r.informationExtracted;
    vibes.push({
      path: r.path,
      index: r.index,
      strength: clamp(r.strength, 0, 1, DEFAULT_VIBE_STRENGTH),
      informationExtracted: typeof ie === "number" && Number.isFinite(ie) ? ie : null,
      enabled: r.enabled === true,
    });
  }
  // Never come back with more switched on than can be sent for free (a
  // rotating pool sends at most four per image, so it may tick more).
  if (!capEnabled) return vibes;
  let on = 0;
  return vibes.map((v) => (v.enabled && ++on > MAX_VIBES ? { ...v, enabled: false } : v));
}

const MAX_PROMPT_FILES = 32;

function sanitizePromptFiles(raw: unknown): SavedPromptFile[] {
  if (!Array.isArray(raw)) return [];
  const files: SavedPromptFile[] = [];
  for (const f of raw.slice(0, MAX_PROMPT_FILES)) {
    if (typeof f !== "object" || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.path !== "string" || files.some((x) => x.path === r.path)) continue;
    const taken = files.map((x) => x.name);
    const name =
      typeof r.name === "string" && isValidTokenName(r.name) && !taken.includes(r.name)
        ? r.name
        : fileTokenName(r.path, taken);
    files.push({ path: r.path, name, mode: r.mode === "sequential" ? "sequential" : "random" });
  }
  return files;
}

// Before tokens, one file at a time replaced a whole field (the main prompt
// or one character), with optional text before and after its line. That
// becomes a file whose token stands in that field between the same text, so
// an existing setup keeps generating exactly what it did.
type Legacy = { promptFilePath?: unknown; fileTarget?: unknown; fileMode?: unknown; fileBefore?: unknown; fileAfter?: unknown; styleReference?: unknown };

function migrateLegacyFile(raw: Legacy, prompt: string, characters: string[]) {
  if (typeof raw.promptFilePath !== "string") return null;
  const file: SavedPromptFile = {
    path: raw.promptFilePath,
    name: fileTokenName(raw.promptFilePath, []),
    mode: raw.fileMode === "sequential" ? "sequential" : "random",
  };
  const field = str(raw.fileBefore, "") + tokenFor(file.name) + str(raw.fileAfter, "");
  const t = raw.fileTarget;
  if (typeof t === "number" && Number.isInteger(t) && t >= 0 && t < MAX_CHARACTERS_ANY) {
    const chars = [...characters, ...Array(Math.max(0, t + 1 - characters.length)).fill("")];
    chars[t] = field;
    return { file, prompt, characters: chars };
  }
  return { file, prompt: field, characters };
}

// Saved settings come from a file on disk that an older version of the app
// (or a hand edit) may have written, so each field is checked rather than
// trusted: anything unusable falls back to its default.
function sanitize(raw: Partial<Record<keyof GenerateSettings, unknown>> & Legacy): GenerateSettings {
  const d = DEFAULT_SETTINGS;
  const model = MODELS.some((m) => m.id === raw.model) ? (raw.model as string) : d.model;
  let characters = Array.isArray(raw.characters)
    ? raw.characters.filter((c): c is string => typeof c === "string").slice(0, maxCharactersFor(model))
    : d.characters;
  let prompt = str(raw.prompt, d.prompt);
  let promptFiles = sanitizePromptFiles(raw.promptFiles);
  const legacy = Array.isArray(raw.promptFiles) ? null : migrateLegacyFile(raw, prompt, characters);
  if (legacy) {
    ({ prompt, characters } = legacy);
    promptFiles = [legacy.file];
  }
  return {
    model,
    sizeIndex: Math.round(clamp(raw.sizeIndex, 0, SIZES.length, d.sizeIndex)),
    customWidth: side(raw.customWidth, d.customWidth),
    customHeight: side(raw.customHeight, d.customHeight),
    prompt,
    negativePrompt: str(raw.negativePrompt, d.negativePrompt),
    characters,
    // Older settings had none; keep one per character either way.
    characterNegatives: characters.map((_, i) =>
      Array.isArray(raw.characterNegatives) && typeof raw.characterNegatives[i] === "string"
        ? (raw.characterNegatives[i] as string)
        : "",
    ),
    useCoords: raw.useCoords === true,
    characterPositions: characters.map((_, i) => {
      const p = Array.isArray(raw.characterPositions) ? (raw.characterPositions[i] as Record<string, unknown> | null) : null;
      return p && typeof p === "object" ? { x: clamp(p.x, 0, 1, 0.5), y: clamp(p.y, 0, 1, 0.5) } : CENTER;
    }),
    characterCardLinks: characters.map((_, i) =>
      Array.isArray(raw.characterCardLinks) ? parseCardLink(raw.characterCardLinks[i]) : null,
    ),
    sourceImage: typeof raw.sourceImage === "string" ? raw.sourceImage : d.sourceImage,
    img2imgStrength: clamp(raw.img2imgStrength, 0, 1, d.img2imgStrength),
    steps: Math.round(clamp(raw.steps, 1, MAX_STEPS, d.steps)),
    scale: clamp(raw.scale, 0, MAX_SCALE, d.scale),
    fixedSeed:
      typeof raw.fixedSeed === "number" && Number.isInteger(raw.fixedSeed) && raw.fixedSeed >= 0 && raw.fixedSeed <= 0xffff_ffff
        ? raw.fixedSeed
        : null,
    importParts: parseImportParts(raw.importParts),
    sampler: SAMPLERS.some((x) => x.id === raw.sampler) ? (raw.sampler as string) : d.sampler,
    noiseSchedule: NOISE_SCHEDULES.some((x) => x.id === raw.noiseSchedule) ? (raw.noiseSchedule as string) : d.noiseSchedule,
    varietyPlus: raw.varietyPlus === true,
    count: Math.round(clamp(raw.count, 1, MAX_BATCH, d.count)),
    outputDir: typeof raw.outputDir === "string" ? raw.outputDir : d.outputDir,
    promptFiles,
    vibes: sanitizeVibes(raw.vibes, (raw.vibeRotation as { mode?: unknown } | undefined)?.mode !== "random" && (raw.vibeRotation as { mode?: unknown } | undefined)?.mode !== "next"),
    automation: parseAutomation(raw.automation),
    characterOff: characters.map((_, i) => Array.isArray(raw.characterOff) && raw.characterOff[i] === true),
    characterAdvance: characters.map((_, i) =>
      Array.isArray(raw.characterAdvance) ? parseAdvance(raw.characterAdvance[i]) : null,
    ),
    wildcardFolder: (() => {
      const w = (raw.wildcardFolder ?? {}) as Record<string, unknown>;
      return { enabled: w.enabled === true, dir: typeof w.dir === "string" ? w.dir : null };
    })(),
    // `styleReference` is the single reference saved before V5 allowed several.
    references: parseReferences(raw.references ?? (raw.styleReference ? [raw.styleReference] : [])),
    useCardReferences: raw.useCardReferences !== false,
    cardReferencesOff: Array.isArray(raw.cardReferencesOff)
      ? raw.cardReferencesOff.filter((k): k is string => typeof k === "string")
      : [],
    creep: parseCreep(raw.creep, SAMPLERS.map((x) => x.id), NOISE_SCHEDULES.map((x) => x.id)),
    vibeRotation: (() => {
      const v = (raw.vibeRotation ?? {}) as Record<string, unknown>;
      return {
        mode: v.mode === "random" || v.mode === "next" ? v.mode : "fixed",
        k: Math.round(clamp(v.k, 1, MAX_VIBES, 2)),
        every: Math.round(clamp(v.every, 1, 1000, 1)),
      } as VibeRotation;
    })(),
    vibeLibraryDir: typeof raw.vibeLibraryDir === "string" ? raw.vibeLibraryDir : null,
    workflow: parsePlan(raw.workflow),
    folderModes: (() => {
      const m = raw.folderModes;
      if (typeof m !== "object" || m === null) return {};
      return Object.fromEntries(
        Object.entries(m as Record<string, unknown>)
          .filter(([, v]) => v === "sequential")
          .slice(0, 5000)
          .map(([k]) => [k, "sequential" as PromptFileMode]),
      );
    })(),
  };
}

export async function loadGenerateSettings(): Promise<GenerateSettings> {
  const raw = await generateStore.get<Partial<Record<keyof GenerateSettings, unknown>> & Legacy>(SETTINGS_KEY);
  return raw ? sanitize(raw) : DEFAULT_SETTINGS;
}

export async function saveGenerateSettings(settings: GenerateSettings): Promise<void> {
  await generateStore.set(SETTINGS_KEY, settings);
}
