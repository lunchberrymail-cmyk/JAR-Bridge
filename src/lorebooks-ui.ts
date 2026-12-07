import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { createJarClient } from './client';
import { requestPermissions } from './permissions';
import { importNativeLorebook, ImportError, type ImportedCharacter, type ImportedLorebook } from './import-flow';
import type { JarScriptsResult } from './jar-adapter';
import { defaultLoreTrigger, loreTriggerSources, MAX_TRIGGER_TEXT, nativeLorebook, type JarLoreTrigger, type JarLorebook, type JarLorebookAction, type JarLorebooksResult } from './lorebook-adapter';

type Client = ReturnType<typeof createJarClient>;
type Action = 'capture' | 'rebuild' | 'rebuild-lumiverse' | 'extract';
type TriggerSource = typeof loreTriggerSources[number];
const sourceLabels: Record<TriggerSource, string> = {
  card: 'Character card', siteDescription: 'Card description on JanitorAI', scenario: 'Scenario', greetings: 'First message(s)',
  lorebookNames: 'Lorebook names', savedDefault: 'JAR’s saved default trigger text',
};
export interface LumiverseConnection { id: string; name: string; model: string; active: boolean }

export interface LorebookOptions {
  client: Client;
  getBaseUrl: () => string;
  /** Lorebook work shares the importer's single JAR request slot. */
  onBusy: (busy: boolean) => void;
  pollMs?: number;
  /** The user's AI connections, for Rebuild with Lumiverse's AI. The active one comes preselected. */
  listConnections?: () => Promise<LumiverseConnection[]>;
  /** A capture for a hidden-definition character finished; the card can be read again. */
  onHiddenCardCaptured?: (recordId: string) => void;
  /** Import the previewed card when it can be; the importer then calls setCharacter. */
  importCard?: () => boolean;
  canImportCard?: () => boolean;
}

const POLL_MS = 5000;
const WAIT_LIMIT_MS = 10 * 60_000;
const MAX_PREVIEW_ENTRIES = 200;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; }
function button(text: string, click: () => void, cls = 'jar-button') { const node = el('button', cls, text); node.type = 'button'; node.addEventListener('click', click); return node; }
function option(text: string, value: string) { const node = el('option', '', text); node.value = value; return node; }
/** Card names can carry stray spaces; messages show them collapsed. Only the display is changed. */
function tidyName(name: string) { return name.replace(/\s+/g, ' ').trim() || name; }
function isAbort(error: unknown) { return error instanceof Error && error.name === 'AbortError'; }
function keys(value: unknown): string[] { return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []; }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const confirmText: Record<Action, string> = {
  capture: 'JAR will open its signed-in JanitorAI browser, create a temporary chat with this character, send probe messages to trigger its lorebook entries, then delete the chat. Entries only appear when one of their keywords is in the trigger message, so add any words you expect to unlock more. Use a throwaway JanitorAI account for this, not your main one. The creator chose to keep this lorebook closed.',
  rebuild: 'JAR will send the captured lorebook text and this character’s card to the extraction LLM set in JAR’s ⚙ Settings. This uses that service’s quota or credit. The LLM infers trigger keywords, so review them after import.',
  extract: 'JAR Bridge will send this character’s public JanitorAI link (nothing else) to the rumotouchy extractor at extractor.rumotouchy.top, a third-party site not run by JAR or Lumiverse. It chats with the character using its own JanitorAI accounts and returns the lorebook entries it finds, closed books included, plus any script code JAR does not have. It usually takes 1–3 minutes and needs no JAR login or AI. Its keywords are guessed, so review them after import.',
  'rebuild-lumiverse': 'JAR Bridge will send the captured lorebook text and this character’s card to the Lumiverse AI connection you choose below, using the same instructions as JAR’s rebuild. This uses that connection’s quota or credit and can take a few minutes for a large lorebook. The AI infers trigger keywords, so review them after import.',
};

/** Explicit lorebook import, capture and rebuild for the previewed JAR character. */
export function createLorebooks(ctx: Pick<SpindleFrontendContext, 'permissions'>, options: LorebookOptions) {
  let recordId: string | undefined, data: JarLorebooksResult | undefined, character: ImportedCharacter | undefined;
  /** A character already in the library, chosen to attach books to when the card was not imported here. */
  let existing: ImportedCharacter | undefined, matches: ImportedCharacter[] = [], lookup = 0;
  const attachTarget = () => character || existing;
  /** The rebuilt book waits for the card the user chose to import with it. */
  let rebuiltAfterCard = false;
  let hiddenCard = false, busy = false, outerBusy = false, loading = false, waiting = false, stopWaiting = false, generation = 0, disposed = false, confirming: Action | undefined;
  const imported = new Map<string, ImportedLorebook>();
  /** Public books already tried automatically for the imported character; a failure is not retried on its own. */
  const autoTried = new Set<string>();
  const uncertain = new Set<string>();
  const abort = new AbortController();

  const root = el('section', 'jar-lorebooks'); root.hidden = true; root.setAttribute('aria-label', 'Lorebooks from JAR');
  const heading = el('h2', '', 'Lorebooks');
  const intro = el('p', 'jar-help', 'Lorebooks and scripts found for this character. Public lorebooks are imported and attached automatically when you import the character card, and scripts are turned on for it; you can also import lorebooks on their own.');
  // Rebuilt books are not attached automatically, so they get their own prompt above the list.
  const callout = el('div', 'jar-lorebook-callout'); callout.hidden = true; callout.setAttribute('role', 'group'); callout.setAttribute('aria-label', 'Rebuilt lorebook');
  const calloutText = el('p', '');
  const calloutButton = button('', () => { const book = pendingRebuilt(); if (book) void importBook(book, !!attachTarget()); }, 'jar-button jar-primary');
  const calloutWithCard = button('Import card and attach', () => { if (pendingRebuilt() && options.importCard?.()) { rebuiltAfterCard = true; render(); } }, 'jar-button');
  const calloutRow = el('div', 'jar-actions'); calloutRow.append(calloutButton, calloutWithCard);
  callout.append(calloutText, calloutRow);
  // Every lorebook and where it stands, shown beside the card name: closed books
  // are not part of the card, so they must be visible where the card is reviewed.
  const banner = el('div', 'jar-book-status'); banner.hidden = true; banner.setAttribute('role', 'status'); banner.setAttribute('aria-label', 'Lorebooks for this character');
  const bannerSummary = el('p', 'jar-book-status-summary');
  const bannerRows = el('ul', '');
  const bannerGo = button('Lorebook details ↓', () => { root.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); (pendingRebuilt() ? calloutButton : captureButton).focus?.({ preventScroll: true }); }, 'jar-link');
  banner.append(bannerSummary, bannerRows, bannerGo);
  /** The character each imported book was attached to, by book key. Importing and attaching are tracked apart. */
  const attachedTo = new Map<string, ImportedCharacter>();
  /** An imported book still to be attached to the current target, if any. */
  const needsAttach = (book: JarLorebook) => { const target = attachTarget(); return !!target && imported.has(bookKey(book)) && attachedTo.get(bookKey(book))?.id !== target.id; };
  /** Expanded books and entries, by key. */
  const openKeys = new Set<string>();
  // What a capture and rebuild can and cannot bring back, shown once JAR has captured anything.
  const notice = el('div', 'jar-lorebook-notice'); notice.hidden = true; notice.setAttribute('role', 'note'); notice.setAttribute('aria-label', 'About captured lorebooks');
  const noticeTitle = el('strong', ''); const noticeList = el('ul', '');
  const noticeRebuild = button('Rebuild with JAR’s LLM…', () => ask('rebuild'), 'jar-button');
  const noticeRebuildLumiverse = button('Rebuild with Lumiverse’s AI…', () => ask('rebuild-lumiverse'), 'jar-button jar-primary');
  const noticeActions = el('div', 'jar-actions'); noticeActions.append(noticeRebuildLumiverse, noticeRebuild);
  notice.append(noticeTitle, noticeList, noticeActions);
  // Lets books be attached to a character imported earlier, outside this session.
  const picker = el('div', 'jar-lorebook-picker'); picker.hidden = true; picker.setAttribute('role', 'group'); picker.setAttribute('aria-label', 'Attach lorebooks to a character');
  const pickerLabel = el('label', 'jar-field');
  const pickerSelect = el('select', 'jar-input');
  pickerSelect.addEventListener('change', () => { existing = matches.find(item => item.id === pickerSelect.value); render(); });
  pickerLabel.append(el('span', 'jar-help', 'Already have this character in Lumiverse? Attach lorebooks to it'), pickerSelect);
  const pickerSearch = el('input', 'jar-input'); pickerSearch.type = 'search'; pickerSearch.placeholder = 'Search your characters'; pickerSearch.setAttribute('aria-label', 'Search your characters');
  pickerSearch.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void findCharacters(pickerSearch.value); } });
  const pickerFind = button('Find', () => { void findCharacters(pickerSearch.value); });
  const pickerRow = el('div', 'jar-actions'); pickerRow.append(pickerSearch, pickerFind);
  picker.append(pickerLabel, pickerRow);
  // Vectorizing uses Lumiverse's own "Convert to vectorized" on each imported book.
  // Keywords keep working; embeddings add matching by meaning. The choice is remembered per browser.
  const VECTORIZE_KEY = 'jar_bridge:vectorize_lorebooks';
  const vectorizeLabel = el('label', 'jar-checkbox jar-lorebook-vectorize');
  const vectorize = el('input'); vectorize.type = 'checkbox';
  try { vectorize.checked = globalThis.localStorage?.getItem(VECTORIZE_KEY) === '1'; } catch { /* default off */ }
  const vectorizeHint = el('p', 'jar-help jar-lorebook-vectorize-hint'); vectorizeHint.hidden = true;
  vectorize.addEventListener('change', () => {
    try { globalThis.localStorage?.setItem(VECTORIZE_KEY, vectorize.checked ? '1' : '0'); } catch { /* this page only */ }
    void checkEmbeddings();
  });
  vectorizeLabel.append(vectorize, el('span', '', 'Vectorize imported lorebooks (keywords still work; Lumiverse’s embeddings also match entries by meaning)'));
  // JanitorAI scripts with public code run as they are before each reply, in a
  // sandbox with no network, files or Lumiverse access. The choice is remembered per browser.
  const SCRIPTS_KEY = 'jar_bridge:run_scripts';
  /** The character the scripts were turned on for in this panel, and whether that was tried automatically. */
  let scriptsFor: ImportedCharacter | undefined, scriptsTried = false;
  const scriptBox = el('div', 'jar-lorebook-scripts'); scriptBox.hidden = true; scriptBox.setAttribute('role', 'group'); scriptBox.setAttribute('aria-label', 'JanitorAI scripts');
  const scriptTitle = el('h3', '', 'Scripts');
  const scriptText = el('p', 'jar-help');
  const scriptsLabel = el('label', 'jar-checkbox');
  const scriptsOn = el('input'); scriptsOn.type = 'checkbox';
  try { scriptsOn.checked = globalThis.localStorage?.getItem(SCRIPTS_KEY) !== '0'; } catch { scriptsOn.checked = true; }
  scriptsOn.addEventListener('change', () => { try { globalThis.localStorage?.setItem(SCRIPTS_KEY, scriptsOn.checked ? '1' : '0'); } catch { /* this page only */ } render(); });
  scriptsLabel.append(scriptsOn, el('span', '', 'Run scripts when I import the character'));
  const scriptButton = button('', () => {
    const target = attachTarget();
    if (target && scriptsFor?.id === target.id) void stopScripts(target); else if (target) void startScripts(target);
  }, 'jar-button');
  const scriptRow = el('div', 'jar-actions jar-lorebook-actions'); scriptRow.append(scriptButton);
  // Some scripts look further back than the last two messages Lumiverse hands a macro.
  // Reading more needs Lumiverse's chat-message permission; the bridge only reads.
  const HISTORY_PERMISSION = 'chat_mutation';
  let historyAllowed: boolean | undefined;
  const historyText = el('p', 'jar-help jar-lorebook-history');
  const historyButton = button('Let scripts read the last 20 messages…', () => { void allowHistory(); }, 'jar-link');
  scriptBox.append(scriptTitle, scriptText, scriptsLabel, scriptRow, historyText, historyButton);
  async function checkHistory() {
    try { historyAllowed = (await ctx.permissions.getGranted()).includes(HISTORY_PERMISSION); } catch { historyAllowed = undefined; }
    if (!disposed) render();
  }
  async function allowHistory() {
    if (disposed) return;
    const granted = await requestPermissions(ctx, [HISTORY_PERMISSION], 'Lets JanitorAI scripts read the last 20 messages of the chat before each reply, as they do on JanitorAI. JAR Bridge only reads messages; it never changes or sends them.');
    if (disposed) return;
    historyAllowed = granted.includes(HISTORY_PERMISSION);
    message(historyAllowed ? 'Scripts now read the last 20 messages of the chat.' : 'Scripts keep reading only the last two messages.', historyAllowed ? 'success' : '');
    render();
  }
  const books = el('div', 'jar-lorebook-list');
  const closed = el('div', 'jar-lorebook-closed');
  const closedTitle = el('h3', '', 'Closed lorebook');
  const closedText = el('p', 'jar-help');
  const captureButton = button('Capture closed lorebook…', () => ask('capture'));
  const rebuildButton = button('Rebuild with JAR’s LLM…', () => ask('rebuild'));
  // Uses the connection the user chats with, for when JAR has no extraction LLM.
  const rebuildLumiverseButton = button('Rebuild with Lumiverse’s AI…', () => ask('rebuild-lumiverse'));
  // A third-party site that probes the character itself: no JAR capture or AI needed.
  const extractButton = button('Get from rumotouchy…', () => ask('extract'), 'jar-button jar-primary');
  const closedActions = el('div', 'jar-actions jar-lorebook-actions'); closedActions.append(extractButton, captureButton, rebuildLumiverseButton, rebuildButton);
  const confirm = el('div', 'jar-lorebook-confirm'); confirm.hidden = true; confirm.setAttribute('role', 'group'); confirm.setAttribute('aria-label', 'Confirm lorebook action');
  const confirmMessage = el('p', 'jar-help');
  // What JAR's trigger message contains: the user's words plus the chosen sources.
  const trigger = el('div', 'jar-lorebook-trigger');
  const wordsLabel = el('label', 'jar-field');
  const words = el('textarea', 'jar-input'); words.rows = 3; words.maxLength = MAX_TRIGGER_TEXT;
  words.placeholder = 'Names, places, factions or other words likely to trigger hidden entries';
  words.addEventListener('input', () => updateConfirm());
  const wordsHint = el('span', 'jar-help', 'Your words (optional), added to the trigger message');
  wordsLabel.append(wordsHint, words);
  const sources = el('details', 'jar-lorebook-sources'); sources.append(el('summary', '', 'Also include'));
  const sourceInputs = {} as Record<TriggerSource, HTMLInputElement>;
  for (const source of loreTriggerSources) {
    const label = el('label', 'jar-checkbox'); const input = el('input'); input.type = 'checkbox'; input.checked = defaultLoreTrigger[source];
    input.addEventListener('change', () => updateConfirm());
    label.append(input, el('span', '', sourceLabels[source])); sources.append(label); sourceInputs[source] = input;
  }
  trigger.append(wordsLabel, sources);
  // Which Lumiverse connection answers the rebuild. Hidden when none could be
  // listed; the backend then uses the default connection, then the first.
  const connectionField = el('label', 'jar-field jar-lorebook-connection'); connectionField.hidden = true;
  const connectionSelect = el('select', 'jar-input');
  connectionField.append(el('span', 'jar-label', 'AI connection'), connectionSelect);
  let chosenConnection: string | undefined, connectionLoad = 0;
  connectionSelect.addEventListener('change', () => { chosenConnection = connectionSelect.value || undefined; });
  async function loadConnections() {
    const load = ++connectionLoad;
    let list: LumiverseConnection[] = [];
    try { list = await options.listConnections?.() ?? []; } catch { list = []; }
    if (disposed || load !== connectionLoad) return;
    connectionSelect.replaceChildren(...list.map(connection => {
      const option = el('option', '', connection.model ? `${connection.name} · ${connection.model}` : connection.name); option.value = connection.id; return option;
    }));
    const pick = list.find(connection => connection.id === chosenConnection) ?? list.find(connection => connection.active) ?? list[0];
    if (pick) connectionSelect.value = pick.id;
    connectionField.hidden = confirming !== 'rebuild-lumiverse' || list.length === 0;
  }
  function connectionExtra() {
    const connectionId = connectionSelect.options.length > 0 ? connectionSelect.value : '';
    return connectionId ? { connectionId } : undefined;
  }
  function triggerChoice(): JarLoreTrigger {
    const choice = { ...defaultLoreTrigger, customText: words.value.trim() };
    for (const source of loreTriggerSources) choice[source] = sourceInputs[source].checked;
    return choice;
  }
  function resetTrigger() { words.value = ''; for (const source of loreTriggerSources) sourceInputs[source].checked = defaultLoreTrigger[source]; }
  const confirmYes = button('', () => { const action = confirming; confirming = undefined; if (action) void run(action); }, 'jar-button jar-primary');
  const confirmNo = button('Cancel', () => { confirming = undefined; render(); });
  const confirmRow = el('div', 'jar-actions'); confirmRow.append(confirmNo, confirmYes); confirm.append(confirmMessage, trigger, connectionField, confirmRow);
  closed.append(closedTitle, closedText, closedActions, confirm);
  const waitRow = el('div', 'jar-lorebook-wait'); waitRow.hidden = true;
  const waitText = el('span', 'jar-help');
  const stop = button('Stop waiting', () => { stopWaiting = true; options.client.cancel(); }, 'jar-link');
  waitRow.append(waitText, stop);
  const status = el('p', 'jar-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const refresh = button('Check JAR for lorebooks', () => { void load(); }, 'jar-link');
  root.append(heading, intro, refresh, picker, vectorizeLabel, vectorizeHint, notice, callout, books, scriptBox, closed, waitRow, status);
  function how(book: JarLorebook) { return book.key.startsWith('rebuilt:rumotouchy:') ? 'recovered by the rumotouchy extractor' : 'rebuilt from the closed lorebook'; }
  function pendingRebuilt() { return data?.books.find(book => book.kind === 'rebuilt' && !uncertain.has(bookKey(book)) && (!imported.has(bookKey(book)) || needsAttach(book))); }

  function message(text: string, tone = '') { if (disposed) return; status.textContent = text; status.dataset.tone = tone; status.hidden = !text; }
  function setBusy(value: boolean) { busy = value; options.onBusy(value); render(); }
  function bookKey(book: JarLorebook) { return `${recordId}\0${book.key}`; }

  function render() {
    if (disposed) return;
    const locked = busy || outerBusy || loading;
    refresh.disabled = locked; refresh.hidden = !!data;
    const pending = pendingRebuilt();
    callout.hidden = !pending;
    if (pending) {
      const target = attachTarget();
      calloutText.textContent = needsAttach(pending) ? `${pending.title} is in your World Info but not attached to ${target!.name}.`
        : target
        ? `${pending.title} was ${how(pending)}. It is not attached automatically because its keywords were ${pending.key.startsWith('rebuilt:rumotouchy:') ? 'guessed' : 'inferred by an LLM'}; review it below, then add it to ${target.name}.`
        : `${pending.title} was ${how(pending)}. Import the character card, or choose the character you already have above, to attach it. You can also import it on its own.`;
      calloutButton.textContent = needsAttach(pending) ? `Attach to ${target!.name}` : target ? `Import and attach to ${target.name}` : 'Import rebuilt lorebook';
    }
    calloutButton.disabled = locked;
    calloutWithCard.hidden = !!attachTarget() || !options.canImportCard?.(); calloutWithCard.disabled = locked;
    // Attaching to the card is the usual goal, so it leads when available.
    calloutWithCard.className = calloutWithCard.hidden ? 'jar-button' : 'jar-button jar-primary';
    calloutButton.className = calloutWithCard.hidden ? 'jar-button jar-primary' : 'jar-button';
    if (calloutRow.firstChild !== (calloutWithCard.hidden ? calloutButton : calloutWithCard)) calloutRow.prepend(calloutWithCard.hidden ? calloutButton : calloutWithCard);
    const scripts = data?.scripts || [];
    picker.hidden = !!character || !data || !(data.books.length || scripts.length);
    vectorizeLabel.hidden = !data || !data.books.length; vectorize.disabled = locked;
    if (vectorizeLabel.hidden) vectorizeHint.hidden = true;
    pickerSelect.replaceChildren(option('Do not attach (World Info only)', ''), ...matches.map(item => option(item.name, item.id)));
    pickerSelect.value = existing?.id || '';
    pickerSelect.disabled = pickerSearch.disabled = pickerFind.disabled = locked;
    renderNotice(locked);
    renderBanner();
    books.replaceChildren();
    for (const book of data?.books || []) books.append(renderBook(book, locked));
    renderScripts(locked);
    if (data && !data.books.length && !scripts.length) books.append(el('p', 'jar-help', data.closedTitles.length ? 'No lorebook is ready to import yet.' : 'JAR found no lorebooks for this character.'));
    heading.textContent = hiddenCard ? 'Hidden card and lorebooks' : 'Lorebooks';
    const showClosed = !!data && (hiddenCard || data.closedTitles.length > 0 || data.captured);
    closed.hidden = !showClosed;
    closedTitle.textContent = hiddenCard ? 'Hidden character definition' : 'Closed lorebook';
    if (data && showClosed && hiddenCard) {
      const lore = data.closedTitles.length ? ` The same capture collects its closed lorebooks (${data.closedTitles.join(', ')}) for rebuilding.` : '';
      closedText.textContent = !data.allowProxy
        ? 'The creator hides this character’s definition and does not allow proxies, so JAR cannot recover it. Use a downloaded card file instead.'
        : `The creator hides this character’s definition. JAR can recover it from a temporary chat.${lore} The recovered card is pieced together from the chat prompt, so review it before importing.`;
      captureButton.hidden = !data.allowProxy; captureButton.textContent = 'Capture hidden card with JAR…';
      rebuildButton.hidden = rebuildLumiverseButton.hidden = extractButton.hidden = true;
    } else if (data && showClosed) {
      const earlier = data.earlierRecordAt ? `Using the capture JAR saved with an earlier copy of this character (captured ${new Date(data.earlierRecordAt).toLocaleString()}). ` : '';
      const titles = `${data.closedTitles.length ? `JAR could not download: ${data.closedTitles.join(', ')}. ` : ''}${earlier}`;
      const rebuilt = data.books.some(book => book.kind === 'rebuilt');
      closedText.textContent = !data.allowProxy
        ? `${titles}This character’s creator does not allow proxies, so JAR cannot capture its closed lorebook.`
        : rebuilt ? `${titles}A rebuilt copy is listed above. You can capture or rebuild again if the lorebook changed.`
          : data.captured ? `${titles}JAR has captured the closed lorebook text. Rebuild it with your Lumiverse AI or JAR’s LLM to get entries with trigger keywords.`
            : `${titles}Get it from the rumotouchy extractor, or let JAR capture the text and rebuild it into entries with your Lumiverse AI or JAR’s LLM. Each step runs only when you confirm it.`;
      captureButton.hidden = !data.allowProxy; captureButton.textContent = data.captured ? 'Capture again…' : 'Capture closed lorebook…';
      extractButton.hidden = false;
      extractButton.textContent = data.books.some(book => book.key.startsWith('rebuilt:rumotouchy:')) ? 'Get again from rumotouchy…' : 'Get from rumotouchy…';
      rebuildButton.hidden = rebuildLumiverseButton.hidden = !data.captured;
      rebuildButton.textContent = rebuilt ? 'Rebuild again with JAR’s LLM…' : 'Rebuild with JAR’s LLM…';
      rebuildLumiverseButton.textContent = rebuilt ? 'Rebuild again with Lumiverse’s AI…' : 'Rebuild with Lumiverse’s AI…';
    }
    captureButton.disabled = rebuildButton.disabled = rebuildLumiverseButton.disabled = extractButton.disabled = locked || !!confirming;
    confirm.hidden = !confirming;
    if (confirming) { confirmMessage.textContent = (hiddenCard && confirming === 'capture' ? 'JAR also recovers the hidden character definition from this chat. ' : '') + confirmText[confirming]; confirmYes.textContent = confirming === 'capture' ? 'Yes, capture' : confirming === 'extract' ? 'Yes, send the link' : 'Yes, rebuild'; }
    trigger.hidden = confirming !== 'capture' && confirming !== 'extract';
    sources.hidden = confirming === 'extract';
    wordsHint.textContent = confirming === 'extract' ? 'Your words (optional), probed as extra keywords' : 'Your words (optional), added to the trigger message';
    if (confirming !== 'rebuild-lumiverse') connectionField.hidden = true;
    words.disabled = locked; for (const source of loreTriggerSources) sourceInputs[source].disabled = locked;
    updateConfirm(); confirmNo.disabled = locked;
    waitRow.hidden = !waiting; stop.disabled = !waiting;
    root.setAttribute('aria-busy', String(busy));
  }

  function renderScripts(locked: boolean) {
    const scripts = data?.scripts || [];
    scriptBox.hidden = !scripts.length || hiddenCard;
    if (scriptBox.hidden) return;
    const target = attachTarget(), running = !!target && scriptsFor?.id === target.id;
    const names = scripts.map(script => script.title).join(', ');
    const one = scripts.length === 1;
    scriptText.textContent = running
      ? `${names} run${one ? 's' : ''} before each reply of ${target!.name}, like on JanitorAI. Scripts can only add text to the description and scenario sent to the AI.`
      : `This character has ${one ? 'a JanitorAI script' : `${scripts.length} JanitorAI scripts`} (${names}). JAR Bridge can run ${one ? 'it' : 'them'} before each reply, like on JanitorAI, in a sandbox with no internet, files or Lumiverse access.`;
    scriptsLabel.hidden = !!target; scriptsOn.disabled = locked;
    scriptButton.hidden = !target;
    if (target) scriptButton.textContent = running ? `Stop running scripts on ${target.name}` : `Run scripts on ${target.name}`;
    scriptButton.className = running ? 'jar-button' : 'jar-button jar-primary';
    scriptButton.disabled = locked;
    historyText.hidden = historyAllowed === undefined;
    historyText.textContent = historyAllowed
      ? 'Scripts read the last 20 messages of the chat, like on JanitorAI.'
      : 'Scripts see your last message and the bot’s last reply. Some look further back, for example to tell who is in a scene. Allowing Lumiverse’s chat messages permission (chat_mutation) lets them read the last 20 messages; JAR Bridge only reads them.';
    historyButton.hidden = historyAllowed !== false; historyButton.disabled = locked;
  }

  async function startScripts(target: ImportedCharacter) {
    if (disposed || busy || outerBusy || !recordId) return;
    const token = ++generation;
    setBusy(true); message(`Turning on scripts for ${target.name}…`);
    try {
      const result = await options.client.request('attach-scripts', options.getBaseUrl(), recordId, undefined, undefined, { characterId: target.id }) as JarScriptsResult;
      if (disposed || token !== generation) return;
      scriptsFor = target;
      message(`${result.scripts.length === 1 ? 'Its script runs' : `${result.scripts.length} scripts run`} before each reply of ${target.name}.`, 'success');
    } catch (error) { if (!isAbort(error) && !disposed && token === generation) message(`Scripts not turned on: ${error instanceof Error ? error.message : 'try again.'}`, 'warning'); }
    finally { if (!disposed && token === generation) setBusy(false); }
  }

  async function stopScripts(target: ImportedCharacter) {
    if (disposed || busy || outerBusy) return;
    const token = ++generation;
    setBusy(true); message(`Turning off scripts for ${target.name}…`);
    try {
      await options.client.request('detach-scripts', options.getBaseUrl(), undefined, undefined, undefined, { characterId: target.id });
      if (disposed || token !== generation) return;
      scriptsFor = undefined;
      message(`Scripts are off for ${target.name}. The rest of the card is unchanged.`, 'success');
    } catch (error) { if (!isAbort(error) && !disposed && token === generation) message(error instanceof Error ? error.message : 'Scripts could not be turned off.', 'error'); }
    finally { if (!disposed && token === generation) setBusy(false); }
  }

  function renderBanner() {
    const publicBooks = data?.books.filter(book => book.kind === 'public') || [];
    const scripts = data?.scripts || [];
    const unavailable = data?.unavailable || [];
    banner.hidden = !data || hiddenCard || !(publicBooks.length || data.closedTitles.length || scripts.length || unavailable.length);
    if (!data || banner.hidden) return;
    const done = (book: JarLorebook): [string, string] | undefined => {
      const attached = attachedTo.get(bookKey(book));
      return attached ? ['done', `Attached to ${attached.name}`] : imported.has(bookKey(book)) ? ['done', 'In World Info'] : undefined;
    };
    const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const rows: [string, string, string][] = publicBooks.map(book => {
      const from = `${book.source === 'rumotouchy' ? 'Found by rumotouchy' : 'Open'} · ${count(book.entries.length, 'entry', 'entries')}`;
      return [book.title, ...(done(book) || (autoTried.has(bookKey(book)) ? ['partial', `${from} · not imported, use Import lorebook`] : ['open', `${from} · imports with the card`]))] as [string, string, string];
    });
    // What was pulled, at a glance: books with their entries, and scripts that came with code.
    const readyBooks = data.books.filter(book => book.kind === 'public' || book.kind === 'rebuilt');
    const entries = readyBooks.reduce((sum, book) => sum + book.entries.length, 0);
    const missingScripts = unavailable.filter(item => item.note.startsWith('Script') || item.note.startsWith('Only script')).length;
    bannerSummary.textContent = [
      `${count(readyBooks.length, 'lorebook')} (${count(entries, 'entry', 'entries')})`,
      count(scripts.length, 'script') + ' pulled',
      ...(missingScripts ? [`${missingScripts} not pulled`] : []),
    ].join(' · ');
    const rebuilt = data.books.find(book => book.kind === 'rebuilt');
    const rebuiltDone = rebuilt && done(rebuilt);
    const [tone, state] = rebuiltDone ? [rebuiltDone[0], `Rebuilt · ${rebuiltDone[1]}`]
      : rebuilt ? ['ready', 'CLOSED · rebuilt, ready to import']
      : !data.allowProxy ? ['closed', 'CLOSED · cannot be captured']
        : data.captured ? ['partial', 'CLOSED · captured, not rebuilt'] : ['closed', 'CLOSED'];
    for (const title of data.closedTitles) rows.push([title, tone, state]);
    const target = attachTarget();
    for (const script of scripts) {
      const [rowTone, label] = target && scriptsFor?.id === target.id ? ['done', `Script · runs on ${target.name}`]
        : scriptsTried && character ? ['partial', 'Script · not running, see Scripts']
          : scriptsOn.checked ? ['open', 'Script · runs with the card'] : ['open', 'Script · off'];
      rows.push([script.title, rowTone, label]);
    }
    for (const item of unavailable) rows.push([item.title, 'closed', item.note]);
    bannerRows.replaceChildren(...rows.map(([title, rowTone, label]) => {
      const row = el('li', ''); row.dataset.tone = rowTone;
      row.append(el('span', 'jar-book-status-name', title), el('span', 'jar-book-status-state', label));
      return row;
    }));
    bannerGo.hidden = !data.closedTitles.length;
  }

  function renderNotice(locked: boolean) {
    const rebuilt = !!data?.books.some(book => book.kind === 'rebuilt');
    notice.hidden = !data || hiddenCard || !(data.captured || rebuilt);
    if (!data || notice.hidden) { noticeRebuild.hidden = noticeRebuildLumiverse.hidden = true; noticeList.replaceChildren(); return; }
    const waitingRebuild = data.captured && !rebuilt;
    noticeTitle.textContent = waitingRebuild ? 'Captured, not rebuilt yet' : 'Check the rebuilt lorebook';
    const points = [
      ...(waitingRebuild && data.loreFired === false ? ['The trigger message did not unlock any closed-lorebook entries: JanitorAI sent the same prompt as without it. Capture again and add names, places or other words from the character, or the rebuild will have nothing to work with.'] : []),
      ...(waitingRebuild ? ['JAR has only the raw captured text. Nothing from the closed lorebook can be imported until it is rebuilt, with your Lumiverse AI or JAR’s LLM.'] : []),
      'Capture only records entries whose keywords appeared in the trigger message, so some entries can be missing. Capture again with more of your own words to find more.',
      'Trigger keywords are guessed by an LLM. Very general ones can make an entry fire too often; edit them in World Info after import.',
      ...(data.closedTitles.length > 1 ? [`JAR combines all ${data.closedTitles.length} closed lorebooks (${data.closedTitles.join(', ')}) into one rebuilt book.`] : []),
      ...(waitingRebuild && character ? [`${character.name} was imported without the closed lorebook.`] : []),
    ];
    noticeList.replaceChildren(...points.map(point => el('li', '', point)));
    noticeRebuild.hidden = noticeRebuildLumiverse.hidden = !waitingRebuild; noticeRebuild.disabled = noticeRebuildLumiverse.disabled = locked || !!confirming;
    notice.dataset.tone = waitingRebuild ? 'warning' : 'info';
  }

  function updateConfirm() {
    const choice = triggerChoice(), empty = !choice.customText && !loreTriggerSources.some(source => choice[source]);
    confirmYes.disabled = busy || outerBusy || loading || (confirming === 'capture' && empty);
  }

  /** Redraws keep what the user expanded; the list is rebuilt whenever a state changes. */
  function keepOpen(node: HTMLDetailsElement, key: string, onOpen?: () => void) {
    node.open = openKeys.has(key);
    if (node.open) onOpen?.();
    node.addEventListener('toggle', () => { if (node.open) { openKeys.add(key); onOpen?.(); } else openKeys.delete(key); });
  }

  function renderBook(book: JarLorebook, locked: boolean) {
    const card = el('details', book.kind === 'rebuilt' ? 'jar-lorebook jar-lorebook-rebuilt' : 'jar-lorebook');
    const key = bookKey(book);
    const done = imported.get(bookKey(book)), unsure = uncertain.has(bookKey(book));
    const label = book.kind === 'rebuilt' ? `Rebuilt${book.model ? ` · ${book.model}` : ''}` : 'Public';
    card.append(el('summary', '', `${book.title} · ${book.entries.length} entr${book.entries.length === 1 ? 'y' : 'ies'} · ${label}`));
    if (book.description) card.append(el('p', 'jar-help', book.description));
    // Entries are only built once the book is opened.
    const list = el('div', 'jar-lorebook-entries');
    const fill = () => {
      if (list.childElementCount) return;
      book.entries.slice(0, MAX_PREVIEW_ENTRIES).forEach((entry, index) => {
        const row = el('details', 'jar-lorebook-entry');
        const words = keys(entry.key);
        row.append(el('summary', '', `${typeof entry.comment === 'string' && entry.comment.trim() ? entry.comment.trim() : 'Untitled entry'}${entry.constant === true ? ' · always active' : ''}`),
          el('p', 'jar-lorebook-keys', words.length ? `Keywords: ${words.join(', ')}` : 'No keywords'), el('p', '', String(entry.content)));
        keepOpen(row, `${key}:${index}`);
        list.append(row);
      });
      if (book.entries.length > MAX_PREVIEW_ENTRIES) list.append(el('p', 'jar-help', `Showing the first ${MAX_PREVIEW_ENTRIES} entries. All ${book.entries.length} will be imported.`));
    };
    card.append(list);
    keepOpen(card, key, fill);
    if (book.kind === 'rebuilt') card.append(el('p', 'jar-help', 'Keywords were inferred by an LLM. Very general keywords can make an entry trigger too often; edit them in Lumiverse’s World Info after import.'));
    const row = el('div', 'jar-actions jar-lorebook-actions');
    const attach = el('label', 'jar-checkbox'); const attachInput = el('input'); attachInput.type = 'checkbox'; const target = attachTarget(); attachInput.checked = !!target;
    attach.append(attachInput, el('span', '', target ? `Attach to ${target.name}` : 'Import the character card, or choose your character above, to attach this lorebook'));
    // An imported book can still be attached: it reuses the World Info book, never a second copy.
    const attachOnly = needsAttach(book);
    attachInput.disabled = locked || !target || !!done; attach.hidden = !!done;
    const go = button(attachOnly ? `Attach to ${target!.name}` : done ? 'Imported' : 'Import lorebook', () => { void importBook(book, attachOnly || attachInput.checked); }, 'jar-button jar-primary');
    go.disabled = locked || unsure || (!!done && !attachOnly);
    row.append(attach, go);
    if (unsure) row.append(button('I checked World Info — retry', () => { uncertain.delete(bookKey(book)); render(); }, 'jar-link'));
    if (done) row.append(el('span', 'jar-help', `${done.name} is in your World Info.`));
    card.append(row);
    return card;
  }

  /**
   * A read-only background request: it does not lock the importer. Any other
   * importer request replaces it, leaving the explicit check button.
   */
  async function load() {
    if (disposed || busy || outerBusy || loading || !recordId) return;
    const token = ++generation, id = recordId;
    loading = true; render(); message('Checking for lorebooks…');
    try {
      const result = await options.client.request('lorebooks', options.getBaseUrl(), id) as JarLorebooksResult;
      if (disposed || token !== generation) return;
      data = result; message('');
      if (!character && !existing && result.books.length) void findCharacters(result.characterName, true);
    } catch (error) { if (!disposed && token === generation) message(isAbort(error) ? '' : error instanceof Error ? error.message : 'Could not read lorebooks from JAR.', isAbort(error) ? '' : 'error'); }
    finally { if (!disposed && token === generation) { loading = false; render(); autoImport(); } }
  }

  /** Public books need no capture, so they follow the imported character card in one go. */
  function autoImport() {
    if (disposed || busy || outerBusy || loading || !character || !data) return;
    let next = data.books.find(book => book.kind === 'public' && (!imported.has(bookKey(book)) || needsAttach(book)) && !uncertain.has(bookKey(book)) && !autoTried.has(bookKey(book)));
    if (!next && rebuiltAfterCard) { rebuiltAfterCard = false; next = pendingRebuilt(); }
    if (!next) {
      // Scripts follow the public books, once per imported character.
      if (data.scripts?.length && scriptsOn.checked && !scriptsTried && scriptsFor?.id !== character.id) { scriptsTried = true; void startScripts(character); }
      return;
    }
    autoTried.add(bookKey(next));
    void importBook(next, true).then(autoImport);
  }

  /** Search the library by name. With `preselect`, an exact name match is chosen. Never imports or attaches by itself. */
  async function findCharacters(search: string, preselect = false) {
    if (disposed) return;
    const token = ++lookup;
    try {
      const query = new URLSearchParams({ limit: '20', offset: '0', search: search.trim(), sort: 'name', direction: 'asc' });
      const response = await fetch(`/api/v1/characters/summary?${query}`, { credentials: 'same-origin', signal: abort.signal });
      if (!response.ok) throw new Error();
      const rows = (await response.json() as { data?: unknown }).data;
      if (disposed || token !== lookup || !Array.isArray(rows)) return;
      matches = rows.filter((row): row is ImportedCharacter => !!row && typeof row.id === 'string' && typeof row.name === 'string').map(row => ({ id: row.id, name: tidyName(row.name) }));
      if (existing && !matches.some(item => item.id === existing!.id)) matches.unshift(existing);
      if (preselect && !existing) existing = matches.find(item => item.name.toLowerCase() === tidyName(search).toLowerCase());
      render();
    } catch (error) { if (!isAbort(error) && !disposed && token === lookup) message('Could not search your character library.', 'warning'); }
  }

  function ask(action: Action) { if (disposed || busy || outerBusy || !data) return; confirming = action; render(); confirmYes.focus?.({ preventScroll: true }); if (action === 'rebuild-lumiverse') void loadConnections(); }

  async function run(action: Action) {
    if (disposed || busy || outerBusy || !recordId || !data) return;
    const token = ++generation, id = recordId, before = data, forCard = hiddenCard && action === 'capture';
    let recovered = false;
    const verb = action === 'capture' ? 'capturing the closed lorebook' : action === 'rebuild' ? 'rebuilding the lorebook with its LLM' : 'rebuilding the lorebook';
    const again = before.books.some(book => book.key.startsWith('rebuilt:rumotouchy:'));
    if (action === 'rebuild-lumiverse') {
      let granted: string[] = [];
      try { granted = await ctx.permissions.getGranted(); } catch { /* ask below */ }
      if (!granted.includes('generation')) granted = await requestPermissions(ctx, ['generation'], 'Lets JAR Bridge send a captured closed lorebook to the AI connection you chat with, to rebuild it into lorebook entries. It runs only when you choose Rebuild with Lumiverse’s AI.');
      if (disposed || token !== generation) return;
      if (!granted.includes('generation')) { message('Rebuilding with your Lumiverse AI needs the Generation permission. Nothing was sent.', 'warning'); return; }
    }
    setBusy(true); message(action === 'rebuild-lumiverse' ? 'Your Lumiverse AI is rebuilding the lorebook. A large lorebook can take a few minutes…'
      : action === 'extract' ? 'The rumotouchy extractor is probing this character. This usually takes 1–3 minutes…' : `JAR is ${verb}…`);
    const finished = (next: JarLorebooksResult) => action === 'capture'
      ? next.captured && (next.capturedAt > before.capturedAt || !before.captured)
      : next.rebuiltAt > before.rebuiltAt;
    try {
      const reply = await options.client.request(action === 'capture' ? 'capture-lorebook' : action === 'rebuild' ? 'rebuild-lorebook' : action === 'extract' ? 'extract-rumotouchy' : 'rebuild-lumiverse', options.getBaseUrl(), id, undefined, undefined,
        action === 'capture' ? { ...(before.captured ? { force: true } : {}), trigger: triggerChoice() }
          : action === 'extract' ? { ...(again ? { force: true } : {}), keywords: words.value.trim() } : action === 'rebuild-lumiverse' ? connectionExtra() : undefined) as JarLorebookAction;
      if (disposed || token !== generation) return;
      data = reply.lorebooks;
      if (reply.state === 'running' && !finished(data)) {
        // JAR keeps working after Lumiverse's proxy gives up; read the record until it lands.
        waiting = true; stopWaiting = false; render();
        const started = Date.now(); let misses = 0;
        while (!disposed && token === generation && !stopWaiting) {
          if (Date.now() - started > WAIT_LIMIT_MS) { message('JAR has not finished after 10 minutes. Check JAR’s console, then choose Check JAR for lorebooks.', 'warning'); data = undefined; return; }
          waitText.textContent = `JAR is still ${verb}… ${Math.round((Date.now() - started) / 1000)} s`;
          await sleep(options.pollMs ?? POLL_MS);
          if (disposed || token !== generation || stopWaiting) break;
          try { data = await options.client.request('lorebooks', options.getBaseUrl(), id, undefined, undefined, action === 'capture' ? { idleCheck: true } : undefined) as JarLorebooksResult; misses = 0; }
          catch (error) { if (isAbort(error)) { if (stopWaiting) break; throw error; } if (++misses >= 3) throw error; continue; }
          if (disposed || token !== generation) return;
          if (finished(data)) break;
          // JAR's own error never arrives once Lumiverse's connection has closed. A free
          // browser with no new capture means the capture stopped without saving.
          if (action === 'capture' && data.jarIdle === true) { message('JAR stopped without saving a capture, so this capture failed. JanitorAI may not have answered in JAR’s temporary chat. Check that JAR is signed in to JanitorAI and that its console shows no error, then try again.', 'error'); data = before; return; }
        }
        if (stopWaiting) { message('Stopped waiting. JAR may still finish; choose Check JAR for lorebooks later.', 'warning'); data = undefined; return; }
      }
      if (disposed || token !== generation) return;
      if (forCard && finished(data)) { recovered = true; message('Captured. Loading the recovered card…', 'success'); return; }
      message(!finished(data) ? 'JAR did not report a new result. Check JAR’s console, then try again.'
        : action === 'capture' && data.loreFired === false ? `Captured, but nothing new. The trigger message did not unlock any closed-lorebook entries: JanitorAI sent the same prompt as without it. Capture again and add names, places or other words from the character, or the rebuild will have nothing to work with.`
        : action === 'capture' ? 'Captured. Rebuild it with your Lumiverse AI or JAR’s LLM to get entries with trigger keywords.'
          : action === 'extract' ? 'Extracted. Review the entries, then import the lorebook.' : 'Rebuilt. Review the entries, then import the lorebook.', finished(data) && !(action === 'capture' && data.loreFired === false) ? 'success' : 'warning');
    } catch (error) { if (!isAbort(error) && !disposed && token === generation) message(error instanceof Error ? error.message : action === 'rebuild-lumiverse' ? 'The rebuild did not finish. Try again.' : action === 'extract' ? 'The extraction did not finish. Try again later.' : 'JAR could not finish this step.', 'error'); }
    finally { if (!disposed && token === generation) { waiting = false; setBusy(false); if (recovered && data) options.onHiddenCardCaptured?.(data.earlierRecordId || data.recordId); } }
  }

  /** Shows a hint when vectorizing is on but Lumiverse has no working embeddings yet. */
  async function checkEmbeddings() {
    if (!vectorize.checked) { vectorizeHint.hidden = true; return; }
    try {
      const response = await fetch('/api/v1/embeddings/config', { credentials: 'same-origin', signal: abort.signal });
      const config = response.ok ? await response.json() as Record<string, unknown> : {};
      if (disposed || !vectorize.checked) return;
      const ready = config.enabled === true && config.has_api_key === true && config.vectorize_world_books !== false;
      vectorizeHint.textContent = ready ? '' : 'Embeddings are not set up in Lumiverse yet. Entries will still trigger by keyword; set up embeddings in Lumiverse’s settings to add matching by meaning.';
      vectorizeHint.hidden = ready;
    } catch { if (!disposed) vectorizeHint.hidden = true; }
  }

  /** Lumiverse's native conversion; returns a short note for the status message. */
  async function vectorizeBook(worldBookId: string): Promise<string> {
    try {
      const response = await fetch(`/api/v1/world-books/${encodeURIComponent(worldBookId)}/convert-to-vectorized`, { method: 'POST', credentials: 'same-origin', signal: abort.signal });
      if (!response.ok) throw new Error();
      const converted = (await response.json() as { converted?: unknown }).converted;
      return typeof converted === 'number' ? ` ${converted} entr${converted === 1 ? 'y' : 'ies'} vectorized.` : ' Vectorized.';
    } catch (error) { if (isAbort(error)) throw error; return ' Not vectorized: use Convert to vectorized in World Info.'; }
  }

  async function importBook(book: JarLorebook, attach: boolean) {
    const key = bookKey(book);
    const target = attach ? attachTarget() : undefined, earlier = imported.get(key);
    if (disposed || busy || outerBusy || uncertain.has(key)) return;
    if (earlier && (!target || attachedTo.get(key)?.id === target.id)) return;
    const token = ++generation;
    setBusy(true); message(earlier ? `Attaching ${book.title}…` : `Importing ${book.title}…`);
    try {
      const result = earlier || await importNativeLorebook(ctx, nativeLorebook(book), () => !disposed && token === generation, abort.signal);
      imported.set(key, result);
      if (disposed || token !== generation) return;
      const vectorNote = !earlier && vectorize.checked ? await vectorizeBook(result.id) : '';
      if (disposed || token !== generation) return;
      if (!target) { message(`Imported ${result.entryCount} entries into World Info.${vectorNote}`, 'success'); return; }
      try {
        await options.client.request('attach-lorebook', options.getBaseUrl(), undefined, undefined, undefined, { characterId: target.id, worldBookId: result.id });
        attachedTo.set(key, target);
        if (!disposed && token === generation) message(earlier ? `Attached ${result.name} to ${target.name}.` : `Imported ${result.entryCount} entries and attached them to ${target.name}.${vectorNote}`, 'success');
      } catch (error) {
        if (!isAbort(error) && !disposed && token === generation) message(`Imported into World Info, but not attached: ${error instanceof Error ? error.message : 'attachment failed.'} Attach it from the character’s lorebook settings.`, 'warning');
      }
    } catch (error) {
      if (disposed || token !== generation || isAbort(error)) return;
      if (error instanceof ImportError && error.uncertain) uncertain.add(key);
      message(error instanceof Error ? error.message : 'The lorebook could not be imported.', 'error');
    } finally { if (!disposed && token === generation) setBusy(false); }
  }

  return {
    root,
    /** Closed-lorebook banner for the card preview; the panel keeps it up to date. */
    banner,
    /** Read lorebooks for a newly previewed JAR character. Does not capture anything. */
    show(id: string, hidden = false) {
      if (disposed) return;
      if (vectorize.checked) void checkEmbeddings();
      if (recordId !== id || hiddenCard !== hidden) { hiddenCard = hidden; character = undefined; generation++; loading = false; recordId = id; data = undefined; confirming = undefined; autoTried.clear(); openKeys.clear(); scriptsFor = undefined; scriptsTried = false; existing = undefined; matches = []; lookup++; rebuiltAfterCard = false; pickerSearch.value = ''; resetTrigger(); message(''); }
      root.hidden = false; render(); if (!data) void load(); void checkHistory();
    },
    hide() { if (disposed) return; generation++; if (waiting) options.client.cancel(); waiting = false; loading = false; recordId = undefined; hiddenCard = false; character = undefined; data = undefined; confirming = undefined; root.hidden = true; banner.hidden = true; message(''); if (busy) setBusy(false); },
    setCharacter(value?: ImportedCharacter) {
      character = value && { ...value, name: tidyName(value.name) }; render(); autoImport();
      if (value && pendingRebuilt()) callout.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      else if (value && notice.dataset.tone === 'warning' && !notice.hidden) notice.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    },
    setBusy(value: boolean) { outerBusy = value && !busy; render(); autoImport(); },
    destroy() { disposed = true; generation++; abort.abort(); root.remove(); banner.remove(); },
  };
}
