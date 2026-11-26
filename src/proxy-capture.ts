import type { SpindleAPI } from 'lumiverse-spindle-types';
import { cardMetadata, object, type CardV2, type JarCardResult, type ProxyStatus } from './jar-adapter';

/**
 * Proxy capture: JanitorAI's "proxy" setting points at the bridge's public hook
 * address (a Lumiverse host feature, permission "inbound_http"). When the user
 * sends one message on JanitorAI, their browser posts the prompt JanitorAI
 * assembled, hidden definition and triggered closed-lorebook entries included,
 * to that address. The bridge keeps only the character parts and answers with a
 * short note in the chat. Nothing is sent to any AI.
 *
 * Each user has their own secret key (the JanitorAI "API key"), and the bridge
 * accepts a capture only while that user has pressed Start capture.
 */

export const PROXY_PERMISSION = 'inbound_http';
export const PROXY_MODEL = 'jar-bridge-capture';
const KEY_NAME = 'proxy_capture_key';
const INDEX_FILE = 'proxy-keys.json';
const CAPTURE_FILE = 'proxy-capture.json';
const ARM_MS = 15 * 60_000;
const MAX_MESSAGES = 2_000;
const MAX_FIELD = 400_000;
const ALLOWED_ORIGINS = new Set(['https://janitorai.com', 'https://www.janitorai.com']);

export interface ProxyCapture {
  schemaVersion: 1;
  capturedAt: number;
  name: string;
  description: string;
  scenario: string;
  examples: string;
  firstMessage: string;
  /** Text left after the card parts: the closed and public lorebook entries that triggered. */
  lorebookText: string;
}

/** The hook API, until lumiverse-spindle-types publishes it. */
interface InboundAPI {
  onRequest(handler: (request: InboundRequest) => Promise<InboundResponse> | InboundResponse): () => void;
  getBasePath(): string;
}
export interface InboundRequest { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: string }
export interface InboundResponse { status?: number; headers?: Record<string, string>; body?: string }

export function inboundApi(api: unknown): InboundAPI | undefined {
  const inbound = object(object(api).inbound);
  return typeof inbound.onRequest === 'function' && typeof inbound.getBasePath === 'function' ? inbound as unknown as InboundAPI : undefined;
}

// ─── Reading the captured prompt ────────────────────────────────────────────

const PERSONA = /<([^<>\n]{1,200}?)['’]s Persona>([\s\S]*?)<\/[^<>\n]{0,200}?Persona>/i;
const USER_PERSONA = /<UserPersona>[\s\S]*?<\/UserPersona>/gi;
const SCENARIO = /<Scenario>([\s\S]*?)<\/Scenario>/i;
const EXAMPLES = /<Example[^<>\n]*>([\s\S]*?)<\/Example[^<>\n]*>/i;

function escapeRegExp(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Put {{char}} and {{user}} back where JanitorAI wrote the names, word by word. */
export function restoreMacros(text: string, charName: string, userName = ''): string {
  let out = text;
  const swap = (name: string, macro: string) => {
    const trimmed = name.trim();
    if (trimmed.length < 2 || /[{}]/.test(trimmed)) return;
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_{])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}_}])`, 'gu'), macro);
  };
  // Longer name first, so "Ann" never eats part of "Anna".
  const pairs: [string, string][] = [[charName, '{{char}}'], [userName, '{{user}}']];
  pairs.sort((a, b) => b[0].trim().length - a[0].trim().length);
  for (const [name, macro] of pairs) swap(name, macro);
  return out;
}

function tidy(text: string): string { return text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); }

/** The character parts of an OpenAI-style body that JanitorAI sent to its proxy. */
export function parseCapturedPrompt(body: unknown, now = Date.now()): ProxyCapture {
  const messages = object(body).messages;
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) throw new Error('This request has no chat messages.');
  const rows = messages.map(item => object(item)).filter(row => typeof row.content === 'string' && typeof row.role === 'string');
  const system = rows.filter(row => row.role === 'system').map(row => row.content as string).join('\n\n');
  const persona = PERSONA.exec(system);
  if (!persona) throw new Error('This request has no JanitorAI character definition. Send the message from a JanitorAI chat.');
  const name = persona[1].trim().slice(0, 200);
  const scenario = SCENARIO.exec(system)?.[1] ?? '';
  const examples = EXAMPLES.exec(system)?.[1] ?? '';
  let rest = system.replace(PERSONA, '\n').replace(USER_PERSONA, '\n').replace(SCENARIO, '\n').replace(EXAMPLES, '\n');
  // A leading [bracketed] block is the user's own proxy prompt, not the card.
  rest = rest.replace(/^\s*(?:\[[^\]]*\]\s*)+/, '');
  const firstMessage = rows.find(row => row.role === 'assistant')?.content as string | undefined ?? '';
  const capture: ProxyCapture = {
    schemaVersion: 1, capturedAt: now, name,
    description: tidy(persona[2]), scenario: tidy(scenario), examples: tidy(examples), firstMessage: tidy(firstMessage), lorebookText: tidy(rest),
  };
  for (const field of ['description', 'scenario', 'examples', 'firstMessage', 'lorebookText'] as const) {
    if (capture[field].length > MAX_FIELD) throw new Error('This character is too large to capture.');
  }
  if (!capture.description && !capture.scenario) throw new Error('JanitorAI sent an empty character definition.');
  return capture;
}

function storedCapture(value: unknown): ProxyCapture | undefined {
  const row = object(value);
  if (row.schemaVersion !== 1 || typeof row.capturedAt !== 'number' || typeof row.name !== 'string' || !row.name) return undefined;
  const text = (key: string) => typeof row[key] === 'string' ? row[key] as string : '';
  return { schemaVersion: 1, capturedAt: row.capturedAt, name: row.name, description: text('description'), scenario: text('scenario'),
    examples: text('examples'), firstMessage: text('firstMessage'), lorebookText: text('lorebookText') };
}

// ─── Building the card ──────────────────────────────────────────────────────

/** World Info entries (as the rebuild writes them) to an embedded CCv2 character book. */
export function toCharacterBook(name: string, entries: Record<string, unknown>[]): Record<string, unknown> {
  return {
    name: `${name} lorebook`, description: 'Rebuilt by JAR Bridge from a JanitorAI proxy capture.', scan_depth: 4, token_budget: 2048, recursive_scanning: false, extensions: {},
    entries: entries.map((entry, index) => ({
      id: index, keys: Array.isArray(entry.key) ? entry.key : [], secondary_keys: Array.isArray(entry.keysecondary) ? entry.keysecondary : [],
      comment: String(entry.comment ?? ''), content: String(entry.content ?? ''), constant: entry.constant === true, selective: entry.constant !== true,
      insertion_order: typeof entry.order === 'number' ? entry.order : 100, enabled: entry.disable !== true, position: 'before_char', extensions: {},
    })),
  };
}

export function toProxyCard(capture: ProxyCapture, userName = '', entries?: Record<string, unknown>[]): JarCardResult {
  const restore = (text: string) => restoreMacros(text, capture.name, userName);
  const data: CardV2['data'] = {
    name: capture.name, description: restore(capture.description), personality: '', scenario: restore(capture.scenario),
    first_mes: restore(capture.firstMessage), mes_example: restore(capture.examples), creator_notes: '', system_prompt: '',
    post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '',
    extensions: cardMetadata({ jar_bridge: { source: 'janitorai', proxy_capture: true, captured_at: capture.capturedAt } }) as Record<string, unknown>,
    ...(entries?.length ? { character_book: toCharacterBook(capture.name, entries) } : {}),
  };
  const warnings = ['A proxy capture has no portrait. Add one in Lumiverse after importing.'];
  if (!capture.firstMessage) warnings.push('No greeting was in the captured chat. Add one in Lumiverse if you want it.');
  return { recordId: `proxy-${capture.capturedAt}`, name: capture.name, card: { spec: 'chara_card_v2', spec_version: '2.0', data }, warnings };
}

/** Instructions for the user's own Lumiverse AI to split the leftover text into entries. */
export function lorebookPrompt(capture: ProxyCapture): { role: 'system' | 'user'; content: string }[] {
  return [
    { role: 'system', content: [
      'You rebuild a roleplay lorebook from text. The text is a set of lorebook entries that were pasted together, one after another, with no separators.',
      'Split it back into separate entries. Keep every entry\'s wording exactly; do not summarize, shorten, translate or add anything.',
      'For each entry, choose 2 to 6 short trigger keywords that appear in it or name its subject.',
      'Reply with JSON only, no other text: {"entries":[{"comment":"short title","key":["keyword"],"content":"entry text","constant":false}]}',
      'Use "constant": true only for general rules or setting facts that should always apply.',
    ].join('\n') },
    { role: 'user', content: `Character: ${capture.name}\n\nText:\n${capture.lorebookText}` },
  ];
}

// ─── Answering JanitorAI ────────────────────────────────────────────────────

export function corsHeaders(headers: Record<string, string>): Record<string, string> {
  const origin = headers.origin ?? '';
  if (!ALLOWED_ORIGINS.has(origin)) return {};
  const asked = (headers['access-control-request-headers'] ?? '').split(',').map(item => item.trim().toLowerCase()).filter(item => /^[a-z0-9-]{1,64}$/.test(item));
  return {
    'access-control-allow-origin': origin, vary: 'Origin',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': [...new Set(['authorization', 'content-type', ...asked])].slice(0, 20).join(', '),
    'access-control-allow-private-network': 'true', 'access-control-max-age': '600',
  };
}

/** A chat reply JanitorAI shows in the chat, streamed or not, as it asked. */
export function chatReply(text: string, stream: boolean, cors: Record<string, string>, id: string, now = Date.now()): InboundResponse {
  const created = Math.floor(now / 1000);
  if (stream) {
    const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: PROXY_MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return { status: 200, headers: { ...cors, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
      body: chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n' };
  }
  return { status: 200, headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify({
    id, object: 'chat.completion', created, model: PROXY_MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }) };
}

function errorReply(status: number, message: string, cors: Record<string, string>): InboundResponse {
  return { status, headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify({ error: { message, type: 'jar_bridge' } }) };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function bearer(headers: Record<string, string>): string {
  const value = (headers.authorization ?? '').trim();
  return /^bearer\s+/i.test(value) ? value.replace(/^bearer\s+/i, '').trim() : (headers['x-api-key'] ?? '').trim();
}

// ─── Per-user state ─────────────────────────────────────────────────────────

type Api = Pick<SpindleAPI, 'enclave' | 'storage' | 'userStorage' | 'uuid'>;

export function createProxyCapture(api: Api, options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Date.now());
  const armed = new Map<string, number>();
  let index: Record<string, string> | undefined;

  async function loadIndex(): Promise<Record<string, string>> {
    if (index) return index;
    try {
      const raw = object(JSON.parse(await api.storage.read(INDEX_FILE)));
      index = Object.fromEntries(Object.entries(raw).filter((pair): pair is [string, string] => /^[0-9a-f]{64}$/.test(pair[0]) && typeof pair[1] === 'string'));
    } catch { index = {}; }
    return index;
  }
  async function saveIndex(next: Record<string, string>) { index = next; await api.storage.write(INDEX_FILE, JSON.stringify(next)); }

  async function key(userId: string, fresh = false): Promise<string> {
    const saved = await api.enclave.get(KEY_NAME, userId);
    if (saved && !fresh) return saved;
    const value = `jarb_${(await api.uuid.v4()).replace(/-/g, '')}${(await api.uuid.v4()).replace(/-/g, '')}`;
    const next = { ...await loadIndex() };
    for (const [hash, owner] of Object.entries(next)) if (owner === userId) delete next[hash];
    next[await sha256(value)] = userId;
    await saveIndex(next);
    await api.enclave.put(KEY_NAME, value, userId);
    return value;
  }

  async function load(userId: string): Promise<ProxyCapture | undefined> {
    try { return storedCapture(JSON.parse(await api.userStorage.read(CAPTURE_FILE, userId))); } catch { return undefined; }
  }

  async function status(userId: string, basePath: string | undefined): Promise<ProxyStatus> {
    if (!basePath) return { available: false };
    const until = armed.get(userId);
    const capture = await load(userId);
    return {
      available: true, path: `${basePath}/v1/chat/completions`, key: await key(userId),
      ...(until && until > now() ? { armedUntil: until } : {}),
      ...(capture ? { capture: { name: capture.name, capturedAt: capture.capturedAt, lorebookChars: capture.lorebookText.length } } : {}),
    };
  }

  return {
    status,
    async start(userId: string, basePath: string | undefined): Promise<ProxyStatus> { armed.set(userId, now() + ARM_MS); return status(userId, basePath); },
    async stop(userId: string, basePath: string | undefined): Promise<ProxyStatus> { armed.delete(userId); return status(userId, basePath); },
    async newKey(userId: string, basePath: string | undefined): Promise<ProxyStatus> { await key(userId, true); return status(userId, basePath); },
    async forget(userId: string, basePath: string | undefined): Promise<ProxyStatus> {
      try { await api.userStorage.delete(CAPTURE_FILE, userId); } catch { /* already gone */ }
      return status(userId, basePath);
    },
    load,

    /** One request from outside Lumiverse. Never throws; JanitorAI shows the reply in its chat. */
    async handle(request: InboundRequest): Promise<InboundResponse> {
      const cors = corsHeaders(request.headers);
      if (request.method === 'OPTIONS') return { status: 204, headers: cors };
      const path = request.path.replace(/\/+$/, '');
      if (request.method === 'GET' && /\/models$/.test(path)) {
        return { status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ object: 'list', data: [{ id: PROXY_MODEL, object: 'model', owned_by: 'jar-bridge' }] }) };
      }
      if (request.method !== 'POST' || !/\/chat\/completions$/.test(path)) return errorReply(404, 'Use the JAR Bridge proxy address ending in /v1/chat/completions.', cors);
      const presented = bearer(request.headers);
      const userId = /^jarb_[0-9a-f]{64}$/.test(presented) ? (await loadIndex())[await sha256(presented)] : undefined;
      if (!userId) return errorReply(401, 'Wrong API key. Copy the key shown in JAR Bridge into JanitorAI’s proxy settings.', cors);
      let body: unknown;
      try { body = JSON.parse(request.body); } catch { return errorReply(400, 'JAR Bridge could not read this request.', cors); }
      const stream = object(body).stream === true;
      const reply = (text: string) => chatReply(text, stream, cors, `jarb-${now()}`, now());
      const until = armed.get(userId);
      if (!until || until <= now()) {
        return reply('JAR Bridge is not waiting for a capture. Open the importer in Lumiverse, choose Start capture, then send a message here again.');
      }
      let capture: ProxyCapture;
      try { capture = parseCapturedPrompt(body, now()); } catch (error) { return reply(`JAR Bridge could not capture this character: ${error instanceof Error ? error.message : 'unknown problem'}`); }
      await api.userStorage.write(CAPTURE_FILE, JSON.stringify(capture), userId);
      armed.delete(userId);
      return reply(`JAR Bridge captured ${capture.name}. Go back to Lumiverse to import it. You can switch JanitorAI back to your usual API now.`);
    },
  };
}
