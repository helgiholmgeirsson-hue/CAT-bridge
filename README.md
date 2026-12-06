# CAT Bridge 0.5.0 — Basic Discovery in Phrase

CAT Bridge reads the workflow assigned in Phrase and uses it to guide the AI. It presents one question at a time when it needs a choice about scope, authorization, or a linguistic decision. Each suggestion shows the source, current target, and editable proposed target. Expand **Why** to see the explanation and supporting excerpts. CAT Bridge checks quoted excerpts against the supplied segment, references, QA warnings, or workflow guide.

Choose **Apply & next** to write the current edit, or **Skip** to keep it for later. **View all** offers **Apply selected** and **Apply all**. Phrase segment confirmation is a separate action. Use **Confirm selected** or **Confirm applied edits** to review and confirm the intended segments. Job completion is handled in Phrase.

## Start with Discovery

Load the `extension` folder in Chrome or Edge, open a Phrase job, and click CAT Bridge’s toolbar icon. Chrome grants access to the Phrase editor during installation. Reload jobs that were open before installing or updating the extension. Use **Attach tab** if the panel needs help finding the job.

**Basic Discovery** runs locally as soon as the job attaches. It scans the current editor view, visits the source segments, and reads the available TM, termbase, non-translatable hits, and context notes. No backend or API key is required. The panel reports segment coverage and verified match checks. If filters limit the view, clear them in Phrase and choose **Run Discovery**. Use **Stop** to return partial results.

Expand **Inspect a segment’s references** and enter its number to see what the assistant found. When you request AI assistance, the available evidence for the selected segments travels with the job brief. A verified excerpt from that evidence can appear under **Why**. Discovery itself does not change targets, confirm segments, or change the job status.

## Live AI setup on Windows

You need Python 3.10+, Chrome or Edge with Manifest V3 side panels, and an [OpenAI API key](https://platform.openai.com/api-keys) with API billing enabled. Unzip the entire archive into a folder you can keep.

1. If this is an upgrade, close the earlier backend window. Replace the files in the folder you loaded from, reload CAT Bridge on the browser's Extensions page, then reload the open editor. For a first install, go to `chrome://extensions` or `edge://extensions`, enable Developer mode, select **Load unpacked**, and choose the `extension` subfolder.
2. Run `START-WINDOWS.bat`. Keep the terminal open and copy its pairing token.
3. Switch to an open Phrase job and open CAT Bridge from its toolbar icon. In **Setup**, paste the pairing token and select **Connect**. Paste your full OpenAI secret in **OpenAI API key** and select **Test and use key**. The test makes one short API request with synthetic text and displays **AI ready** when the model answers.
4. Open **Chat** and choose the preview action for the job. Choose the scope if prompted. Accept the AI processing terms on first use if your project permits OpenAI processing. The acceptance applies to future AI requests in this browser and can be revoked in **Setup**. Review and apply the edits you want.

The OpenAI API Keys page shows the full secret when you create it. The field accepts secrets beginning with `sk-`. The local backend keeps a verified key in memory until it closes. It also reads `OPENAI_API_KEY` from its environment when configured. **Test configured key** checks a key already in use. These checks may incur a small API charge.

## Practice in the demo

Open `http://127.0.0.1:8765/demo` from the backend terminal. Open CAT Bridge from the toolbar, select **Attach tab**, and pair if needed. For the offline demo, leave **Offline synthetic demo** selected in Setup. Select **Preview demo edits** in Chat to get four sample corrections. To try the real provider with synthetic segments, add a key in Setup, set **Demo editor provider** to **OpenAI API**, and select **Preview demo with OpenAI**.

Select **Run demo QA** in Chat or QA. Before applying the mock corrections, the synthetic QA produces three issues and initially shows two. Click **Show more** to load the remainder. After applying sample corrections and rerunning QA, one punctuation warning remains. Use **Go to issue** or **Ignore…** to record a justified exception in the demo. To test segment confirmation, clear filters and enter `confirm all segments`. The demo excludes locked and tagged rows. Reload the page and reattach to reset it.

Other demo commands: `show unconfirmed`, `clear filters`, `apply all`, `run QA`, `confirm all segments`. The Segments tab supports basic keyword filters and manual selection. `Stop` prevents subsequent batch actions and cancels the client-side AI request; an already dispatched browser action or provider request may still complete. There is no background job runner.

## Phrase TMS test

Local scanning, manually supplied proposals, application, segment confirmation and native QA work without the Python backend or an API key. Start with a permitted training job.

1. Open the job in the Phrase web editor and open CAT Bridge. The panel starts Discovery after attaching. Use **Attach tab** if Chrome withholds the tab address and the panel needs to find the authorized editor frame.
2. Select **Scan editor view** to read virtualized rows beyond the viewport. The panel reports how many rows it captured and returns the editor to its previous scroll position. Clear Phrase filters to scan the entire available job view. A scan can be stopped and reports a partial result if the captured count differs from the editor's count or when it reaches 5,000 rows or 30 seconds. **Reveal** brings a segment from the scan into view.
3. **Chat** offers **Preview translations**, **Preview post-edits**, or **Preview revision edits** based on the workflow in the editor header. The assistant includes the assigned workflow, languages, scan scope, and captured Discovery evidence for the requested segments. The assistant offers scope choices when there is a selection or the current view exceeds 30 editable rows. Use **Draft target** and **Add to preview** to supply a replacement locally. Edit a suggestion and expand **Why** to review its reasoning and references.
4. The writer handles unlocked, unconfirmed plain-text targets in Accepted jobs, including blank targets. It checks the current row and selection, applies the replacement, then reads the target back after closing the input. If a target is stale or verification fails, the batch stops at that row and leaves the remaining proposals available. Verification covers the editor state, including whitespace. Reopen the training job to check server persistence. Tagged, confirmed, locked and unknown-state rows remain available for reading and review.
5. To confirm a reviewed target, select its segment in **Segments** and choose **Confirm selected**. **Confirm applied edits** uses the targets CAT Bridge has applied and verified in this attachment. The bridge checks the row and its reviewed text before and after confirmation. Phrase applies its translation memory and repetition settings. If a filter hides the row after confirmation, the bridge stops the batch and identifies the segment to inspect.
6. Select **Run Phrase QA** or type `Run QA` in Chat. Use **Go to segment** to open a warning, and **Show more** when Phrase offers additional results. **Preview QA fixes** sends editable targets with their relevant warnings when you request AI assistance. Review native warnings on locked, confirmed or tagged segments in Phrase. Rerun QA after applying edits.

For layout troubleshooting, select **Setup → Phrase diagnostics → Generate report**. The report includes element types, positional paths, attribute names and editable flags. It excludes copy, URLs, credentials, class values, HTML and screenshots. **Inspect next clicked element** intercepts the chosen click and reports its structural ancestors. Escape cancels.

For a different accessible layout, **Manual read mapping** accepts CSS selectors. Match `row` to repeated containers and match `id`, `source`, `target`, `locked`, `unlocked`, `confirmed` and `unconfirmed` relative to the row. Supply separate positive selectors for the two lock and confirmation states. **Reset map** restores built-in reading on supported jobs.

## API configuration

The local backend reads `OPENAI_API_KEY` from its environment; it never sends the key to the extension. Set the key using a secure method appropriate to your OS. For a temporary PowerShell session, enter the key interactively:

```powershell
$secret = Read-Host "OpenAI API key" -AsSecureString
$env:OPENAI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
$env:CATBRIDGE_MODEL = 'gpt-4.1-mini'
py -3 backend/server.py
```

The default model is configurable. Choose an available model supporting Chat Completions JSON mode. Each AI request covers up to 30 segment pairs, the instruction, limited chat history, and relevant reference or CAT evidence. If the model asks a question, selecting a choice sends that answer with the same segment context. The provider's processing and retention policies apply. The local integration tests exercise the provider request and response with synthetic fixtures. **Test and use key** checks your installed backend and API account before replacing the active key.

## Architecture and basic security

- Browser extension (`extension/`): MV3 toolbar action, side panel and isolated content adapters. Host access covers the exact Phrase editor host and the loopback backend. The automatic content script is limited to Phrase editor job paths.
- `phrase-connection.js`: pairs the tab's job ID with the editor frame and addresses that document specifically. `phrase.js` reads the assigned workflow, native rows and inline tags, and uses the editor's target and QA controls.
- `content.js`: diagnostics, manual mapping, and message routing. Target writes, segment confirmation, and QA actions use the built-in Phrase layout. QA ignore and filter commands are available in the synthetic editor.
- `panel.js`: session chat state, one-question-at-a-time task flow, scan results, proposal preview and sequential batch apply. State lives in panel memory. Editing through the preview uses the existing Phrase editor access and makes no backend request.
- `backend/server.py`: local HTTP server on loopback only, per-launch bearer token and extension-origin validation, request size and output checks, no content logs, fixed HTTPS API endpoint, no model tools. Local loopback is HTTP (not HTTPS); token is in process/panel memory. No remote service operated by CAT Bridge. Backend and browser authentication on a real extension install remain to be verified. No encrypted disk storage because project content is not deliberately persisted. Browser/OS memory and crash capture are outside this prototype's control.
- Basic security is not enterprise security. The prototype is not audited, certified, penetration tested or appropriate for confidential production data. There is no automatic client permission discovery or organization-level data policy yet. Before production: pin extension origin to the installed ID, strengthen per-job isolation and request authorization, verify save and conflict handling, add a proper credential store and approved filesystem access, support signed distribution and provider/client policy enforcement.

## Tests

- `node tests/core.test.js` — eligibility, placeholder restrictions, host checks, and frame selection with a mocked Chrome API. Covers hidden tab addresses and multiple or unverified editor frames.
- `python tests/test_server.py` — request validation, synthetic corrections, local pairing, API request formatting, a sample provider check and follow-up handling. The API responses use fixtures.
- `python tests/adapter_test.py` — browser integration for the synthetic editor, the Phrase-layout fixture and the real side panel with mocked responses. Covers Discovery coverage, delayed and stale CAT results, exact target read-back, edit review, confirmation, and native QA.
- `python tests/browser_test.py` — tests the unpacked extension in Chromium. A synthetic Phrase shell and editor frame exercise attachment, automatic Discovery, loopback pairing, a simulated model response, reviewed edits, confirmation, native QA and reopening the job.

GitHub Actions runs these checks and packages the same commit when they pass. To run the browser checks locally, install the test dependencies with `python -m pip install -r tests/requirements.txt` and install the matching browser with `python -m playwright install chromium`. Set `CHROMIUM` to an extension-capable browser executable to use that browser instead. The tests use synthetic data and work with the API key unset.

## Development roadmap

1. Validate attachment, scanning, automatic editing and persistence end to end on a permitted Phrase training job. Check how Phrase reports the assigned workflow across translation, MTPE and revision.
2. Verify native QA and segment confirmation from the installed extension on a training job. Test large warning lists, repetition settings, and inline tag round trips.
3. Conversational action registry and scoped approval, settings changes, complete batches, independent linguistic QA, cultural assessment and client/target audience profiles.
4. Approved local folder search and file parsing, resource discovery, terminology, TM and project-wide context. Optional MXLIFF/MCP where authorized; never a dependency. Advanced cybersecurity and desktop application later.
