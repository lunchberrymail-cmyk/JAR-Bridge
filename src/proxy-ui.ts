import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { createJarClient } from './client';
import type { JarCardResult, ProxyStatus } from './jar-adapter';
import { requestPermissions } from './permissions';

type Client = ReturnType<typeof createJarClient>;
export interface ProxyCaptureOptions {
  client: Client;
  /** Proxy requests share the importer's single request slot. */
  onBusy: (busy: boolean) => void;
  /** The captured character, ready for the normal preview. */
  onCard: (card: JarCardResult) => void;
}

const PERMISSION = 'inbound_http';
const POLL_MS = 3000;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; }
function button(text: string, click: () => void, cls = 'jar-button') { const node = el('button', cls, text); node.type = 'button'; node.addEventListener('click', click); return node; }
function isAbort(error: unknown) { return error instanceof Error && error.name === 'AbortError'; }
function ago(ts: number) { const minutes = Math.round((Date.now() - ts) / 60_000); return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : new Date(ts).toLocaleString(); }

/**
 * JAR-free capture of hidden definitions and closed lorebooks: JanitorAI's proxy
 * setting points at the bridge's own address on this Lumiverse. Needs a Lumiverse
 * with the Inbound HTTP feature and an https:// address the browser can reach.
 */
export function createProxyCapture(ctx: Pick<SpindleFrontendContext, 'permissions'>, options: ProxyCaptureOptions) {
  let busy = false, outerBusy = false, disposed = false, checked = false, state: ProxyStatus | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined, lastSeen = 0;
  const root = el('details', 'jar-direct');
  root.append(el('summary', '', 'Experimental: capture a hidden card through JanitorAI’s proxy setting'));
  const intro = el('p', 'jar-help', 'For characters whose creator hides the definition, or uses closed lorebooks. You point JanitorAI’s proxy at this Lumiverse and send one message. JanitorAI then sends the bridge the full prompt it built, and the bridge keeps only the character parts. No AI is called and no JAR is needed.');
  const unavailable = el('p', 'jar-help');
  const allow = button('Allow Inbound HTTP', () => { void allowInbound(); }, 'jar-button jar-primary');
  const setup = el('div');
  const urlField = el('label', 'jar-field'); const url = el('input', 'jar-input'); url.readOnly = true; url.spellcheck = false;
  urlField.append(el('span', 'jar-label', 'Proxy URL'), url);
  const keyField = el('label', 'jar-field'); const key = el('input', 'jar-input'); key.readOnly = true; key.type = 'password'; key.spellcheck = false;
  keyField.append(el('span', 'jar-label', 'API key'), key);
  const copyUrl = button('Copy URL', () => { void copy(url.value, 'Proxy URL copied.'); });
  const copyKey = button('Copy key', () => { void copy(key.value, 'API key copied.'); });
  const showKey = button('Show key', () => { key.type = key.type === 'password' ? 'text' : 'password'; showKey.textContent = key.type === 'password' ? 'Show key' : 'Hide key'; }, 'jar-link');
  const newKey = button('Make a new key', () => { if (globalThis.confirm?.('Make a new key? The old key stops working, so update it in JanitorAI too.') !== false) void run('proxy-new-key'); }, 'jar-link');
  const keyRow = el('div', 'jar-actions'); keyRow.append(copyUrl, copyKey, showKey, newKey);
  const httpsWarning = el('p', 'jar-warning'); httpsWarning.hidden = true;
  const steps = el('ol', 'jar-guide-tutorial');
  for (const step of [
    'On janitorai.com, open a chat with the character. Open API Settings, choose Proxy, and add a configuration.',
    `Set the model to jar-bridge-capture, paste the Proxy URL and API key above, and save. Turn off any “custom prompt” for this configuration.`,
    'Choose Start capture below, then send any message in that JanitorAI chat. The reply tells you when it worked.',
    'Switch JanitorAI back to your usual API when you are done.',
  ]) steps.append(el('li', 'jar-help', step));
  const start = button('Start capture', () => { void run('proxy-start'); }, 'jar-button jar-primary');
  const stop = button('Stop waiting', () => { void run('proxy-stop'); }, 'jar-link');
  const startRow = el('div', 'jar-actions'); startRow.append(start, stop);
  setup.append(urlField, keyField, keyRow, httpsWarning, steps, startRow);
  const captured = el('div'); captured.hidden = true;
  const capturedText = el('p', 'jar-help');
  const userField = el('label', 'jar-field'); const userName = el('input', 'jar-input'); userName.maxLength = 100; userName.autocomplete = 'off'; userName.placeholder = 'Your JanitorAI persona name';
  userField.append(el('span', 'jar-label', 'Your name in that chat (optional, becomes {{user}})'), userName);
  const rebuildLabel = el('label', 'jar-checkbox'); const rebuild = el('input'); rebuild.type = 'checkbox';
  rebuildLabel.append(rebuild, el('span', '', 'Rebuild the lorebook with my Lumiverse AI and include it in the card'));
  const previewCard = button('Preview captured card', () => { void run('proxy-card'); }, 'jar-button jar-primary');
  const forget = button('Forget capture', () => { void run('proxy-forget'); }, 'jar-link');
  const capturedRow = el('div', 'jar-actions'); capturedRow.append(previewCard, forget);
  captured.append(capturedText, userField, rebuildLabel, capturedRow);
  const status = el('p', 'jar-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  root.append(intro, unavailable, allow, setup, captured, status,
    el('p', 'jar-help jar-guide-note', 'Use a throwaway JanitorAI account, as with JAR. Characters that forbid proxies cannot be captured. The key lets anyone who has it send captures to your account, so keep it private.'));
  root.addEventListener('toggle', () => { if (root.open && !checked) void run('proxy-status'); if (!root.open) stopPolling(); });

  function message(text: string, tone = '') { if (disposed) return; status.textContent = text; status.dataset.tone = tone; status.hidden = !text; }
  function armed() { return !!state?.armedUntil && state.armedUntil > Date.now(); }
  function render() {
    if (disposed) return;
    const locked = busy || outerBusy, ready = !!state?.available;
    const supported = state?.supported !== false;
    unavailable.hidden = !checked || ready; allow.hidden = !checked || ready || !supported; allow.disabled = locked;
    unavailable.textContent = supported ? 'Allow Inbound HTTP so JanitorAI can reach the bridge.' : 'This Lumiverse does not support proxy capture yet. It needs the Inbound HTTP feature, which is not in Lumiverse itself so far.';
    setup.hidden = !ready;
    const origin = globalThis.location?.origin ?? '';
    url.value = ready && state?.path ? `${origin}${state.path}` : '';
    key.value = ready && state?.key ? state.key : '';
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
    httpsWarning.hidden = !ready || origin.startsWith('https://') || local;
    httpsWarning.textContent = 'JanitorAI can only reach an https:// address. Open Lumiverse through an https address (for example Tailscale Serve) and copy the Proxy URL from there.';
    for (const node of [copyUrl, copyKey, newKey]) node.disabled = locked;
    start.disabled = locked; start.textContent = armed() ? 'Waiting for JanitorAI…' : 'Start capture'; stop.hidden = !armed(); stop.disabled = locked;
    captured.hidden = !state?.capture;
    if (state?.capture) {
      const lore = state.capture.lorebookChars;
      capturedText.textContent = `Captured ${state.capture.name} ${ago(state.capture.capturedAt)}. ${lore ? `Lorebook text found (${lore.toLocaleString()} characters).` : 'No lorebook text was in the prompt.'}`;
      rebuildLabel.hidden = !lore; if (!lore) rebuild.checked = false;
    }
    for (const node of [userName, rebuild, previewCard, forget]) node.disabled = locked;
    previewCard.textContent = busy && rebuild.checked ? 'Rebuilding with your AI…' : 'Preview captured card';
    root.setAttribute('aria-busy', String(busy));
  }
  function stopPolling() { if (poll) clearTimeout(poll); poll = undefined; }
  function schedulePoll() {
    stopPolling();
    if (disposed || !armed() || !root.open) return;
    poll = setTimeout(() => { poll = undefined; if (!outerBusy && !busy) void run('proxy-status', true); else schedulePoll(); }, POLL_MS);
  }
  async function copy(text: string, done: string) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); message(done, 'success'); } catch { message('Copy did not work here. Select the text and copy it yourself.', 'warning'); }
  }
  async function allowInbound() {
    if (disposed || busy || outerBusy) return;
    const granted = await requestPermissions(ctx, [PERMISSION], 'Give JAR Bridge a public address so JanitorAI’s proxy setting can send it a character. It only accepts requests carrying your key.');
    if (disposed) return;
    if (granted.includes(PERMISSION)) await run('proxy-status');
    else message('Inbound HTTP was not allowed.', 'warning');
  }
  async function run(command: 'proxy-status' | 'proxy-start' | 'proxy-stop' | 'proxy-new-key' | 'proxy-forget' | 'proxy-card', quiet = false) {
    if (disposed || busy || outerBusy) return;
    if (command === 'proxy-card' && rebuild.checked) {
      const granted = await ctx.permissions.getGranted();
      if (disposed) return;
      if (!granted.includes('generation') && !(await requestPermissions(ctx, ['generation'], 'Use your Lumiverse AI connection to rebuild the captured lorebook. This spends your AI credit.')).includes('generation')) { message('Generation was not allowed, so the lorebook was not rebuilt.', 'warning'); return; }
    }
    busy = true; options.onBusy(true); render();
    if (!quiet) message(command === 'proxy-card' ? (rebuild.checked ? 'Your Lumiverse AI is rebuilding the lorebook. This can take a few minutes…' : 'Preparing the captured card…') : command === 'proxy-start' ? 'Starting…' : '');
    try {
      if (command === 'proxy-card') {
        const card = await options.client.request('proxy-card', '', undefined, undefined, undefined, { userName: userName.value, ...(rebuild.checked ? { rebuild: true } : {}) }) as JarCardResult;
        if (disposed) return;
        message('');
        options.onCard(card);
        return;
      }
      const before = state?.capture?.capturedAt ?? 0, wasArmed = armed();
      state = await options.client.request(command, '') as ProxyStatus;
      checked = true;
      if (disposed) return;
      const fresh = (state.capture?.capturedAt ?? 0) > Math.max(before, lastSeen);
      if (state.capture) lastSeen = Math.max(lastSeen, state.capture.capturedAt);
      if (command === 'proxy-start') message('Waiting for JanitorAI. Send a message in the chat now. This waits for 15 minutes.', 'success');
      else if (command === 'proxy-stop') message('Stopped waiting.');
      else if (command === 'proxy-new-key') message('New key made. Paste it into JanitorAI’s proxy settings.', 'success');
      else if (command === 'proxy-forget') message('Capture forgotten.');
      else if (fresh && wasArmed) message(`Captured ${state.capture!.name}. Choose Preview captured card.`, 'success');
      else if (!quiet) message('');
    } catch (error) {
      if (!isAbort(error) && !disposed) message(error instanceof Error ? error.message : 'The bridge did not answer.', 'error');
    } finally { if (!disposed) { busy = false; options.onBusy(false); render(); schedulePoll(); } }
  }

  render();
  return {
    root,
    setBusy(value: boolean) { outerBusy = value && !busy; render(); },
    destroy() { disposed = true; stopPolling(); root.remove(); },
  };
}
