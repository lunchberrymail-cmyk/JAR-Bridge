import { afterEach, describe, expect, test } from 'bun:test';
import { toLorebooks } from '../src/lorebook-adapter';
import { setupJarBackend } from '../src/backend';
import { extractCharacter, rumoLorebooks, toExtraction, withExtraction } from '../src/rumotouchy';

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

  test('lists linked books and scripts that brought nothing, so none seems missing', () => {
    const result = { ...SITE_RESULT, scripts: [...SITE_RESULT.scripts,
      { id: 'dkp', title: 'Delta Kappa Psi NPCs', type: 'advanced', status: 'public_metadata_only', js_source: '' },
      { id: 'quiet', title: 'Quiet Book', type: 'lorebook', status: 'recovered_via_diff', js_source: '' }] };
    const view = rumoLorebooks(toExtraction(result, CHARACTER, 500));
    expect(view.books.every(book => book.source === 'rumotouchy')).toBe(true);
    expect(view.unavailable).toEqual([
      { title: 'Delta Kappa Psi NPCs', note: 'Script · code hidden, nothing found' },
      { title: 'Quiet Book', note: 'Lorebook · nothing found' },
    ]);
    // With JAR, only what JAR does not already list is added.
    const record = { id: '123-abc', characterName: 'Orthea', characterId: CHARACTER, publicLorebooks: [{ id: 'quiet', title: 'Quiet Book', accessible: false }] };
    expect(withExtraction(toLorebooks(record), toExtraction(result, CHARACTER, 500)).unavailable?.map(item => item.title)).toEqual(['Delta Kappa Psi NPCs']);
  });

  test('drops script text, script appends and padded repeats from the entries', () => {
    // Shaped like a real character whose entries came back mixed with its Colorado script.
    const core = 'Silverridge is a prestigious university nestled in the Colorado Rockies. The tuition is astronomical and the students are the next elite.';
    const paper = 'The Silverline is the university’s influential paper. A front-page feature can make a career.';
    const tips = 'The character encourages {{user}} to drink water, rest often, and use sunscreen at high altitude.';
    const roads = 'The character checks road and weather conditions before long mountain drives.';
    const result = {
      character_id: CHARACTER, display_title: 'Kieran', name: 'Kieran', personality: '<Kieran> A legacy student. </{{char}}>',
      lore_entries: [
        { _lorebook_id: 'uni', _lorebook_title: 'Silverridge University', comment: 'Tips', content: `${tips} ${roads}`, keywords: ['water'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Silverridge', content: `${core} ${roads} ${paper}`, keywords: ['Silverridge'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Silverridge', content: core, keywords: ['Silverridge'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Silverridge', content: `${core} ${tips}`, keywords: ['Silverridge'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Append', content: '</Kieran>, aware of the social hierarchy, keeps his guard up.', keywords: [] },
        { _lorebook_id: 'uni', _lorebook_title: 'Silverridge University', comment: 'Paper', content: `${paper}\nkeywordsRaw: Silverline, paper`, keywords: ['Silverline'] },
        { _lorebook_id: 'uni', _lorebook_title: 'Silverridge University', comment: 'Rule', content: 'Always on.', constant: true },
        // A script's saved state and generated rules.
        { _lorebook_id: 'uni', _lorebook_title: 'Silverridge University', comment: 'State', content: `{"version":"1.0","territories":[]}\nSimulation mode: ACTIVE\n${roads}\n${tips}`, keywords: ['version'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Team', content: `### Wolverines\n> The Wolverines are the university football team.\n${roads}`, keywords: ['Wolverines'] },
        { _lorebook_id: 'npcs', _lorebook_title: 'NPCs', comment: 'Never fires', content: 'Text with no keywords can never be triggered.', keywords: [] },
      ],
      // The script builds one of its lines from pieces, as many do.
      scripts: [{ id: 'colorado', title: 'Colorado', type: 'advanced', status: 'direct_code',
        js_source: `const lines = ['${tips}',\n  'The character checks road and weather ' +\n  'conditions before long mountain drives.'];\ncontext.character.personality += lines.join(' ');` }],
    };
    const saved = toExtraction(result, CHARACTER, 500);
    expect(saved.books.map(book => [book.title, book.entries.map(entry => entry.content)])).toEqual([
      ['Silverridge University', [paper, 'Always on.']],
      ['NPCs', [core, '### Wolverines\n> The Wolverines are the university football team.']],
    ]);
    expect(saved.books[1].entries[0]).toMatchObject({ uid: 0, displayIndex: 0, key: ['Silverridge'] });
    expect(saved.scripts.map(script => script.id)).toEqual(['colorado']);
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

describe('getting the whole character from the site, without JAR', () => {
  const FULL = { ...SITE_RESULT, display_title: 'She Sends You to War | Orthea', personality: 'Orthea is a general.', scenario: 'A war tent.', first_message: 'Hello.', alternate_greetings: ['Hi again.', 'Hello.'],
    example_dialogs: '', system_prompt: 'Stay in character.', post_history_instructions: '', creator_notes_html: '<p>Notes</p>', tags: ['RPG'], creator_name: 'X_Gregory_X', showdefinition: false,
    avatar_url: 'https://janitorsunite.b-cdn.net/bot-avatars/a.webp?width=1200' };

  test('the backend returns the card, then its lorebooks and scripts, without calling JAR', async () => {
    let handler: (payload: unknown, userId: string, sessionId?: string) => void = () => {};
    const replies: any[] = [], urls: string[] = [], files = new Map<string, string>();
    const api: any = {
      host: { extensionInstallationId: 'installed-one', capabilities: { 'frontend-session-routing-v1': 1 } },
      storage: {
        read: async (path: string) => { if (path === 'installation.json') return JSON.stringify({ schemaVersion: 1, ownerUserId: 'owner', installationId: 'installed-one' }); if (!files.has(path)) throw new Error('missing'); return files.get(path)!; },
        write: async (path: string, data: string) => { files.set(path, data); }, delete: async (path: string) => { files.delete(path); }, list: async () => [...files.keys()],
      },
      users: { getRole: async () => 'user' },
      permissions: { getGranted: async () => ['cors_proxy', 'characters'] },
      cors: async (url: string) => { urls.push(url);
        if (url.includes('b-cdn.net')) return { status: 200, headers: { 'content-type': 'image/webp' }, body: 'QUJD' };
        return url.endsWith('/start') ? json({ ok: true, job_id: 'job1' }) : json({ status: 'done', ok: true, results: [FULL] }); },
      characters: { get: async (id: string) => ({ id, name: 'Orthea', description: 'Desc', scenario: 'Scene' }), update: async (_id: string, patch: any) => ({ ...patch }) },
      onFrontendMessage: (fn: typeof handler) => { handler = fn; return () => {}; },
      sendToFrontend: (payload: unknown) => { replies.push(payload); },
    };
    cleanups.push(setupJarBackend(api));
    const send = (payload: any) => handler({ type: 'jar_bridge:request', ...payload }, 'owner', 'tab-one');
    const result = async (id: string) => { for (let i = 0; i < 400 && !replies.some(r => r.id === id); i++) await settle(); return replies.find(r => r.id === id); };
    send({ id: 'p1', command: 'rumo-preview', sourceUrl: `https://janitorai.com/characters/${CHARACTER}_character-orthea` });
    const card = (await result('p1')).result;
    expect(card.recordId).toBe(`rumo-${CHARACTER}`);
    expect(card.avatarDataUrl).toBe('data:image/webp;base64,QUJD');
    expect(card.card.data).toMatchObject({ name: 'She Sends You to War | Orthea', description: 'Orthea is a general.', scenario: 'A war tent.', first_mes: 'Hello.', alternate_greetings: ['Hi again.'], system_prompt: 'Stay in character.', creator: 'X_Gregory_X', tags: ['RPG'] });
    send({ id: 'p2', command: 'lorebooks', recordId: `rumo-${CHARACTER}`, baseUrl: 'http://127.0.0.1:4577' });
    const books = (await result('p2')).result;
    // Every book imports with the card, except the lore of scripts that run.
    expect(books.books.map((book: any) => [book.kind, book.title])).toEqual([['public', 'World Book 3.0'], ['public', 'Sex Module'], ['public', 'Sex Module Injection']]);
    expect(books.scripts.map((script: any) => script.id)).toEqual(['engine', 'blight']);
    send({ id: 'p3', command: 'attach-scripts', recordId: `rumo-${CHARACTER}`, characterId: '00000000-0000-4000-8000-000000000001', baseUrl: 'http://127.0.0.1:4577' });
    expect((await result('p3')).result.scripts.map((script: any) => script.title)).toEqual(['Civilization Engine', 'Demon Blight']);
    expect(urls.some(url => url.startsWith('http://127.0.0.1'))).toBe(false);
  });

  test('keeps the avatar to JanitorAI’s image hosts', async () => {
    const { rumoAvatar } = await import('../src/rumotouchy');
    const calls: string[] = [];
    const api: any = { cors: async (url: string) => { calls.push(url); return { status: 200, headers: { 'content-type': 'image/png' }, body: 'QQ==' }; } };
    expect(await rumoAvatar(api, 'http://janitorsunite.b-cdn.net/a.png')).toBeUndefined();
    expect(await rumoAvatar(api, 'https://evil.example/a.png')).toBeUndefined();
    expect(await rumoAvatar(api, 'https://ella.janitorai.com/bot-avatars/a.png')).toBe('data:image/png;base64,QQ==');
    expect(calls).toEqual(['https://ella.janitorai.com/bot-avatars/a.png']);
  });
});
