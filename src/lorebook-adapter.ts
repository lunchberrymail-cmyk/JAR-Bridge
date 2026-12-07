import { cardMetadata, isRecordId, object } from './jar-adapter';
import { scriptTitles } from './script-source';

/** One importable book. Entries keep JAR's SillyTavern World Info fields. */
export interface JarLorebook {
  key: string;
  kind: 'public' | 'rebuilt';
  title: string;
  description: string;
  entries: Record<string, unknown>[];
  model?: string;
  rebuiltAt?: number;
  /** Set when the entries came from the rumotouchy extractor rather than JanitorAI's own book. */
  source?: 'rumotouchy';
}
/** A book or script the character has that brought nothing to import, and why. */
export interface JarUnavailable { title: string; note: string }
export interface JarLorebooksResult {
  recordId: string;
  characterName: string;
  /** JanitorAI's per-character proxy setting. JAR refuses capture when false. */
  allowProxy: boolean;
  captured: boolean;
  capturedAt: number;
  rebuiltAt: number;
  /** Titles of linked books JAR could not download (closed or removed). */
  closedTitles: string[];
  books: JarLorebook[];
  /** Linked books and scripts with nothing to import, listed so none seems missing. */
  unavailable?: JarUnavailable[];
  /**
   * False when the trigger message changed nothing in the captured prompt, so no
   * keyword-triggered closed entry fired. Unknown (absent) without JAR's probe.
   */
  loreFired?: boolean;
  /** Asked for while waiting on a capture: JAR's browser is free again. */
  jarIdle?: boolean;
  /** Set when capture data comes from an earlier JAR record of the same character. */
  earlierRecordAt?: number;
  /** The earlier JAR record holding that capture (and any definition it recovered). */
  earlierRecordId?: string;
  /** JanitorAI scripts with public code, which the bridge can run each reply. */
  scripts?: { id: string; title: string }[];
}
export type JarLorebookAction = { state: 'done' | 'running'; lorebooks: JarLorebooksResult };

export const MAX_LOREBOOK_ENTRIES = 5000;
export const MAX_TRIGGER_TEXT = 20_000;

/** Text JAR's capture puts in its lorebook-trigger message. Defaults match JAR's own capture panel. */
export interface JarLoreTrigger {
  card: boolean; siteDescription: boolean; scenario: boolean; greetings: boolean; lorebookNames: boolean; savedDefault: boolean;
  /** The user's own words, sent as extra trigger keywords. */
  customText: string;
}
export const loreTriggerSources = ['card', 'siteDescription', 'scenario', 'greetings', 'lorebookNames', 'savedDefault'] as const;
export const defaultLoreTrigger: JarLoreTrigger = { card: true, siteDescription: true, scenario: true, greetings: true, lorebookNames: true, savedDefault: true, customText: '' };

/** Keep only known sources; JAR needs at least one source or some words. */
export function loreTrigger(value: unknown): JarLoreTrigger {
  const input = object(value);
  const result = { ...defaultLoreTrigger, customText: typeof input.customText === 'string' ? input.customText.trim().slice(0, MAX_TRIGGER_TEXT) : '' };
  for (const source of loreTriggerSources) if (typeof input[source] === 'boolean') result[source] = input[source] as boolean;
  if (!result.customText && !loreTriggerSources.some(source => result[source])) throw new Error('Choose at least one trigger source or add your own words.');
  return result;
}
const MAX_TITLE = 200;

function text(value: unknown, limit = 20_000): string { return typeof value === 'string' ? value.slice(0, limit) : ''; }
function stamp(value: unknown): number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0; }

/** JAR keeps JanitorAI's HTML description; native books expect plain text. */
function plain(value: unknown): string {
  return text(value, 4000).replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** Accept SillyTavern's keyed object or an array; reject entries without text. */
export function worldInfoEntries(value: unknown): Record<string, unknown>[] {
  const source = object(value).entries;
  const rows = Array.isArray(source) ? source : source && typeof source === 'object' ? Object.values(source) : [];
  if (rows.length > MAX_LOREBOOK_ENTRIES) throw new Error('This lorebook has too many entries to import.');
  return rows.flatMap(item => {
    const entry = cardMetadata(item) as Record<string, unknown>;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.content !== 'string' || !entry.content.trim()) return [];
    for (const name of ['key', 'keysecondary']) {
      const keys = entry[name];
      entry[name] = Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && !!key.trim()) : [];
    }
    return [entry];
  });
}

/** The system prompt of a captured JanitorAI request, read as JAR reads it. */
function systemPrompt(payload: unknown): string | undefined {
  const messages = object(payload).messages;
  if (!Array.isArray(messages)) return undefined;
  const system = messages.map(object).find(message => message.role === 'system');
  return typeof system?.content === 'string' ? system.content : undefined;
}

/** Read only lorebook state from a JAR record; captured prompts never leave the backend. */
export function toLorebooks(recordValue: unknown): JarLorebooksResult {
  const record = object(recordValue);
  if (!isRecordId(record.id)) throw new Error('JAR returned an invalid character ID.');
  const meta = object(record.meta);
  const books: JarLorebook[] = [];
  const closedTitles: string[] = [];
  const linked = Array.isArray(record.publicLorebooks) ? record.publicLorebooks : [];
  const scripts = scriptTitles(record);
  const runnable = new Set(scripts.map(script => script.id));
  for (const item of linked) {
    const book = object(item);
    // A script with public code runs as it is; it is not a closed lorebook.
    if (book.isJs === true && runnable.has(String(book.id ?? '').slice(0, 120))) continue;
    const title = text(book.title, MAX_TITLE).trim() || 'Untitled lorebook';
    const entries = book.accessible === false ? [] : worldInfoEntries(book.worldInfo);
    if (!entries.length) { closedTitles.push(title); continue; }
    const id = text(book.id, 120);
    books.push({ key: `public:${id || books.length}`, kind: 'public', title, description: plain(book.description), entries });
  }
  const rebuilt = object(record.privateLorebookReconstruction);
  const rebuiltAt = stamp(rebuilt.reconstructedAt);
  const rebuiltEntries = worldInfoEntries(rebuilt.worldInfo);
  if (rebuiltEntries.length) {
    const name = closedTitles.length === 1 ? closedTitles[0] : `${text(record.characterName, MAX_TITLE).trim() || 'Character'} closed lorebook`;
    books.push({ key: `rebuilt:${rebuiltAt}`, kind: 'rebuilt', title: `${name} (rebuilt)`, description: 'Rebuilt by JAR from a captured JanitorAI prompt. Trigger keywords were inferred by an LLM.',
      entries: rebuiltEntries, model: text(rebuilt.reconstructedModel, 120), rebuiltAt });
  }
  const payload = record.payload;
  const captured = !!payload && typeof payload === 'object' && Object.keys(payload).length > 0;
  // JAR sends "." first, then the trigger message. Triggered entries only show up
  // in the second prompt; if both prompts match, the trigger unlocked nothing.
  const triggered = captured ? systemPrompt(payload) : undefined, probe = captured ? systemPrompt(record.probePayload) : undefined;
  return {
    recordId: record.id, characterName: text(record.characterName, MAX_TITLE),
    allowProxy: meta.allow_proxy !== false,
    captured, ...(triggered !== undefined && probe !== undefined ? { loreFired: triggered.trim() !== probe.trim() } : {}),
    capturedAt: stamp(record.capturedAt), rebuiltAt, closedTitles, books, ...(scripts.length ? { scripts } : {}),
  };
}

/** JanitorAI character UUID of a record, used to match JAR records of one character. */
export function characterIdOf(recordValue: unknown): string {
  const id = object(recordValue).characterId;
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : '';
}

/**
 * Each JAR link preview creates a fresh record, so a closed lorebook captured
 * earlier lives on an older record. Keep the fresh public books and take the
 * capture state and rebuilt book from the earlier record.
 */
export function mergeEarlierCapture(fresh: JarLorebooksResult, earlier: JarLorebooksResult, earlierAt: number): JarLorebooksResult {
  const { loreFired: _fresh, ...rest } = fresh;
  return { ...rest, captured: earlier.captured, ...(earlier.loreFired !== undefined ? { loreFired: earlier.loreFired } : {}), capturedAt: earlier.capturedAt, rebuiltAt: earlier.rebuiltAt,
    books: [...fresh.books.filter(book => book.kind === 'public'), ...earlier.books.filter(book => book.kind === 'rebuilt')], earlierRecordAt: earlierAt, earlierRecordId: earlier.recordId };
}

/** The exact body sent to Lumiverse's native world book importer. */
export function nativeLorebook(book: JarLorebook): { name: string; description: string; entries: Record<string, unknown>[] } {
  return { name: book.title, description: book.description, entries: book.entries };
}
