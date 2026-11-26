import type { SpindleAPI } from 'lumiverse-spindle-types';
import { object, type ScriptCharacters, type ScriptEditorResult, type ScriptTestResult } from './jar-adapter';
import { runScripts } from './script-runner';
import type { createScriptHost } from './script-host';
import { hasScriptMacro, MAX_SCRIPT_SOURCE, MAX_SCRIPTS, withoutScriptMacros, withScriptMacro, type JanitorScript } from './script-source';

/**
 * Scripts the user writes or pastes for any character in their library, not only
 * ones imported from JanitorAI. They run exactly like imported scripts: in the
 * sandbox, through the jarScripts macro the bridge adds to the card.
 */

type Api = Pick<SpindleAPI, 'characters' | 'uuid'>;
type Host = Pick<ReturnType<typeof createScriptHost>, 'load' | 'save' | 'remove'>;
const entityId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_TITLE = 200;
const MAX_LIST = 50;

export interface ScriptInput { id?: unknown; title?: unknown; source?: unknown }

function cleanInput(value: unknown): { id?: string; title: string; source: string } {
  const input = object(value);
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, MAX_TITLE) : '';
  const source = typeof input.source === 'string' ? input.source.replace(/\r\n/g, '\n') : '';
  if (!source.trim()) throw new Error('Paste or write the script first.');
  if (source.length > MAX_SCRIPT_SOURCE) throw new Error('This script is too long. Scripts can be up to 200,000 characters.');
  const id = typeof input.id === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(input.id) ? input.id : undefined;
  return { ...(id ? { id } : {}), title: title || 'My script', source };
}

export function createMyScripts(api: Api, host: Host, run: typeof runScripts = runScripts) {
  async function character(characterId: unknown, userId: string) {
    if (typeof characterId !== 'string' || !entityId.test(characterId)) throw new Error('Choose a character first.');
    const found = await api.characters.get(characterId, userId);
    if (!found || found.id !== characterId) throw new Error('This character is no longer in your library.');
    return found;
  }
  async function view(characterId: string, name: string): Promise<ScriptEditorResult> {
    const stored = await host.load(characterId);
    return { characterId, name, scripts: (stored?.scripts ?? []).map(({ id, title, source }) => ({ id, title, source })) };
  }

  return {
    /** Characters to choose from, by name. */
    async characters(search: unknown, userId: string): Promise<ScriptCharacters> {
      const query = typeof search === 'string' ? search.trim().slice(0, 200) : '';
      const page = await api.characters.list({ limit: 200, ...(query ? { search: query } : {}), userId });
      const needle = query.toLowerCase();
      const characters = page.data
        .filter(item => typeof item.id === 'string' && entityId.test(item.id) && (!needle || String(item.name ?? '').toLowerCase().includes(needle)))
        .slice(0, MAX_LIST).map(item => ({ id: item.id, name: String(item.name ?? 'Unnamed').slice(0, 200) }));
      return { characters };
    },

    async list(characterId: unknown, userId: string): Promise<ScriptEditorResult> {
      const found = await character(characterId, userId);
      return view(found.id, found.name);
    },

    /** Add a script, or replace the one with the same ID, and make sure the card runs it. */
    async save(characterId: unknown, value: unknown, userId: string): Promise<ScriptEditorResult> {
      const found = await character(characterId, userId);
      const input = cleanInput(value);
      const scripts: JanitorScript[] = [...(await host.load(found.id))?.scripts ?? []];
      const index = input.id ? scripts.findIndex(script => script.id === input.id) : -1;
      if (index >= 0) scripts[index] = { id: scripts[index].id, title: input.title, source: input.source };
      else {
        if (scripts.length >= MAX_SCRIPTS) throw new Error(`A character can have up to ${MAX_SCRIPTS} scripts.`);
        scripts.push({ id: `my-${await api.uuid.v4()}`, title: input.title, source: input.source });
      }
      await host.save(found.id, found.name, scripts);
      if (!hasScriptMacro(found.description) || !hasScriptMacro(found.scenario)) {
        const updated = await api.characters.update(found.id, {
          description: withScriptMacro(found.description || '', 'personality', found.id),
          scenario: withScriptMacro(found.scenario || '', 'scenario', found.id),
        }, userId);
        if (!hasScriptMacro(updated?.description)) throw new Error('Lumiverse did not confirm the change. Check the character’s description before retrying.');
      }
      return view(found.id, found.name);
    },

    /** Remove one script. With none left, the card goes back to how it was. */
    async remove(characterId: unknown, scriptId: unknown, userId: string): Promise<ScriptEditorResult> {
      const found = await character(characterId, userId);
      const scripts = ((await host.load(found.id))?.scripts ?? []).filter(script => script.id !== scriptId);
      if (scripts.length) await host.save(found.id, found.name, scripts);
      else {
        await host.remove(found.id);
        if (hasScriptMacro(found.description) || hasScriptMacro(found.scenario)) {
          await api.characters.update(found.id, { description: withoutScriptMacros(found.description || ''), scenario: withoutScriptMacros(found.scenario || '') }, userId);
        }
      }
      return view(found.id, found.name);
    },

    /** Run one script against the card, as if the user had just sent a message. Nothing is saved. */
    async test(characterId: unknown, value: unknown, lastMessage: unknown, userId: string): Promise<ScriptTestResult> {
      const found = await character(characterId, userId);
      const input = cleanInput(value);
      const message = typeof lastMessage === 'string' ? lastMessage.slice(0, 4000) : '';
      const result = await run([{ id: 'test', title: input.title, source: input.source }], {
        name: found.name, userName: 'User', personality: withoutScriptMacros(found.description || ''), scenario: withoutScriptMacros(found.scenario || ''),
        exampleDialogs: typeof found.mes_example === 'string' ? found.mes_example : '', lastMessage: message, messageCount: message ? 1 : 0,
        lastMessages: message ? [{ message, is_bot: false, is_user: true, name: 'User', role: 'user' }] : [],
      });
      return { personality: result.personality, scenario: result.scenario, errors: result.errors.map(error => error.message) };
    },
  };
}
