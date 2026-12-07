import type { SpindleAPI } from 'lumiverse-spindle-types';
import { MAX_LOREBOOK_ENTRIES, worldInfoEntries, type JarLorebook, type JarLorebooksResult } from './lorebook-adapter';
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
export interface SavedExtraction { schemaVersion: 1; characterId: string; extractedAt: number; name?: string; books: ExtractedBook[]; scripts: JanitorScript[] }

const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

/*
 * The site mixes script text into lore entries: a running script's behaviour lines
 * show up as entries or padded onto real ones, a script's personality append comes
 * back as a keyword-less entry, and one entry repeats with different padding. Those
 * are dropped or trimmed, and repeated sentences are kept once.
 */
const MIN_SENTENCE = 20;
const SCRIPT_SHARE = 0.7;
const flat = (value: string) => value.replace(/\\[nrt]/g, ' ').replace(/\\(['"`])/g, '$1').replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const bare = (value: string) => flat(value).replace(/[.,;!?…]+$/, '');
const sentences = (value: string) => value.split(/(?<=[.!?…]["'”’)\]]*)\s+(?=\S)/).map(part => part.trim()).filter(Boolean);
const clauses = (value: string) => value.split(/(?<=[.!?…;,])\s+/).map(part => part.trim()).filter(Boolean);

/** Entries without text already in the card or in a script the bridge runs, nor repeats. */
export function cleanEntries<T extends Record<string, unknown>>(entries: T[], knownTexts: unknown[]): T[] {
  const known = flat(knownTexts.filter(value => typeof value === 'string').join('\n'));
  const isKnown = (part: string, min: number) => { const value = bare(part); return value.length >= min && !!known && known.includes(value); };
  const trimmed = entries.map((entry, index) => {
    const content = String(entry.content || '');
    const keyless = !entry.constant && !(Array.isArray(entry.key) && entry.key.length);
    if (keyless && /^<\/[^>]{1,80}>/.test(content)) return undefined;
    const parts = clauses(content);
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const fromScripts = parts.filter(part => isKnown(part, 12)).reduce((sum, part) => sum + part.length, 0);
    if (total && fromScripts / total >= SCRIPT_SHARE) return undefined;
    const all = sentences(content);
    return { index, total: all.length, parts: all.filter(part => !isKnown(part, MIN_SENTENCE)) };
  }).filter((item): item is { index: number; total: number; parts: string[] } => !!item);
  // The shortest copy of a padded entry is its plain text, so it claims its sentences first.
  const seen = new Set<string>();
  const kept = new Map<number, string>();
  for (const item of [...trimmed].sort((a, b) => a.parts.join(' ').length - b.parts.join(' ').length || a.index - b.index)) {
    const fresh = item.parts.filter(part => { const value = bare(part); return value.length < MIN_SENTENCE || !seen.has(value); });
    for (const part of fresh) seen.add(bare(part));
    const content = fresh.join(' ').trim();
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
  const name = text(result.display_title, 500) || text(result.name, 500);
  const greetings = Array.isArray(result.alternate_greetings) ? result.alternate_greetings : [];
  const card = [result.personality, result.scenario, result.first_message, ...greetings, result.example_dialogs, result.system_prompt, result.post_history_instructions];
  return { schemaVersion: 1, characterId: characterId.toLowerCase(), extractedAt, ...(name ? { name } : {}),
    books: cleanBooks([...books.values()], [...card, ...scripts.map(script => script.source)]), scripts };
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
        // Extractions saved before the cleanup get it here, against their scripts.
        return { schemaVersion: 1, characterId: characterId.toLowerCase(), extractedAt: stored.extractedAt, ...(name ? { name } : {}),
          books: cleanBooks(books, scripts.map(script => script.source)), scripts };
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
  const withScripts = scripts.length ? { ...lorebooks, scripts } : lorebooks;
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
    entries: book.entries,
  }));
  return { recordId: rumoRecordId(saved.characterId), characterName: saved.name || 'Character', allowProxy: true, captured: false, capturedAt: 0, rebuiltAt: 0, closedTitles: [], books,
    ...(saved.scripts.length ? { scripts: saved.scripts.map(({ id, title }) => ({ id, title })) } : {}) };
}
