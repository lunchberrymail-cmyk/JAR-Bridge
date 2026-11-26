import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { createJarClient } from './client';
import type { ScriptCharacters, ScriptEditorResult, ScriptTestResult } from './jar-adapter';
import { requestPermissions } from './permissions';

type Client = ReturnType<typeof createJarClient>;
export interface ScriptEditorOptions {
  client: Client;
  /** Script requests share the importer's single request slot. */
  onBusy: (busy: boolean) => void;
}

const EXAMPLE = `// Runs before each reply. Add text to the character's personality or scenario.
// context.chat.last_message is what the user just sent.
const last = (context.chat.last_message || '').toLowerCase();

if (last.includes('rain')) {
  context.character.scenario += '\\n\\nIt is raining heavily outside.';
}

if (context.chat.message_count > 20) {
  context.character.personality += ' {{char}} now trusts {{user}} completely.';
}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; }
function button(text: string, click: () => void, cls = 'jar-button') { const node = el('button', cls, text); node.type = 'button'; node.addEventListener('click', click); return node; }
function isAbort(error: unknown) { return error instanceof Error && error.name === 'AbortError'; }

/** Write or paste a JanitorAI-style script for any character in the library. */
export function createScriptEditor(ctx: Pick<SpindleFrontendContext, 'permissions'>, options: ScriptEditorOptions) {
  let busy = false, outerBusy = false, disposed = false, loadedOnce = false;
  let character: ScriptEditorResult | undefined, editingId: string | undefined;
  const root = el('div', 'jar-scripts-editor');
  const intro = el('p', 'jar-help', 'Add a JanitorAI-style script to any character. Before each reply it can add text to the character’s personality (description) and scenario, for example based on what you just wrote. Scripts run in a sandbox with no internet, files or access to the rest of Lumiverse.');

  const findRow = el('div', 'jar-connect');
  const searchField = el('label', 'jar-field'); const search = el('input', 'jar-input'); search.type = 'search'; search.placeholder = 'Character name'; search.autocomplete = 'off';
  searchField.append(el('span', 'jar-label', 'Character'), search);
  const find = button('Find', () => { void findCharacters(); }, 'jar-button jar-primary');
  findRow.append(searchField, find);
  search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void findCharacters(); } });
  const results = el('div', 'jar-list'); results.setAttribute('aria-label', 'Characters');

  const chosen = el('section', 'jar-panel'); chosen.hidden = true;
  const chosenHead = el('div', 'jar-list-heading'); const chosenName = el('h2'); chosenName.tabIndex = -1;
  const change = button('Choose another character', () => { character = undefined; editingId = undefined; results.hidden = false; render(); search.focus({ preventScroll: true }); }, 'jar-link');
  chosenHead.append(chosenName, change);
  const scriptList = el('div', 'jar-list'); scriptList.setAttribute('aria-label', 'Scripts on this character');
  const noScripts = el('p', 'jar-help', 'No scripts on this character yet. Write one below, or paste one you copied.');

  const editorHeading = el('h3', '', 'New script');
  const titleField = el('label', 'jar-field'); const title = el('input', 'jar-input'); title.maxLength = 200; title.placeholder = 'My script'; title.autocomplete = 'off';
  titleField.append(el('span', 'jar-label', 'Title'), title);
  const codeField = el('label', 'jar-field'); const code = el('textarea', 'jar-input jar-code'); code.rows = 14; code.spellcheck = false; code.placeholder = 'context.character.scenario += "…";';
  codeField.append(el('span', 'jar-label', 'Script (JavaScript)'), code);
  const example = button('Insert example', () => { if (!code.value.trim() || globalThis.confirm?.('Replace the script with the example?') !== false) { code.value = EXAMPLE; if (!title.value.trim()) title.value = 'Rain and trust'; render(); } }, 'jar-link');
  const fresh = button('New script', () => { editingId = undefined; title.value = ''; code.value = ''; testOutput.hidden = true; render(); title.focus({ preventScroll: true }); }, 'jar-link');
  const save = button('Save script', () => { void saveScript(); }, 'jar-button jar-primary');
  const editorRow = el('div', 'jar-actions'); editorRow.append(example, fresh, save);

  const testField = el('label', 'jar-field'); const testMessage = el('input', 'jar-input'); testMessage.placeholder = 'Something you might write, e.g. “Look, it’s starting to rain.”'; testMessage.maxLength = 4000;
  testField.append(el('span', 'jar-label', 'Test with this message (optional)'), testMessage);
  const test = button('Test script', () => { void testScript(); });
  const testOutput = el('pre', 'jar-code jar-test-output'); testOutput.hidden = true;
  const history = button('Let scripts read the last 20 messages', () => { void allowHistory(); }, 'jar-link');
  const status = el('p', 'jar-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  chosen.append(chosenHead, scriptList, noScripts, editorHeading, titleField, codeField, editorRow, testField, test, testOutput, history);
  root.append(intro, findRow, results, chosen, status,
    el('p', 'jar-help jar-guide-note', 'Scripts work like JanitorAI’s advanced scripts: they read context.chat and context.character and add to context.character.personality and context.character.scenario. Changes last for one reply only. Remove a character’s last script to put its card back as it was.'));
  code.addEventListener('input', render); title.addEventListener('input', render);

  function message(text: string, tone = '') { if (disposed) return; status.textContent = text; status.dataset.tone = tone; status.hidden = !text; }
  function render() {
    if (disposed) return;
    const locked = busy || outerBusy;
    for (const node of [search, find, change, title, code, example, fresh, testMessage, history]) node.disabled = locked;
    save.disabled = locked || !character || !code.value.trim(); test.disabled = locked || !character || !code.value.trim();
    save.textContent = editingId ? 'Save changes' : 'Add script';
    chosen.hidden = !character; findRow.hidden = !!character; results.hidden = !!character;
    if (character) {
      chosenName.textContent = character.name;
      editorHeading.textContent = editingId ? 'Edit script' : 'New script';
      noScripts.hidden = character.scripts.length > 0;
      scriptList.replaceChildren(...character.scripts.map(script => {
        const row = el('div', 'jar-list-item');
        const name = el('span', '', script.title + (script.id === editingId ? ' (editing)' : ''));
        const edit = button('Edit', () => { editingId = script.id; title.value = script.title; code.value = script.source; testOutput.hidden = true; render(); code.focus({ preventScroll: true }); }, 'jar-link');
        const remove = button('Remove', () => { if (globalThis.confirm?.(`Remove “${script.title}” from ${character?.name}?`) !== false) void removeScript(script.id); }, 'jar-link');
        edit.disabled = locked; remove.disabled = locked;
        row.append(name, edit, remove); return row;
      }));
    }
    root.setAttribute('aria-busy', String(busy));
  }
  async function guard<T>(text: string, work: () => Promise<T>): Promise<T | undefined> {
    if (disposed || busy || outerBusy) return undefined;
    busy = true; options.onBusy(true); render(); message(text);
    try { return await work(); }
    catch (error) { if (!isAbort(error) && !disposed) message(error instanceof Error ? error.message : 'The bridge did not answer.', 'error'); return undefined; }
    finally { if (!disposed) { busy = false; options.onBusy(false); render(); } }
  }
  async function characters(): Promise<boolean> {
    const granted = await ctx.permissions.getGranted();
    if (disposed) return false;
    if (granted.includes('characters')) return true;
    return (await requestPermissions(ctx, ['characters'], 'Read your characters and add the scripts you choose to them.')).includes('characters');
  }
  async function findCharacters() {
    if (!await characters()) { message('Allow Characters to add scripts to your characters.', 'warning'); return; }
    const found = await guard('Looking for characters…', () => options.client.request('script-characters', '', undefined, undefined, undefined, { search: search.value.trim() }) as Promise<ScriptCharacters>);
    if (!found || disposed) return;
    message(found.characters.length ? '' : 'No character with that name. Check the spelling, or leave the box empty to see all.', found.characters.length ? '' : 'warning');
    results.replaceChildren(...found.characters.map(item => button(item.name, () => { void open(item.id); }, 'jar-list-item')));
  }
  async function open(characterId: string) {
    const view = await guard('Opening…', () => options.client.request('script-list', '', undefined, undefined, undefined, { characterId }) as Promise<ScriptEditorResult>);
    if (!view || disposed) return;
    character = view; editingId = undefined; title.value = ''; code.value = ''; testOutput.hidden = true; message(''); render();
    chosenName.focus({ preventScroll: true });
  }
  async function saveScript() {
    if (!character) return;
    const characterId = character.characterId;
    const view = await guard('Saving…', () => options.client.request('script-save', '', undefined, undefined, undefined, { characterId, script: { ...(editingId ? { id: editingId } : {}), title: title.value, source: code.value } }) as Promise<ScriptEditorResult>);
    if (!view || disposed) return;
    const wasNew = !editingId;
    character = view;
    if (wasNew) editingId = view.scripts[view.scripts.length - 1]?.id;
    message(`Saved. ${view.name} runs this script before each reply from now on.`, 'success'); render();
  }
  async function removeScript(scriptId: string) {
    if (!character) return;
    const characterId = character.characterId;
    const view = await guard('Removing…', () => options.client.request('script-remove', '', undefined, undefined, undefined, { characterId, scriptId }) as Promise<ScriptEditorResult>);
    if (!view || disposed) return;
    character = view; if (editingId === scriptId) { editingId = undefined; title.value = ''; code.value = ''; }
    message(view.scripts.length ? 'Script removed.' : `Script removed. ${view.name}’s card is back to how it was.`, 'success'); render();
  }
  async function testScript() {
    if (!character) return;
    const characterId = character.characterId;
    const result = await guard('Testing…', () => options.client.request('script-test', '', undefined, undefined, undefined, { characterId, script: { title: title.value || 'My script', source: code.value }, lastMessage: testMessage.value }) as Promise<ScriptTestResult>);
    if (!result || disposed) return;
    const parts: string[] = [];
    if (result.errors.length) parts.push(`Problem: ${result.errors.join('\n')}`);
    parts.push(`Added to personality:\n${result.personality.trim() || '(nothing)'}`, `Added to scenario:\n${result.scenario.trim() || '(nothing)'}`);
    testOutput.textContent = parts.join('\n\n'); testOutput.hidden = false;
    message(result.errors.length ? 'The script stopped with a problem.' : 'Test finished. Nothing was saved.', result.errors.length ? 'warning' : 'success');
  }
  async function allowHistory() {
    const granted = await requestPermissions(ctx, ['chat_mutation'], 'Let scripts read the last 20 messages of the chat, as JanitorAI scripts can. The bridge only reads them.');
    if (!disposed) message(granted.includes('chat_mutation') ? 'Scripts can now read the last 20 messages.' : 'Not allowed. Scripts still see your latest message.', granted.includes('chat_mutation') ? 'success' : 'warning');
  }

  render();
  return {
    root,
    /** The Card scripts tab was opened. */
    activate() { if (!loadedOnce) { loadedOnce = true; void findCharacters(); } },
    setBusy(value: boolean) { outerBusy = value && !busy; render(); },
    destroy() { disposed = true; root.remove(); },
  };
}
