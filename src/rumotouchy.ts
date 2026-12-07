import type { SpindleAPI } from 'lumiverse-spindle-types';
import { MAX_LOREBOOK_ENTRIES, worldInfoEntries, type JarLorebook, type JarLorebooksResult, type JarUnavailable } from './lorebook-adapter';
import { worldInfoEntry } from './lumiverse-rebuild';
import { toDirectCard } from './janitor-direct';
import { cardMetadata, object, type JarCardResult } from './jar-adapter';
import { MAX_SCRIPTS, MAX_SCRIPT_SOURCE, type JanitorScript } from './script-source';

/**
 * rumotouchy's extractor (a third-party site) probes a JanitorAI character with its
 * own accounts and returns its lorebook entries, closed books included, and its
 * scripts. Only the character's public link is sent; no login of the user's.
 */
export const EXTRACTOR_ORIGIN = 'https://extractor.rumotouchy.top';
export const EXTRACTOR_NAME = 'rumotouchy extractor';
const FILE_PREFIX = 'extracted-';
/** The site's own page gives up after 540 s. */
const WAIT_LIMIT_MS = 9 * 60_000;
const MAX_KEYWORDS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ExtractedBook { id: string; title: string; entries: Record<string, unknown>[] }
/** A book or script the character links, as the site listed it. */
export interface LinkedItem { id: string; title: string; kind: 'lorebook' | 'script'; hidden: boolean; found: boolean }
export interface SavedExtraction { schemaVersion: 1; characterId: string; extractedAt: number; name?: string; books: ExtractedBook[]; scripts: JanitorScript[]; linked?: LinkedItem[] }
const MAX_LINKED = 100;

const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

/*
 * The site mixes script text into lore entries: a running script's behaviour lines
 * show up as entries or padded onto real ones, a script's personality append comes
 * back as a keyword-less entry, and one entry repeats with different padding. Those
 * are dropped or trimmed, and repeated sentences are kept once.
 */
const MIN_SENTENCE = 20;
const SCRIPT_SHARE = 0.7;
/** A camelCase code name used as a label, like "keywordsRaw:"; lore labels are words. */
const FIELD_LINE = /^\s*[a-z]+(?:[A-Z][a-z0-9]*)+\s*:/;
const flat = (value: string) => value.replace(/\\[nrt]/g, ' ').replace(/\\(['"`])/g, '$1').replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const bare = (value: string) => flat(value).replace(/[.,;!?…]+$/, '');
/** Sentences and lines (a script writes one string per line), each with the break after it. */
const sentences = (value: string) => {
  const raw = value.split(/(\s*\n\s*|(?<=[.!?…]["'”’)\]]*)[ \t]+(?=\S))/);
  const parts: { text: string; gap: string }[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const text = raw[i].trim();
    const gap = (raw[i + 1] || '').includes('\n') ? (raw[i + 1].match(/\n/g) || []).join('') : ' ';
    if (text) parts.push({ text, gap });
    else if (parts.length && gap !== ' ') parts[parts.length - 1].gap = gap;
  }
  return parts;
};
const clauses = (value: string) => value.split(/\s*\n\s*|(?<=[.!?…;,])\s+/).map(part => part.trim()).filter(Boolean);
/** A line that is a script's saved state, like {"version":"1.0",…}. */
const stateLine = (line: string) => {
  const value = line.trim();
  if (!/^[[{]/.test(value)) return false;
  try { return typeof JSON.parse(value) === 'object'; } catch { return false; }
};

/** Entries without text already in the card or in a script the bridge runs, nor repeats. */
export function cleanEntries<T extends Record<string, unknown>>(entries: T[], knownTexts: unknown[]): T[] {
  // Scripts often build one sentence from pieces: "…infestation " + "of grotesque…".
  const known = flat(knownTexts.filter(value => typeof value === 'string').join('\n').replace(/(["'`])\s*\+\s*\1/g, ''));
  const isKnown = (part: string, min: number) => { const value = bare(part); return value.length >= min && !!known && known.includes(value); };
  const trimmed = entries.map((entry, index) => {
    // A script's own fields ("keywordsRaw: …") come back as lines of lore.
    const content = String(entry.content || '').split('\n').filter(line => !FIELD_LINE.test(line) && !stateLine(line)).join('\n').trim();
    // Without keywords an entry never fires; the ones the site returns are script appends.
    if (!entry.constant && !(Array.isArray(entry.key) && entry.key.length)) return undefined;
    if (/^<\/[^>]{1,80}>/.test(content)) return undefined;
    const parts = clauses(content);
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const fromScripts = parts.filter(part => isKnown(part, 12)).reduce((sum, part) => sum + part.length, 0);
    if (total && fromScripts / total >= SCRIPT_SHARE) return undefined;
    const all = sentences(content);
    return { index, content, total: all.length, parts: all.filter(part => !isKnown(part.text, MIN_SENTENCE)) };
  }).filter(item => !!item);
  const size = (parts: { text: string }[]) => parts.reduce((sum, part) => sum + part.text.length + 1, 0);
  // The shortest copy of a padded entry is its plain text, so it claims its sentences first.
  const seen = new Set<string>();
  const kept = new Map<number, string>();
  for (const item of [...trimmed].sort((a, b) => size(a.parts) - size(b.parts) || a.index - b.index)) {
    const fresh = item.parts.filter(part => { const value = bare(part.text); return value.length < MIN_SENTENCE || !seen.has(value); });
    for (const part of fresh) seen.add(bare(part.text));
    // An untouched entry keeps its own layout; a trimmed one keeps its line breaks.
    const content = fresh.length === item.total ? item.content : fresh.map((part, i) => part.text + (i < fresh.length - 1 ? part.gap : '')).join('').trim();
    // What is left of a trimmed entry is kept only if it still says something.
    if (content && (fresh.length === item.total || content.length >= 15)) kept.set(item.index, content);
  }
  return entries.flatMap((entry, index) => kept.has(index) ? [{ ...entry, content: kept.get(index) as string }] : []);
}

/** Books with only the entries {@link cleanEntries} keeps, renumbered. */
function cleanBooks(books: ExtractedBook[], knownTexts: unknown[]): ExtractedBook[] {
  const tagged = books.flatMap((book, bookIndex) => book.entries.map(entry => ({ ...entry, __book: bookIndex })));
  const clean = cleanEntries(tagged, knownTexts);
  return books.flatMap((book, bookIndex) => {
    const entries = clean.filter(entry => entry.__book === bookIndex)
      .map(({ __book: _book, ...entry }, uid) => ({ ...entry, uid, displayIndex: uid }));
    return entries.length ? [{ ...book, entries }] : [];
  });
}

async function call(api: Pick<SpindleAPI, 'cors'>, path: string, body?: unknown): Promise<Record<string, unknown>> {
  let response: Record<string, unknown>;
  try {
    response = object(await api.cors(`${EXTRACTOR_ORIGIN}${path}`, { method: body ? 'POST' : 'GET', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), responseType: 'text' }));
  } catch { throw new Error('The rumotouchy extractor could not be reached from the Lumiverse server. Try again later.'); }
  const status = typeof response.status === 'number' ? response.status : 0;
  let data: Record<string, unknown> = {};
  try { data = object(JSON.parse(typeof response.body === 'string' ? response.body : '')); } catch { /* reported below */ }
  if (status < 200 || status >= 300 || !Object.keys(data).length) {
    const reason = text(data.error, 300);
    throw new Error(reason ? `The rumotouchy extractor said: ${reason}` : `The rumotouchy extractor did not answer properly (HTTP ${status || 'error'}). Try again later.`);
  }
  return data;
}

/** Runs one extraction job on the site and returns the result for this character. */
export async function extractCharacter(api: Pick<SpindleAPI, 'cors'>, characterId: string, options: { force?: boolean; keywords?: string; current: () => boolean; pollMs?: number; now?: () => number }): Promise<Record<string, unknown> | undefined> {
  if (!UUID.test(characterId)) throw new Error('JAR has no JanitorAI character ID for this character. Preview its link again.');
  const now = options.now ?? Date.now;
  const started = await call(api, '/api/jai/extract/start', {
    input: `https://janitorai.com/characters/${characterId.toLowerCase()}`, probe_hidden: true, deep_lore_scan: true,
    force_refresh: options.force === true, custom_keywords: text(options.keywords, MAX_KEYWORDS),
  });
  const jobId = text(started.job_id, 120);
  if (started.ok === false || !/^[A-Za-z0-9_-]+$/.test(jobId)) throw new Error(text(started.error, 300) || 'The rumotouchy extractor did not start. Try again later.');
  const since = now();
  for (;;) {
    if (!options.current()) return undefined;
    if (now() - since > WAIT_LIMIT_MS) throw new Error('The rumotouchy extractor took longer than 9 minutes. Try again later.');
    await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 2000));
    if (!options.current()) return undefined;
    const state = await call(api, `/api/jai/extract/status/${encodeURIComponent(jobId)}`);
    if (state.status === 'running') continue;
    const results = Array.isArray(state.results) ? state.results.map(object) : [];
    const result = results.find(item => String(item.character_id).toLowerCase() === characterId.toLowerCase());
    if (result) return result;
    const failed = Array.isArray(state.errors) ? object(state.errors[0]).error : undefined;
    throw new Error(text(state.error, 300) || text(failed, 300) || 'The rumotouchy extractor found nothing for this character.');
  }
}

/** Books by their source lorebook, and scripts whose real code the site returned. */
export function toExtraction(result: Record<string, unknown>, characterId: string, extractedAt: number): SavedExtraction {
  const books = new Map<string, ExtractedBook>();
  let count = 0;
  for (const item of Array.isArray(result.lore_entries) ? result.lore_entries : []) {
    if (count >= MAX_LOREBOOK_ENTRIES) break;
    const raw = object(item);
    const id = text(raw._lorebook_id, 120) || 'unknown';
    const book = books.get(id) ?? { id, title: text(raw._lorebook_title, 200) || 'Lorebook', entries: [] };
    const entry = worldInfoEntry(raw, book.entries.length);
    if (!entry.content) continue;
    book.entries.push(entry); books.set(id, book); count++;
  }
  // A script the site "decompiled" from replies repeats its lore entries as code;
  // the entries are kept instead, so only original code is offered to run.
  const scripts: JanitorScript[] = [];
  for (const item of Array.isArray(result.scripts) ? result.scripts : []) {
    const script = object(item);
    const source = typeof script.js_source === 'string' ? script.js_source.trim() : '';
    if (script.type !== 'advanced' || script.status !== 'direct_code' || !source || source.length > MAX_SCRIPT_SOURCE) continue;
    scripts.push({ id: text(script.id, 120) || String(scripts.length), title: text(script.title, 200) || 'Untitled script', source });
    if (scripts.length >= MAX_SCRIPTS) break;
  }
  // Everything the character links, so a book or script with nothing to import still shows.
  const linked = new Map<string, LinkedItem>();
  for (const item of Array.isArray(result.scripts) ? result.scripts : []) {
    const script = object(item);
    const id = text(script.id, 120);
    if (!id || linked.size >= MAX_LINKED) continue;
    linked.set(id, { id, title: text(script.title, 200) || 'Untitled', kind: script.type === 'lorebook' ? 'lorebook' : 'script',
      hidden: script.status === 'public_metadata_only', found: books.has(id) });
  }
  for (const book of books.values()) if (!linked.has(book.id) && linked.size < MAX_LINKED) linked.set(book.id, { id: book.id, title: book.title, kind: 'lorebook', hidden: false, found: true });
  const name = text(result.display_title, 500) || text(result.name, 500);
  const greetings = Array.isArray(result.alternate_greetings) ? result.alternate_greetings : [];
  const card = [result.personality, result.scenario, result.first_message, ...greetings, result.example_dialogs, result.system_prompt, result.post_history_instructions];
  return { schemaVersion: 1, characterId: characterId.toLowerCase(), extractedAt, ...(name ? { name } : {}),
    books: cleanBooks([...books.values()], [...card, ...scripts.map(script => script.source)]), scripts, linked: [...linked.values()] };
}

/** Linked books and scripts that brought nothing to import, with the reason. */
export function unavailableItems(saved: SavedExtraction): JarUnavailable[] {
  const have = new Set([...saved.books.map(book => book.id), ...saved.scripts.map(script => script.id)]);
  return (saved.linked || []).filter(item => !have.has(item.id)).map(item => ({
    title: item.title,
    note: item.found ? 'Only script text found · nothing to import'
      : item.hidden ? 'Script · code hidden, nothing found'
        : item.kind === 'lorebook' ? 'Lorebook · nothing found' : 'Script · nothing found',
  }));
}

/** Kept per JanitorAI character, so every JAR record of it shows the result. */
export function createExtractionStore(api: Pick<SpindleAPI, 'storage'>) {
  const file = (characterId: string) => `${FILE_PREFIX}${characterId.toLowerCase()}.json`;
  return {
    async load(characterId: string): Promise<SavedExtraction | undefined> {
      if (!UUID.test(characterId)) return undefined;
      try {
        const stored = object(JSON.parse(await api.storage.read(file(characterId))));
        if (stored.schemaVersion !== 1 || stored.characterId !== characterId.toLowerCase() || typeof stored.extractedAt !== 'number') return undefined;
        const books = (Array.isArray(stored.books) ? stored.books : []).map(object).flatMap(book => {
          const entries = worldInfoEntries({ entries: book.entries });
          return entries.length ? [{ id: text(book.id, 120), title: text(book.title, 200) || 'Lorebook', entries }] : [];
        });
        const scripts = (Array.isArray(stored.scripts) ? stored.scripts : []).map(object).flatMap(script => typeof script.source === 'string' && script.source.length <= MAX_SCRIPT_SOURCE
          ? [{ id: text(script.id, 120), title: text(script.title, 200) || 'Untitled script', source: script.source }] : []).slice(0, MAX_SCRIPTS);
        const name = text(stored.name, 500);
        const linked = (Array.isArray(stored.linked) ? stored.linked : []).map(object).flatMap(item => text(item.id, 120)
          ? [{ id: text(item.id, 120), title: text(item.title, 200) || 'Untitled', kind: item.kind === 'lorebook' ? 'lorebook' as const : 'script' as const,
            hidden: item.hidden === true, found: item.found === true }] : []).slice(0, MAX_LINKED);
        // Extractions saved before the cleanup get it here, against their scripts.
        return { schemaVersion: 1, characterId: characterId.toLowerCase(), extractedAt: stored.extractedAt, ...(name ? { name } : {}),
          books: cleanBooks(books, scripts.map(script => script.source)), scripts, ...(linked.length ? { linked } : {}) };
      } catch { return undefined; }
    },
    async save(extraction: SavedExtraction) {
      if (!UUID.test(extraction.characterId)) throw new Error('Preview the character from JAR again.');
      await api.storage.write(file(extraction.characterId), JSON.stringify(extraction));
    },
  };
}

/** Scripts the site has that JAR does not; JAR's own copy wins. */
export function extraScripts(known: { id: string }[], saved: SavedExtraction | undefined): JanitorScript[] {
  const ids = new Set(known.map(script => script.id));
  return (saved?.scripts || []).filter(script => !ids.has(script.id));
}

/**
 * The extraction as one closed-lorebook book, like JAR's rebuild. Books JAR
 * imports as public, and books that are the lore of a script the bridge can run,
 * are left out so nothing is added twice. A newer rebuild replaces it, and the
 * other way round.
 */
export function withExtraction(lorebooks: JarLorebooksResult, saved: SavedExtraction | undefined): JarLorebooksResult {
  if (!saved) return lorebooks;
  const scripts = [...(lorebooks.scripts || []), ...extraScripts(lorebooks.scripts || [], saved).map(({ id, title }) => ({ id, title }))];
  // Only what JAR does not list already, so no title shows twice.
  const shown = new Set([...lorebooks.books.map(book => book.title), ...lorebooks.closedTitles, ...scripts.map(script => script.title)].map(title => title.trim().toLowerCase()));
  const unavailable = unavailableItems(saved).filter(item => !shown.has(item.title.trim().toLowerCase()));
  const withScripts = { ...lorebooks, ...(scripts.length ? { scripts } : {}), ...(unavailable.length ? { unavailable } : {}) };
  if (saved.extractedAt <= lorebooks.rebuiltAt) return withScripts;
  const publicTitles = new Set(lorebooks.books.filter(book => book.kind === 'public').map(book => book.title.trim().toLowerCase()));
  const scriptIds = new Set(scripts.map(script => script.id));
  const kept = saved.books.filter(book => !publicTitles.has(book.title.trim().toLowerCase()) && !scriptIds.has(book.id));
  const entries = kept.flatMap(book => book.entries.map(entry => ({ ...entry, comment: kept.length > 1 ? `${book.title} · ${String(entry.comment ?? '')}`.slice(0, 300) : entry.comment })))
    .slice(0, MAX_LOREBOOK_ENTRIES).map((entry, uid) => ({ ...entry, uid, displayIndex: uid }));
  if (!entries.length) return withScripts;
  const name = kept.length === 1 ? kept[0].title : `${lorebooks.characterName.trim() || 'Character'} closed lorebook`;
  const book: JarLorebook = {
    key: `rebuilt:rumotouchy:${saved.extractedAt}`, kind: 'rebuilt', title: `${name} (extracted)`,
    description: `Recovered by the ${EXTRACTOR_NAME} from ${kept.map(item => item.title).join(', ')}. Keywords were guessed from the entries; very general ones may fire too often.`,
    entries, model: EXTRACTOR_NAME, rebuiltAt: saved.extractedAt,
  };
  return { ...withScripts, rebuiltAt: saved.extractedAt, books: [...withScripts.books.filter(item => item.kind !== 'rebuilt'), book] };
}

/** Cards read through the site have no JAR record; their ID names the character. */
export const RUMO_PREFIX = 'rumo-';
export function rumoRecordId(characterId: string): string { return `${RUMO_PREFIX}${characterId.toLowerCase()}`; }
export function rumoCharacterId(recordId: unknown): string {
  return typeof recordId === 'string' && recordId.startsWith(RUMO_PREFIX) && UUID.test(recordId.slice(RUMO_PREFIX.length)) ? recordId.slice(RUMO_PREFIX.length).toLowerCase() : '';
}

/** The avatar from JanitorAI's image hosts only, as a data URL. */
export async function rumoAvatar(api: Pick<SpindleAPI, 'cors'>, value: unknown): Promise<string | undefined> {
  let url: URL;
  try { url = new URL(String(value)); } catch { return undefined; }
  if (url.protocol !== 'https:' || !/(^|\.)(janitorai\.com|b-cdn\.net)$/i.test(url.hostname)) return undefined;
  try {
    const response = object(await api.cors(url.href, { method: 'GET', responseType: 'arraybuffer', mediaType: 'image' }));
    const type = String(object(response.headers)['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (response.status !== 200 || typeof response.body !== 'string' || !/^image\/(?:png|jpeg|webp)$/.test(type)) return undefined;
    return `data:${type};base64,${response.body}`;
  } catch { return undefined; }
}

/** The site's character as a card, including a definition the creator hid. */
export function toRumoCard(found: Record<string, unknown>, characterId: string, avatarDataUrl?: string): JarCardResult {
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  const meta = { name: text(found.display_title, 500) || text(found.name, 500), personality: found.personality, scenario: found.scenario,
    first_messages: [text(found.first_message, 200_000), ...strings(found.alternate_greetings)], example_dialogs: found.example_dialogs,
    description: found.creator_notes_html, custom_tags: found.tags, creator_name: found.creator_name, showdefinition: found.showdefinition };
  let card: JarCardResult;
  try { card = toDirectCard(meta, characterId.toLowerCase(), avatarDataUrl); }
  catch { throw new Error('The rumotouchy extractor returned no definition for this character.'); }
  const data = card.card.data;
  data.system_prompt = typeof found.system_prompt === 'string' ? found.system_prompt : '';
  data.post_history_instructions = typeof found.post_history_instructions === 'string' ? found.post_history_instructions : '';
  data.extensions = cardMetadata({ ...data.extensions, jar_bridge: { source: 'janitorai', rumotouchy: true, ...(text(found.creator_name, 200) ? { creator_name: text(found.creator_name, 200) } : {}) } }) as Record<string, unknown>;
  return { ...card, recordId: rumoRecordId(characterId), ...(avatarDataUrl ? {} : { warnings: ['The avatar could not be downloaded. The card can still be imported.'] }) };
}

/**
 * Every book the site found, as books that import and attach with the card.
 * Books that are the lore of a script the bridge runs are left out, so nothing
 * is added twice.
 */
export function rumoLorebooks(saved: SavedExtraction): JarLorebooksResult {
  const scriptIds = new Set(saved.scripts.map(script => script.id));
  const books: JarLorebook[] = saved.books.filter(book => !scriptIds.has(book.id)).map(book => ({
    key: `rumo:${book.id}`, kind: 'public', title: book.title,
    description: `From the ${EXTRACTOR_NAME}. Keywords were guessed from the entries and closed books may be incomplete; very general keywords may fire too often.`,
    entries: book.entries, source: 'rumotouchy',
  }));
  const unavailable = unavailableItems(saved);
  return { recordId: rumoRecordId(saved.characterId), characterName: saved.name || 'Character', allowProxy: true, captured: false, capturedAt: 0, rebuiltAt: 0, closedTitles: [], books,
    ...(saved.scripts.length ? { scripts: saved.scripts.map(({ id, title }) => ({ id, title })) } : {}), ...(unavailable.length ? { unavailable } : {}) };
}
