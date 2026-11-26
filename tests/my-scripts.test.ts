import { describe, expect, test } from 'bun:test';
import { createMyScripts } from '../src/my-scripts';
import { runScripts } from '../src/script-runner';
import { hasScriptMacro } from '../src/script-source';
import type { JanitorScript } from '../src/script-source';

function setup() {
  const characters = new Map<string, Record<string, unknown>>([
    ['char-1', { id: 'char-1', name: 'Orthea', description: 'A general.', scenario: 'A war tent.', mes_example: '' }],
    ['char-2', { id: 'char-2', name: 'Niklaus', description: 'A pig.', scenario: '', mes_example: '' }],
  ]);
  const stored = new Map<string, { name: string; scripts: JanitorScript[] }>();
  let n = 0;
  const api = {
    characters: {
      get: async (id: string) => characters.get(id) ?? null,
      list: async () => ({ data: [...characters.values()], total: characters.size }),
      update: async (id: string, patch: Record<string, unknown>) => { const next = { ...characters.get(id)!, ...patch }; characters.set(id, next); return next; },
    },
    uuid: { v4: async () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, v7: async () => '' },
  };
  const host = {
    load: async (id: string) => stored.has(id) ? { schemaVersion: 1 as const, ...stored.get(id)! } : undefined,
    save: async (id: string, name: string, scripts: JanitorScript[]) => { stored.set(id, { name, scripts }); },
    remove: async (id: string) => { stored.delete(id); },
  };
  return { characters, stored, mine: createMyScripts(api as never, host as never, runScripts) };
}

describe('scripts the user adds to a card', () => {
  test('finds characters by name', async () => {
    const { mine } = setup();
    expect((await mine.characters('nik', 'u')).characters).toEqual([{ id: 'char-2', name: 'Niklaus' }]);
    expect((await mine.characters('', 'u')).characters).toHaveLength(2);
  });

  test('adding the first script adds the macros; removing the last puts the card back', async () => {
    const { mine, characters, stored } = setup();
    const view = await mine.save('char-1', { title: 'Rain', source: "context.character.scenario += ' It rains.';" }, 'u');
    expect(view.scripts).toHaveLength(1);
    expect(view.scripts[0].id).toMatch(/^my-/);
    expect(hasScriptMacro(characters.get('char-1')!.description)).toBe(true);
    expect(hasScriptMacro(characters.get('char-1')!.scenario)).toBe(true);
    expect(stored.get('char-1')?.name).toBe('Orthea');

    const edited = await mine.save('char-1', { id: view.scripts[0].id, title: 'Rain 2', source: "context.character.scenario += ' Storm.';" }, 'u');
    expect(edited.scripts.map(script => script.title)).toEqual(['Rain 2']);
    const second = await mine.save('char-1', { title: 'Two', source: 'context.character.personality += "!";' }, 'u');
    expect(second.scripts).toHaveLength(2);

    await mine.remove('char-1', second.scripts[1].id, 'u');
    expect(hasScriptMacro(characters.get('char-1')!.description)).toBe(true);
    const last = await mine.remove('char-1', second.scripts[0].id, 'u');
    expect(last.scripts).toEqual([]);
    expect(characters.get('char-1')!.description).toBe('A general.');
    expect(characters.get('char-1')!.scenario).toBe('A war tent.');
    expect(stored.has('char-1')).toBe(false);
  });

  test('refuses empty scripts and unknown characters', async () => {
    const { mine } = setup();
    await expect(mine.save('char-1', { title: 'x', source: '   ' }, 'u')).rejects.toThrow('Paste or write');
    await expect(mine.list('missing', 'u')).rejects.toThrow('no longer in your library');
    await expect(mine.list('../etc', 'u')).rejects.toThrow('Choose a character');
  });

  test('a test run shows what the script adds, without saving', async () => {
    const { mine, stored } = setup();
    const result = await mine.test('char-1', { title: 'Rain', source: "if (context.chat.last_message.includes('rain')) context.character.scenario += ' It rains.';" }, 'Look, rain!', 'u');
    expect(result).toEqual({ personality: '', scenario: ' It rains.', errors: [] });
    const broken = await mine.test('char-1', { title: 'Bad', source: 'throw new Error("oops")' }, '', 'u');
    expect(broken.errors.join()).toContain('oops');
    expect(stored.size).toBe(0);
  });
});
