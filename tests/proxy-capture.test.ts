import { describe, expect, test } from 'bun:test';
import { chatReply, corsHeaders, createProxyCapture, lorebookPrompt, parseCapturedPrompt, restoreMacros, toProxyCard } from '../src/proxy-capture';

const system = [
  '[Write the next reply only.]',
  "<Orthea's Persona>Orthea is a general. Orthea sends Mira to war.</Orthea's Persona>",
  '<UserPersona>Mira is a soldier with a scar.</UserPersona>',
  '<Scenario>Mira stands before Orthea in the war tent.</Scenario>',
  '<Example dialogs>Orthea: "Go."</Example dialogs>',
  'The Iron Pass is the only road north.',
  'Kestrel is Orthea’s spymaster.',
].join('\n');
const body = { model: 'jar-bridge-capture', stream: false, messages: [
  { role: 'system', content: system },
  { role: 'assistant', content: 'Orthea looks up from the map. "You came, Mira."' },
  { role: 'user', content: 'I salute.' },
] };

function fakeApi() {
  const files = new Map<string, string>(), user = new Map<string, string>(), secrets = new Map<string, string>();
  let n = 0;
  return {
    files, user,
    storage: { read: async (p: string) => { if (!files.has(p)) throw new Error('missing'); return files.get(p)!; }, write: async (p: string, d: string) => { files.set(p, d); } },
    userStorage: { read: async (p: string, u?: string) => { const v = user.get(`${u}:${p}`); if (v === undefined) throw new Error('missing'); return v; }, write: async (p: string, d: string, u?: string) => { user.set(`${u}:${p}`, d); }, delete: async (p: string, u?: string) => { user.delete(`${u}:${p}`); } },
    enclave: { get: async (k: string, u?: string) => secrets.get(`${u}:${k}`) ?? null, put: async (k: string, v: string, u?: string) => { secrets.set(`${u}:${k}`, v); }, delete: async () => true, has: async () => false, list: async () => [] },
    uuid: { v4: async () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, v7: async () => '' },
  };
}

describe('reading the captured prompt', () => {
  test('splits the card parts from the lorebook text', () => {
    const capture = parseCapturedPrompt(body, 1000);
    expect(capture.name).toBe('Orthea');
    expect(capture.description).toBe('Orthea is a general. Orthea sends Mira to war.');
    expect(capture.scenario).toBe('Mira stands before Orthea in the war tent.');
    expect(capture.examples).toBe('Orthea: "Go."');
    expect(capture.firstMessage).toBe('Orthea looks up from the map. "You came, Mira."');
    expect(capture.lorebookText).toBe('The Iron Pass is the only road north.\nKestrel is Orthea’s spymaster.');
    expect(JSON.stringify(capture)).not.toContain('scar');
    expect(JSON.stringify(capture)).not.toContain('I salute');
  });
  test('refuses requests that are not a JanitorAI character chat', () => {
    expect(() => parseCapturedPrompt({ messages: [{ role: 'user', content: 'hi' }] })).toThrow('no JanitorAI character definition');
    expect(() => parseCapturedPrompt({})).toThrow('no chat messages');
  });
  test('puts {{char}} and {{user}} back on whole words only', () => {
    expect(restoreMacros('Orthea sends Mira; Miranda stays. {{char}} too', 'Orthea', 'Mira')).toBe('{{char}} sends {{user}}; Miranda stays. {{char}} too');
    expect(restoreMacros('Ann and Anna', 'Anna', 'Ann')).toBe('{{user}} and {{char}}');
  });
  test('builds a card, with the rebuilt lorebook embedded', () => {
    const capture = parseCapturedPrompt(body, 1000);
    const plain = toProxyCard(capture, 'Mira');
    expect(plain.recordId).toBe('proxy-1000');
    expect(plain.card.data.description).toBe('{{char}} is a general. {{char}} sends {{user}} to war.');
    expect(plain.card.data.first_mes).toBe('{{char}} looks up from the map. "You came, {{user}}."');
    expect(plain.card.data.character_book).toBeUndefined();
    const withBook = toProxyCard(capture, '', [{ key: ['Iron Pass'], keysecondary: [], comment: 'Iron Pass', content: 'The Iron Pass is the only road north.', constant: false, order: 100 }]);
    const book = withBook.card.data.character_book as { entries: { keys: string[]; content: string; enabled: boolean }[] };
    expect(book.entries).toHaveLength(1);
    expect(book.entries[0]).toMatchObject({ keys: ['Iron Pass'], content: 'The Iron Pass is the only road north.', enabled: true });
    expect(lorebookPrompt(capture)[1].content).toContain('Kestrel');
  });
});

describe('answering JanitorAI', () => {
  test('CORS is only for janitorai.com', () => {
    expect(corsHeaders({ origin: 'https://janitorai.com', 'access-control-request-headers': 'Authorization, X-Thing' })).toMatchObject({
      'access-control-allow-origin': 'https://janitorai.com', 'access-control-allow-headers': 'authorization, content-type, x-thing', 'access-control-allow-private-network': 'true',
    });
    expect(corsHeaders({ origin: 'https://evil.example' })).toEqual({});
  });
  test('replies in OpenAI format, streamed or not', () => {
    const plain = JSON.parse(chatReply('Hi', false, {}, 'x', 0).body!);
    expect(plain.choices[0].message).toEqual({ role: 'assistant', content: 'Hi' });
    const streamed = chatReply('Hi', true, {}, 'x', 0);
    expect(streamed.headers!['content-type']).toContain('text/event-stream');
    expect(streamed.body!.trim().endsWith('data: [DONE]')).toBe(true);
    expect(JSON.parse(streamed.body!.split('\n\n')[0].slice(6)).choices[0].delta.content).toBe('Hi');
  });
});

describe('per-user capture', () => {
  const request = (key: string, payload: unknown = body) => ({ method: 'POST', path: '/v1/chat/completions', query: {}, headers: { authorization: `Bearer ${key}`, origin: 'https://janitorai.com' }, body: JSON.stringify(payload) });
  const text = (response: { body?: string }) => JSON.parse(response.body!).choices?.[0]?.message?.content ?? JSON.parse(response.body!).error?.message;

  test('accepts a capture only with the right key and only after Start capture', async () => {
    let now = 10_000;
    const api = fakeApi();
    const proxy = createProxyCapture(api as never, { now: () => now });
    const status = await proxy.status('alice', '/spindle-hooks/jar_bridge');
    expect(status.path).toBe('/spindle-hooks/jar_bridge/v1/chat/completions');
    expect(status.key).toMatch(/^jarb_[0-9a-f]{64}$/);
    expect([...api.files.values()].join()).not.toContain(status.key!);

    const wrong = await proxy.handle(request('jarb_' + '0'.repeat(64)));
    expect(wrong.status).toBe(401);
    expect(text(await proxy.handle(request(status.key!)))).toContain('not waiting');
    expect(await proxy.load('alice')).toBeUndefined();

    await proxy.start('alice', '/spindle-hooks/jar_bridge');
    const ok = await proxy.handle(request(status.key!));
    expect(ok.headers!['access-control-allow-origin']).toBe('https://janitorai.com');
    expect(text(ok)).toContain('captured Orthea');
    expect((await proxy.load('alice'))?.name).toBe('Orthea');
    expect((await proxy.status('alice', '/x')).armedUntil).toBeUndefined();

    // Start capture expires after 15 minutes.
    await proxy.start('alice', '/x'); now += 16 * 60_000;
    expect(text(await proxy.handle(request(status.key!)))).toContain('not waiting');
  });

  test('a new key replaces the old one; users never see each other’s captures', async () => {
    const api = fakeApi();
    const proxy = createProxyCapture(api as never);
    const alice = (await proxy.status('alice', '/x')).key!;
    const bob = (await proxy.status('bob', '/x')).key!;
    expect(alice).not.toBe(bob);
    const next = (await proxy.newKey('alice', '/x')).key!;
    expect(next).not.toBe(alice);
    await proxy.start('alice', '/x'); await proxy.start('bob', '/x');
    expect((await proxy.handle(request(alice))).status).toBe(401);
    await proxy.handle(request(bob));
    expect((await proxy.load('bob'))?.name).toBe('Orthea');
    expect(await proxy.load('alice')).toBeUndefined();
  });

  test('preflight, models list and unknown paths', async () => {
    const proxy = createProxyCapture(fakeApi() as never);
    const preflight = await proxy.handle({ method: 'OPTIONS', path: '/v1/chat/completions', query: {}, headers: { origin: 'https://janitorai.com' }, body: '' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers!['access-control-allow-methods']).toContain('POST');
    const models = await proxy.handle({ method: 'GET', path: '/v1/models', query: {}, headers: {}, body: '' });
    expect(JSON.parse(models.body!).data[0].id).toBe('jar-bridge-capture');
    expect((await proxy.handle({ method: 'POST', path: '/other', query: {}, headers: {}, body: '{}' })).status).toBe(404);
  });
});
