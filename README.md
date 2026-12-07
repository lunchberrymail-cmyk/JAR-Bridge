# JAR Bridge

Import character cards, lorebooks and old conversations into Lumiverse with an optional walkthrough, local previews, and a clear destination picker. JAR Bridge works on its own or alongside [Janiverse](https://github.com/lunchberrymail-cmyk/Janiverse).

This is an unofficial bridge for [alpha-omicron/JAR](https://github.com/alpha-omicron/JAR). It is not affiliated with JanitorAI or JAR. JAR is a separate application; installing this extension does not install or start it.

## What you can import

| Source | What it brings | Needs JAR running? |
| --- | --- | --- |
| JanitorAI character link | The available character definition and portrait | Yes |
| JanitorAI conversation link | The selected conversation, plus its character card when available | Yes |
| PNG, JSON or CHARX character card | Character definition and supported card data; portraits when included | No |
| JAR JSON or SillyTavern JSONL history file | Messages and alternate replies for a character you choose | No |
| Lorebooks of a previewed JanitorAI character | Public lorebooks, and closed ones JAR captured and rebuilt | Yes |
| Scripts of a previewed JanitorAI character | Advanced scripts with public code, run before each reply like on JanitorAI | Yes, to import them |

A character card and a conversation are different things. Bring both to resume an old chat, or import only the history if its character is already in your Lumiverse library. A portrait or screenshot by itself is not a character card.

## Install

Requires **Lumiverse 1.3.0 or later**, including the host's `uuid-v1` and `frontend-session-routing-v1` capabilities. See [the platform audit](PLATFORM-AUDIT.md) for verified interfaces, validation, and remaining unsupported or unverified paths; the entire extension is not yet certified to use only supported interfaces. Install the repository through Lumiverse's Extensions window using:

```text
https://github.com/lunchberrymail-cmyk/JAR-Bridge
```

**Operator installations work with every signed-in Lumiverse account**, including ordinary users. This is the default installation used by Lumiverse Desktop. All users share the JAR instance, its signed-in JanitorAI session, and its saved archive on the server computer. Use a dedicated throwaway JanitorAI account when sharing; imports still go into the requesting user's own Lumiverse library. No manual account binding or installation-scope change is needed.

Any signed-in account can also use JAR's actions: read every saved card and conversation in JAR's archive, **delete records from JAR** (Clean up JAR), **capture** (sends messages from JAR's JanitorAI account) and **rebuild** (spends the LLM credit configured in JAR). Lumiverse decides the installation type, not the bridge, so whether to share JAR this way is the instance owner's call. To keep JAR to one account, install the extension personally instead.

**Personal/user-scoped installations** remain restricted to their owning Lumiverse account. On the first explicit connection or link preview, the extension confirms its requesting window and remembers that account automatically. Another account cannot replace an existing personal binding. File imports work without a running JAR.

Open **JAR Import** in Lumiverse's sidebar, or use Janiverse's import banner. The assistant opens with the import controls. **Help and import guide** is optional, and **Back to importer** preserves your current selection and destination. Closing and reopening the assistant preserves progress during the page session.

## Start JAR once on your computer

**JAR needs a Windows, macOS or Linux computer with a graphical desktop. It does not run directly on phones or tablets; Termux is unsupported.** Run it on the computer hosting your Lumiverse server.

1. Follow the [official JAR setup instructions](https://github.com/alpha-omicron/JAR). Extract the download completely into a folder before running it.
2. Start JAR and keep its console open. On Windows, use `start.bat` when supplied. If the launcher is missing or fails, see the manual commands below.
3. Open the local address printed by JAR, usually `http://127.0.0.1:4577`. Startup has worked when JAR's page and its character URL field appear.
4. In JAR, choose **log in**. Sign into JanitorAI in the separate browser it opens. Being signed into JanitorAI in your usual browser is not enough.
5. Return to Lumiverse. You can paste links and finish the transfer here; you do not need to prepare or link them in JAR's window first.

The first time you open the importer, its **Help and import guide** walkthrough opens and takes you through these steps. If a connection check fails, **JAR won't connect? → First time with JAR? Set it up step by step** jumps back to them.

**Switch accounts after recovering your chats.** Your main JanitorAI account is only needed to read your own chat histories. Afterwards, sign JAR into a throwaway account: captures send automated messages that could get the signed-in account flagged.

Use **Check JAR connection** in the importer to verify that JAR is running. This checks its version only; it does not open JAR's browser, require a JanitorAI login, or read saved cards. **Load saved cards** is a separate action. An empty archive in a fresh download is a successful connection.

Keep JAR's console open. Closing it stops the server even if its browser tab remains open. A newly extracted JAR folder has its own login session and saved-card folder; sign in using that copy's **Log in** button before loading JanitorAI links.

For manual Windows startup, install Node.js LTS, open a terminal in the extracted JAR folder containing `package.json`, then run these commands in order:

```powershell
npm.cmd install
npm.cmd start
```

If JAR reports a missing Chromium executable, stop JAR, run `npx.cmd playwright install chromium`, then start it again. The `.cmd` commands work in PowerShell without changing its execution policy. On macOS or Linux, follow JAR's requirements and use `npm start`.

If you view Lumiverse on a phone while JAR is already running on the server computer, you can still paste links in this importer. A browser link to `127.0.0.1` opens the device you are currently viewing, so open JAR's own interface on the host computer.

## Import a card and chat

Opening **JAR Import** from the drawer opens the import assistant in a larger window. The drawer itself only offers to reopen it; **Use it in this drawer instead** keeps the full importer there.

1. In **JanitorAI link**, paste a `https://janitorai.com/characters/…` or `/chats/…` link and choose **Preview link**. **Clear** empties the field and the preview. Links whose name part contains emojis or symbols (raw or `%`-encoded) work; only the character ID is sent to JAR.
2. Review the character and choose **Import to Lumiverse** if you need it in your library.
3. Choose **Next: import chat history**. For a conversation link, the loaded messages follow automatically. If the character is already here, **Use an existing character for this chat** skips another card import.
4. Review the messages, choose the destination character, then choose **Import chat → Continue chat**.

**Hidden definitions.** When a creator hides a character's definition, the preview has only its public details and shows **Hidden card and lorebooks** instead. **Capture hidden card with JAR…** runs the same capture as closed lorebooks, with the same confirmation, **Your words** box and throwaway-account advice: JAR opens a temporary chat, recovers the definition from the prompt, and collects any closed lorebooks for rebuilding. The recovered card then loads from the record JAR saved for the capture (JAR keeps each capture as its own record). It is pieced together from the chat prompt, so review it before importing. It is unavailable when the creator does not allow proxies. A later preview of the same link reuses a definition JAR already recovered.

For history only, open **Chat history → From JAR**, paste the conversation URL into **JanitorAI conversation link**, and choose **Load chat**. Choose a Lumiverse character before importing. You do not need to connect a saved-card catalog first.

For files, choose **Import card file** for PNG/JSON/CHARX cards or **Chat history → History file** for JAR JSON/SillyTavern JSONL. You can use either file route without JAR running. A JAR JSON history export supplies messages; import the character card separately if needed.

**One JAR record per link.** JAR saves a new record every time it inspects a link, so the bridge remembers which record it used for each character link (in its own storage, kept across restarts) and reuses it, choosing the capture record once there is one. JAR only inspects a link again when that record was deleted. Public details are then not re-read on each preview; use JAR's **refresh public data** if the creator changed the page.

**Clean up JAR.** In **Cards already saved in JAR**, **Clean up JAR…** lists every JAR record with its type (link preview or capture) and date. **Select duplicate previews** picks the link previews JAR made again for characters it already has: a character's captures are always kept, and without one its newest preview is kept. **Delete … from JAR…** asks for confirmation first, and warns when a capture is included, since its captured lorebook text and any recovered hidden card are lost. Deleting only removes records from JAR: characters, chats and lorebooks already imported into Lumiverse are not touched.

**Cards already saved in JAR** and **Saved conversations in JAR** are optional, initially collapsed sections for browsing JAR's existing records. The normal address is filled in; expand **Change JAR address** only for a different local port.

## Import lorebooks

After you preview a JanitorAI character link, a **Lorebooks** section lists what JAR has for that character. Expand a book to review its entries and keywords. Books go to Lumiverse's World Info through its normal importer.

- **Vectorize imported lorebooks** (a tick in the Lorebooks section, remembered in your browser) runs Lumiverse's own **Convert to vectorized** on each book the bridge imports. Entries keep triggering by keyword; with embeddings set up in Lumiverse they are also matched by meaning. If embeddings are not set up yet, the tick says so.
- **Public lorebooks** that JAR downloaded are imported and attached automatically when you import the character card. You can also import one on its own with **Import lorebook** before importing the card.
- **Every lorebook is listed beside the card name**, colored by where it stands: open books in green (*Open · imports with the card*, then *Attached to <character>*), closed ones in red (*CLOSED*, *CLOSED · cannot be captured*), orange (*CLOSED · captured, not rebuilt*), purple (*CLOSED · rebuilt, ready to import*) and green once imported. **Lorebook details** jumps to the steps.
- **Get from rumotouchy** is the quickest way to a closed lorebook. JAR Bridge sends the character's public JanitorAI link (nothing else) to the [rumotouchy extractor](https://extractor.rumotouchy.top/), a third-party site not run by JAR or Lumiverse. It chats with the character using its own JanitorAI accounts and returns the entries it finds, closed books included, usually in 1–3 minutes. No JAR capture, JanitorAI login or AI is needed. The confirmation has a **Your words** box for extra keywords to probe. The entries arrive as one closed-lorebook book, like a rebuild; books JAR already imports as public, and the lore of scripts the bridge can run, are left out so nothing is added twice. Scripts whose original code the site returns and JAR lacks are added to **Scripts** (code the site reconstructed from replies is not, because the book already has those entries). Keywords are guessed, so review very general ones. The site is unofficial and may change or go offline. The result is kept by JAR Bridge for that character; **Get again from rumotouchy** asks the site for a fresh pull.
- **Closed lorebooks** can also be captured by JAR, in two explicit steps, each with a confirmation:
  1. **Capture closed lorebook**: JAR's signed-in browser creates a temporary chat with the character, sends probe messages to trigger its lorebook entries, captures the prompt and deletes the chat. This acts on the JanitorAI account signed into JAR, so use a throwaway account (see above). It is unavailable when the creator does not allow proxies. Entries only appear when one of their keywords is in the trigger message, so the confirmation has a **Your words** box for names, places or other likely keywords, and an **Also include** list of what else JAR puts in that message (card, site description, scenario, first messages, lorebook names, JAR's saved default trigger text; all on by default, like JAR's own capture panel).
  2. **Rebuild**, in one of two ways:
     - **Rebuild with Lumiverse's AI**: JAR Bridge asks JAR for the exact prompt its own rebuild would send, then sends it to a Lumiverse AI connection instead of JAR's extraction LLM. The confirmation lets you pick which connection; your active one is selected first. No AI needs to be set up in JAR. The first time, Lumiverse asks you to allow the **Generation** permission. It uses that connection's quota or credit and can take a few minutes for a large lorebook. The result is kept by JAR Bridge (JAR cannot store a rebuild made elsewhere) and shows up again on later previews, until JAR captures the lorebook again.
     - **Rebuild with JAR's LLM**: JAR sends the captured text and the card to the extraction LLM set in JAR's **⚙ Settings**, which rebuilds entries with trigger keywords. This uses that service's quota or credit.

     Both use JAR's instructions, so the rebuilt entries have the same shape. Choose a model that follows instructions closely: the reply has to be a JSON list of entries.

  Once JAR has captured anything, a note above the list explains the limits: capture only records entries whose keywords appeared, keywords are guessed by the LLM, and JAR combines several closed lorebooks into one rebuilt book. Until you rebuild, it is shown as a warning, with its own **Rebuild with Lumiverse's AI…** and **Rebuild with JAR's LLM…** buttons, because nothing from the closed lorebook can be imported yet.

  A rebuilt lorebook is not attached automatically. It appears in a highlighted box at the top of the Lorebooks section, and after you import the card, **Import and attach to <character>** adds it in one click. Before the card is imported, **Import card and attach** does both: it imports the previewed card, then its public lorebooks and the rebuilt one, all attached to it.

  Imported the character earlier? **Already have this character in Lumiverse? Attach lorebooks to it** looks up your library by the character's name and preselects an exact match; **Find** searches for another one. Books you import then attach to that character. Choosing a character never imports anything by itself.

A closed lorebook is one its creator chose not to share, and automated capture may break JanitorAI's terms. Capture only records entries that the probe actually triggered, so a large closed lorebook can come back incomplete. Rebuilt keywords are inferred by the LLM: review them, and edit very general ones in Lumiverse's World Info after import.

Capture and rebuild can take longer than Lumiverse's 30-second connection limit. JAR keeps working after the connection closes, so the importer checks the character's JAR record every few seconds for up to 10 minutes. **Stop waiting** stops checking; JAR may still finish, and **Check JAR for lorebooks** reads the result later.

## Run JanitorAI scripts

Some JanitorAI characters come with **advanced scripts**: small JavaScript programs that run before every bot reply and add text to the character's personality or scenario, for example lore that appears when you mention a place, moods, random events or stages that unlock after a number of messages. JAR Bridge can run them unchanged in Lumiverse.

- After you preview a character link, scripts whose code the creator made public are listed in a **Scripts** section and beside the card name (*Script · runs with the card*).
- When you import the card, its scripts are turned on for it (the **Run scripts when I import the character** tick, on by default and remembered in your browser, controls this). For a character you imported earlier, choose it under **Already have this character in Lumiverse?**, then **Run scripts on <character>**.
- **Stop running scripts on <character>** turns them off again. Only the bridge's macros are removed; the rest of the card is unchanged.

How it works: the bridge adds a `{{jarScripts::…}}` macro at the very end of the character's description (JanitorAI's *personality*) and scenario. Before each reply, Lumiverse asks the bridge for those macros; the bridge runs the scripts once with what JanitorAI would give them (your last message, the message count, the character's name, personality and scenario) and returns exactly the text they added, joined to the field the same way JanitorAI joins it. Without a keyword match a script adds nothing. `{{user}}` and `{{char}}` in a script's text become your names; other macros it writes are passed as plain text.

Scripts run in a separate JavaScript interpreter (QuickJS) with no internet, files, Lumiverse or JAR Bridge access. Each run is limited in time (0.5 seconds per script, 3 seconds for all of a character's scripts) and memory (16 MB); built-in calls on huge arrays or text are refused; a script that fails is skipped and the next one still runs; one that runs for more than a second is not run again until JAR Bridge restarts. Lumiverse's install scanner finds nothing to flag in the bundled interpreter.

Limits:

- Scripts whose code is private cannot be run, because their code is not available. They are listed as closed lorebooks and can be captured and rebuilt like those.
- By default, scripts see your latest message and the bot's latest reply. Many scripts look further back, for example to tell which characters are in a scene. **Let scripts read the last 20 messages…** in the Scripts section asks Lumiverse for its chat messages permission (`chat_mutation`); once allowed, scripts get the last 20 visible messages, oldest first, each with `is_user`, `is_bot` and `role`. JAR Bridge only reads them. Lumiverse counts the greeting as a message, which can make *after N messages* stages start one message early.
- Some scripts try to remember things between replies by storing state inside the scenario. That state starts fresh every reply, as JanitorAI's documentation says it does there.
- If you uninstall JAR Bridge, turn scripts off first, otherwise the macro text stays at the end of the description and scenario. You can also delete it by hand in the character editor.
- Scripts are not offered for cards read with the experimental JanitorAI login yet.

## Experimental: your JanitorAI login instead of JAR

Under the link field, **Experimental: use your JanitorAI login instead of JAR** reads a character's public definition straight from JanitorAI, without JAR running. To get your login: on janitorai.com, signed in, press F12 → **Network** tab, reload, right-click any janitorai.com request → **Copy → Copy as cURL**, and paste that into the panel. The bridge reads only your login token from it (the request's `Bearer` token, or its cookie). Choose **Save login**, then **Preview the link above with my JanitorAI login**. The card opens in the normal preview and imports the same way. (Copying the `sb-auth-auth-token.0` and `.1` cookie values by hand still works too; the panel explains where. This needs the browser's developer tools, so it is a desktop method — phones have no Network tab.)

- It only reads: it never sends messages or changes your JanitorAI account.
- Only the short-lived access token is kept, encrypted in Lumiverse's per-user secret storage. It is never sent back to the browser, and **Forget** deletes it. It stops working after about an hour; paste a fresh one then.
- Requests come from your Lumiverse server through its CORS proxy. JanitorAI may refuse or flag them; the panel says so if it blocks a request.
- Hidden definitions, closed lorebooks and chat histories still need JAR. Lorebooks are not offered for cards read this way yet.

## Phone or tablet without JAR

Paste a JanitorAI character link and choose **Get card, lorebooks and scripts from rumotouchy**. JAR Bridge sends only the link to the [rumotouchy extractor](https://extractor.rumotouchy.top/), a third-party site not run by JAR or Lumiverse, from the Lumiverse server. It reads the card (hidden definitions too), every lorebook it can find, closed ones included, and script code, usually in 1–3 minutes. Review the card and choose **Import to Lumiverse**: its lorebooks are imported and attached with it, and its scripts are turned on, as with JAR. Books that are the lore of a script the bridge runs are left out so nothing is added twice. The site's entries can carry text from the character's scripts; JAR Bridge removes text found in the card or in a script it runs, script add-ons and saved state, entries without keywords, and repeats, on every import. The card lists every book and script the character links; ones that brought nothing say why (for example, a script whose code is hidden). Closed lorebooks have guessed keywords, and the site can miss entries even in public books, so review them after import. The site is unofficial and may change or go offline. Chat links still need JAR.

Without either, use **Help and import guide → Phone or tablet · card file**. The guide links to [JannyAI](https://jannyai.com/) and [DataCat](https://datacat.run/) as character-card download alternatives, depending on availability and the creator's settings. Download an actual card, then return to **Import card file**.

For lorebooks, including closed ones, the guide also links to [Sucker](https://sucker.severian.dev/). It works as a proxy in JanitorAI's API settings: chat with the character, and it extracts the card and the lorebook entries your messages trigger. Follow the instructions on its page; it only works when the creator allows proxies. Import a lorebook file from Lumiverse's World Info panel and attach it to the character there.

These sites are not presented as a way to retrieve your private chat history. For a conversation, use a JAR JSON or compatible SillyTavern JSONL export you already have, or use JAR on a computer.

## If something does not load

- **JAR cannot connect:** choose **Check JAR connection**. Open `start.bat` in the extracted JAR folder on Windows, or run `npm start`, and keep its console open on the Lumiverse server computer. Match the port printed there using **Change JAR address**. **JAR won't connect?** opens automatically after a failed connection check.
- **JAR runs on a different computer or outside Lumiverse's Docker container:** loopback points to the Lumiverse server/container. Running JAR on your browsing device does not make it reachable there. Run both in a supported local environment or import card/history files.
- **JAR is running but Chromium is missing:** run `npx.cmd playwright install chromium` in the extracted JAR folder on Windows (`npx playwright install chromium` on macOS/Linux), restart JAR, then sign in through its **Log in** button.
- **Sign-in expired:** use JAR's **log in** browser, then retry in Lumiverse.
- **JAR's browser is busy:** let its current operation finish before retrying.
- **A chat works in JAR but not here:** download it from JAR as JSON or SillyTavern JSONL, then choose **Chat history → History file**. Lumiverse limits each proxied request to 30 seconds.
- **A lorebook step fails:** keep JAR signed in and idle. If JAR has no extraction LLM set up, use **Rebuild with Lumiverse's AI** instead. If a rebuild returns no usable lorebook, try again or switch to a model that follows instructions closely. If the creator does not allow proxies, only public lorebooks are available.
- **The card is incomplete:** the creator hides the definition, so the link preview has only public details. Use **Capture hidden card with JAR…** (see below), a completed exported card, or an existing character for the conversation.
- **The save result is interrupted:** check the destination character's chats or your library before explicitly retrying. A native save can finish even if its response was lost.

## What is saved

Each card's creator notes end with `Original source: <JanitorAI link>`, using the link you pasted (with its readable name part) when there is one; the line is not added twice. Cards use Lumiverse's normal importer and retain supported definition fields, greetings (alternate greetings that repeat the first message with JanitorAI's "created by … on janitorai.com" line, are dropped; placeholder greetings such as `.` are kept), instructions, tags, card extensions and embedded character lorebooks. PNG imports preserve portraits. Public creator names and JanitorAI creator IDs supplied by JAR are retained as card attribution, including the creator's public profile link when available. Some JAR cards also carry a public SoundCloud track ID, retained as display metadata for compatible interfaces such as Janiverse.

Each history import creates **one new normal Lumiverse chat**. It retains message text and macros, speaker names, alternate replies, the selected reply, and available timestamps. Historic persona names do not automatically bind a Lumiverse persona. Native timestamps have second precision. JAR's own JSONL exporter may already trim text or group alternatives; the bridge preserves the export it receives. Raw JAR JSON imports preserve literal text locally.

Each lorebook import creates **one new World Info book** with the reviewed entries. Attaching it adds the book to the character's existing lorebooks without removing any.

Existing chats stay separate. Lumiverse's usual API, prompts, presets and other settings govern continuation. Files and serialized imports are limited to 10 MiB; malformed messages are rejected rather than silently skipped. Repeated/uncertain imports are guarded within the current page session.

## Permissions and privacy

- **CORS proxy:** accesses the selected local JAR service, and the rumotouchy extractor when you choose **Get from rumotouchy…**. Link previews can ask JAR to use its signed-in browser to retrieve the selected character or conversation. Supported service addresses are HTTP loopback (`127.0.0.1`, `localhost` or `[::1]`). Use a trusted JAR service; Lumiverse's proxy follows redirects.
- **Characters:** saves the explicitly reviewed card through Lumiverse's native importer, and adds or removes the script macros when you turn scripts on or off.
- **Chats:** saves the reviewed conversation for the character you explicitly choose.
- **World Books:** saves lorebooks and attaches them to the character you just imported (public ones automatically with the card, rebuilt ones when you choose).
- **Generation (optional):** only asked for when you choose **Rebuild with Lumiverse's AI…**. JAR Bridge uses it to send JAR's rebuild prompt (the captured closed-lorebook text and the card) to the connection you pick, once per rebuild you confirm.
- **Chat mutation (optional):** only asked for when you choose **Let scripts read the last 20 messages…**. JAR Bridge uses it to read the last messages of the chat a script runs in; it never changes, adds or deletes messages. Without it, scripts see the last two messages.

Opening the assistant or Help does not connect, request access or import anything. The first preview of a link may create/link a local JAR record (later previews reuse it), but do not send chat messages or create native Lumiverse chats/cards. Lorebook capture, rebuild and rumotouchy extraction run only after you confirm them for the previewed character; extraction sends only the character's JanitorAI link to extractor.rumotouchy.top: capture sends probe messages through JAR's JanitorAI session, and rebuild sends the captured text to the LLM configured in JAR, or, with **Rebuild with Lumiverse's AI**, to your Lumiverse connection. The bridge never runs either automatically, never reads JAR settings, credentials or session files, and never passes captured prompts to the browser, only the lorebook entries. Only supported HTTPS JanitorAI character/chat URLs are accepted; tracking parameters are removed.

Backend replies are limited to the originating account and browser document. Selected chat/character identities are checked before returning history. File previews are parsed locally; raw settings, arbitrary chat metadata and unrelated profile data are not copied into native chats. Operator installations verify the requesting account through Lumiverse's native host before accessing the shared JAR session. Personal installations additionally require an account/installation pin, provisioned only after a short-lived random challenge is acknowledged by the exact requesting owner document through Lumiverse's native session routing; unrelated users, expired proofs and cancelled requests cannot provision it. Existing personal bindings are checked without replacing them.

## Development

Install [Bun](https://bun.sh/), then run:

```sh
bun test
bun run build
```

The backend bundle includes the QuickJS interpreter ([quickjs-emscripten](https://github.com/justjake/quickjs-emscripten), MIT) used for JanitorAI scripts; there are no other runtime dependencies, and nothing is downloaded at runtime. Source and prebuilt `dist/` bundles are included. Run `bun run typecheck` to check production source against the pinned Spindle SDK. The portable tests use synthetic data and mocked host APIs; they do not need a signed-in JAR or Lumiverse server. Unfamiliar API responses fail with an error instead of creating an empty card/chat.
