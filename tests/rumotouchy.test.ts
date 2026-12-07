import { afterEach, describe, expect, test } from 'bun:test';
import { toLorebooks } from '../src/lorebook-adapter';
import { setupJarBackend } from '../src/backend';
import { extractCharacter, toExtraction, withExtraction } from '../src/rumotouchy';

const CHARACTER = '19b848d9-b627-490f-acec-17ed61b3f14f';
const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 10)); };
const json = (body: unknown, status = 200) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** A trimmed copy of what the site returned for a real character. */
const SITE_RESULT = {
  character_id: CHARACTER, name: 'Orthea',
  lore_entries: [
    { _lorebook_id: 'world', _lorebook_title: 'World Book 3.0', comment: 'Erdland', content: 'Erdland is a federation.', keywords: ['Erdland'], enabled: true, insertion_order: 100 },
    { _lorebook_id: 'engine', _lorebook_title: 'Civilization Engine', comment: 'Setting', content: 'Victorian fantasy.', keywords: ['Setting'], constant: true },
    { _lorebook_id: 'sex', _lorebook_title: 'Sex Module', comment: '> Celestials', content: 'The ones who granted Providences.', keywords: ['> Celestials', 'Celestials'], keysecondary: [], enabled: true, insertion_order: 16500 },
    { _lorebook_id: 'inj', _lorebook_title: 'Sex Module Injection', name: '> Monsters', content: 'Monsters exist.', keywords: ['Monsters'] },
    { _lorebook_id: 'inj', _lorebook_title: 'Sex Module Injection', name: 'Empty', content: '   ', keywords: ['x'] },
  ],
  scripts: [
    { id: 'world', title: 'World Book 3.0', type: 'lorebook', status: 'direct_code', js_source: '' },
    { id: 'engine', title: 'Civilization Engine', type: 'advanced', status: 'direct_code', js_source: "context.character.scenario += ' Engine.';" },
    { id: 'blight', title: 'Demon Blight', type: 'advanced', status: 'direct_code', js_source: "context.character.scenario += ' Blight.';" },
    { id: 'inj', title: 'Sex Module Injection', type: 'advanced', status: 'recovered_via_diff', js_source: '// Behaviorally Decompiled\ncontext.character.scenario += "x";' },
  ],
};

describe('turning the site’s result into books and scripts', () => {
  test('groups entries by source book and keeps only original script code', () => {
    const saved = toExtraction(SITE_RESULT, CHARACTER.toUpperCase(), 500);
    expect(saved.characterId).toBe(CHARACTER);
    expect(saved.books.map(book => [book.title, book.entries.length])).toEqual([['World Book 3.0', 1], ['Civilization Engine', 1], ['Sex Module', 1], ['Sex Module Injection', 1]]);
    expect(saved.books[2].entries[0]).toMatchObject({ key: ['> Celestials', 'Celestials'], comment: '> Celestials', content: 'The ones who granted Providences.', disable: false });
    // Decompiled code repeats the entries, so only real code is offered.
    expect(saved.scripts.map(script => script.id)).toEqual(['engine', 'blight']);
  });

  test('shows closed books as one book and adds scripts JAR lacks, without doubling what JAR has', () => {
    const record = { id: '123-abc', characterName: 'Orthea', characterId: CHARACTER,
      publicLorebooks: [{ id: 'world', title: 'World Book 3.0', accessible: true, worldInfo: { entries: [{ key: ['Erdland'], content: 'Erdland.' }] } },
        { id: 'engine', title: 'Civilization Engine', isJs: true, scriptSource: "context.character.scenario += ' JAR engine.';" },
        { id: 'sex', title: 'Sex Module', accessible: false }, { id: 'inj', title: 'Sex Module Injection', accessible: false }] };
    const view = withExtraction(toLorebooks(record), toExtraction(SITE_RESULT, CHARACTER, 500));
    const book = view.books.find(item => item.kind === 'rebuilt')!;
    expect(book.title).toBe('Orthea closed lorebook (extracted)');
    expect(book.key).toBe('rebuilt:rumotouchy:500');
    expect(book.entries.map(entry => entry.comment)).toEqual(['Sex Module · > Celestials', 'Sex Module Injection · > Monsters']);
    expect(view.rebuiltAt).toBe(500);
    expect(view.scripts!.map(script => script.id)).toEqual(['engine', 'blight']);
  });

  test('a newer JAR rebuild wins over an older extraction', () => {
    const record = { id: '123-abc', characterName: 'Orthea', characterId: CHARACTER, capturedAt: 50, payload: {},
      privateLorebookReconstruction: { reconstructedAt: 900, worldInfo: { entries: [{ key: ['A'], content: 'JAR rebuild' }] } } };
    const view = withExtraction(toLorebooks(record), toExtraction(SITE_RESULT, CHARACTER, 500));
    expect(view.books.filter(book => book.kind === 'rebuilt').map(book => book.entries[0].content)).toEqual(['JAR rebuild']);
  });
});

describe('talking to the site', () => {
  test('sends only the character link, then polls until the job is done', async () => {
    const calls: { url: string; body?: any }[] = [];
    let polls = 0;
    const api: any = { cors: async (url: string, request: any) => {
      calls.push({ url, ...(request.body ? { body: JSON.parse(request.body) } : {}) });
      if (url.endsWith('/start')) return json({ ok: true, job_id: 'job1', total: 1 }, 202);
      return json(++polls < 2 ? { status: 'running' } : { status: 'done', ok: true, results: [SITE_RESULT] });
    } };
    const result = await extractCharacter(api, CHARACTER, { keywords: ' Venderholm ', current: () => true, pollMs: 1 });
    expect(result?.name).toBe('Orthea');
    expect(calls[0]).toEqual({ url: 'https://extractor.rumotouchy.top/api/jai/extract/start', body: { input: `https://janitorai.com/characters/${CHARACTER}`, probe_hidden: true, deep_lore_scan: true, force_refresh: false, custom_keywords: 'Venderholm' } });
    expect(calls.slice(1).map(call => call.url)).toEqual(['https://extractor.rumotouchy.top/api/jai/extract/status/job1', 'https://extractor.rumotouchy.top/api/jai/extract/status/job1']);
  });

  test('passes the site’s error on and refuses records without a character ID', async () => {
    const failing: any = { cors: async (url: string) => url.endsWith('/start') ? json({ ok: true, job_id: 'j' }) : json({ status: 'done', ok: false, results: [], errors: [{ error: 'Character not found' }] }) };
    await expect(extractCharacter(failing, CHARACTER, { current: () => true, pollMs: 1 })).rejects.toThrow('Character not found');
    const down: any = { cors: async () => ({ status: 502, headers: {}, body: '<html>Bad gateway</html>' }) };
    await expect(extractCharacter(down, CHARACTER, { current: () => true, pollMs: 1 })).rejects.toThrow('HTTP 502');
    await expect(extractCharacter(down, 'not-an-id', { current: () => true })).rejects.toThrow('no JanitorAI character ID');
  });
});

test('the backend saves an extraction, shows it, and runs the extra scripts', async () => {
  const files = new Map<string, string>();
  let handler: (payload: unknown, userId: string, sessionId?: string) => void = () => {};
  const replies: any[] = [];
  const record = { id: '123-abc', characterName: 'Orthea', characterId: CHARACTER, meta: {}, publicLorebooks: [{ id: 'sex', title: 'Sex Module', accessible: false }] };
  const api: any = {
    host: { extensionInstallationId: 'installed-one', capabilities: { 'frontend-session-routing-v1': 1 } },
    storage: {
      read: async (path: string) => { if (path === 'installation.json') return JSON.stringify({ schemaVersion: 1, ownerUserId: 'owner', installationId: 'installed-one' }); if (!files.has(path)) throw new Error('missing'); return files.get(path)!; },
      write: async (path: string, data: string) => { files.set(path, data); }, delete: async (path: string) => { files.delete(path); }, list: async () => [...files.keys()],
    },
    users: { getRole: async () => 'user' },
    permissions: { getGranted: async () => ['cors_proxy', 'characters'] },
    cors: async (url: string) => url.endsWith('/api/captures') ? json([]) : url.startsWith('http://127.0.0.1:4577') ? json(record)
      : url.endsWith('/start') ? json({ ok: true, job_id: 'job1' }) : json({ status: 'done', ok: true, results: [SITE_RESULT] }),
    characters: { get: async (id: string) => ({ id, name: 'Orthea', description: 'Desc', scenario: 'Scene' }), update: async (_id: string, patch: any) => ({ ...patch }) },
    onFrontendMessage: (fn: typeof handler) => { handler = fn; return () => {}; },
    sendToFrontend: (payload: unknown) => { replies.push(payload); },
  };
  cleanups.push(setupJarBackend(api));
  const send = (payload: any) => handler({ type: 'jar_bridge:request', ...payload }, 'owner', 'tab-one');
  const result = async (id: string) => { for (let i = 0; i < 400 && !replies.some(r => r.id === id); i++) await settle(); return replies.find(r => r.id === id); };
  send({ id: 'x1', command: 'extract-rumotouchy', recordId: '123-abc', keywords: 'Venderholm' });
  const reply = await result('x1');
  expect(reply.error).toBeUndefined();
  expect(reply.result.lorebooks.books.find((book: any) => book.kind === 'rebuilt').title).toBe('Orthea closed lorebook (extracted)');
  expect(files.has(`extracted-${CHARACTER}.json`)).toBe(true);
  // Later previews show it again without asking the site.
  send({ id: 'x2', command: 'lorebooks', recordId: '123-abc' });
  expect((await result('x2')).result.scripts.map((script: any) => script.id)).toEqual(['engine', 'blight']);
  send({ id: 'x3', command: 'attach-scripts', recordId: '123-abc', characterId: '00000000-0000-4000-8000-000000000001' });
  const attached = await result('x3');
  expect(attached.error).toBeUndefined();
  expect(attached.result.scripts.map((script: any) => script.title)).toEqual(['Civilization Engine', 'Demon Blight']);
});

test('the panel offers rumotouchy, sends the user’s words, then shows the extracted book', async () => {
  const { JSDOM } = await import('jsdom');
  const { withHostUuid } = await import('./host-uuid-fixture');
  const { createLorebooks } = await import('../src/lorebooks-ui');
  const { createJarClient } = await import('../src/client');
  const original = { document: globalThis.document, fetch: globalThis.fetch };
  const dom = new JSDOM('<body></body>', { url: 'http://localhost:7860' }); globalThis.document = dom.window.document;
  let receive: (payload: unknown) => void = () => {};
  const requests: any[] = [];
  const books = { recordId: 'record-1', characterName: 'Orthea', allowProxy: true, captured: false, capturedAt: 0, rebuiltAt: 0, closedTitles: ['Sex Module'], books: [] as any[] };
  const extracted = { ...books, rebuiltAt: 20, books: [{ key: 'rebuilt:rumotouchy:20', kind: 'rebuilt', title: 'Sex Module (extracted)', description: '', entries: [{ key: ['V'], content: 'Lore' }], model: 'rumotouchy extractor', rebuiltAt: 20 }] };
  const ctx: any = {
    permissions: { getGranted: async () => ['cors_proxy'], request: async () => ['cors_proxy'] },
    onBackendMessage: (fn: typeof receive) => { receive = fn; return () => {}; },
    sendToBackend: (request: any) => { requests.push(request); if (request.command === 'cancel') return;
      const result = request.command === 'extract-rumotouchy' ? { state: 'done', lorebooks: extracted } : books;
      setTimeout(() => receive({ type: 'jar_bridge:response', id: request.id, command: request.command, result }), 0); },
  };
  globalThis.fetch = (async () => Response.json({ data: [] })) as any;
  const client = createJarClient(withHostUuid(ctx));
  const ui = createLorebooks(ctx, { client, getBaseUrl: () => 'http://localhost:4577', onBusy() {} });
  document.body.append(ui.root); cleanups.push(() => { ui.destroy(); client.dispose(); dom.window.close(); Object.assign(globalThis, original); });
  const button = (text: string) => [...ui.root.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text && !node.hidden);
  ui.show('record-1'); await settle();
  button('Get from rumotouchy…')!.click(); await settle();
  expect(ui.root.textContent).toContain('extractor.rumotouchy.top, a third-party site');
  expect(ui.root.querySelector<HTMLElement>('.jar-lorebook-sources')!.hidden).toBe(true);
  ui.root.querySelector<HTMLTextAreaElement>('.jar-lorebook-trigger textarea')!.value = 'Venderholm';
  button('Yes, send the link')!.click(); for (let i = 0; i < 3; i++) await settle();
  expect(requests.filter(r => r.command === 'extract-rumotouchy')).toEqual([expect.objectContaining({ recordId: 'record-1', keywords: 'Venderholm' })]);
  expect(ui.root.textContent).toContain('Extracted. Review the entries');
  expect(ui.root.textContent).toContain('recovered by the rumotouchy extractor');
  expect(button('Get again from rumotouchy…')).toBeDefined();
});
