# CAT Bridge 0.9.9

CAT Bridge is a Chrome and Edge side panel for Phrase TMS. It reads the assigned workflow, gathers the job’s references, and uses them to explain proposed edits. It can apply reviewed targets and run Phrase QA. Job completion takes place in Phrase.

## Review a Phrase job

Open the Phrase Jobs list and choose a file in CAT Bridge. The list shows open assignments on the current Phrase page. The extension opens the chosen editor and starts Discovery. You can also start from an open editor.

Discovery reads the editor first, including its available TM and termbase matches. After the selected reference search finishes, a job with no loaded external material offers **Add references** and **Not now**. Choosing **Not now** continues the current review. A new Discovery asks again if the references are still empty. A job with loaded material continues directly.

Each suggestion brings its segment into view in Phrase. Clicking back into a suggestion after scrolling the editor brings it back, with keyboard focus staying in the side panel. **Refresh review** rereads the live targets and their editor matches using the current references. Refresh is a preview in every working mode. A mixed job offers **Review unconfirmed** or **Review all** once. Change that choice under **More → Review scope**. A fully confirmed view starts in proofreading. A selected segment can be reviewed. For an unsaved draft CB reviews the other saved segments, resumes when Phrase saves and offers **Save draft & review** when it can identify the active draft. **View all** sits below the current decision. Three moving dots and a highlight in the status text indicate work in progress. At a decision the indicator stands still.

Drop files or folders, use **Choose files** or **Choose folder**, or enter a website, shared Drive folder or file link under **Fetch from**. **This job** lists the sources CAT Bridge read. Use **Include all** or the individual checkboxes to choose which sources the AI can use for review. Pasted instructions also have a checkbox. **References** reopens the picker during review. A change to the evidence marks pending suggestions for rechecking and keeps your edited drafts. Adding material to a Basic job enables Enhanced for that job.

**More (⋯)** opens Discovery details, **All segments**, **View changes** and Settings. A guided suggestion brings its segment into view in Phrase. Use **Restore original** in the segment list or history to recover a saved target and its confirmation state. **Finish review** returns to the job list after the final verified QA handoff. The translator controls completion in Phrase.

## Install the managed extension

Extract the managed ZIP to a folder you can keep. Open Chrome’s Extensions page, enable Developer mode, select **Load unpacked** and choose the folder containing `manifest.json`. To upgrade an existing managed installation, replace the files in its folder and click **Reload** on CAT Bridge. Reload an open Phrase editor after installing or upgrading. The managed package connects to the hosted service and signs you in through the panel.

## Start a job

Open CAT Bridge from the Chrome toolbar. The managed build starts with **Continue with Google**, with email available as an alternative. Accept the AI processing terms once per account in this browser, or choose **Use Basic Discovery without AI** to read the editor. CAT Bridge detects the active Phrase job and starts Discovery automatically. **Attach tab** is available when automatic attachment fails. Reload a job that was already open when you installed or updated the extension.

| Discovery mode | Sources |
| --- | --- |
| Basic | The editor’s segments, workflow, context notes, and available translation memory and termbase matches. |
| Enhanced | Editor resources plus the reference files, folders and links you choose. |
| Full | Editor resources, relevant assignment email and attachments, linked Drive files, and related pages on linked company sites. It finds a reply address and deadline when the matching assignment contains them. |

Set your default in **Settings**. Use the mode selector in **More → Discovery details** to change the scope for the attached job. In the managed pilot, select **Full → Connect work account** during setup or in Discovery. Choose Gmail and Drive together or grant either service on its own. Check the email address Google returns and choose **Use this account**. Full reuses this connection for the same CAT Bridge account. When several threads match, select the assignment once for the attached job. Replies are read in order, and the latest stated deadline links back to the email that supplied it. Private SharePoint and OneDrive references open with your own Microsoft access. Add the downloaded guide with **Choose files**. Use **Disconnect Google sources** in Settings to remove connected findings and stop automatic Google access.

**Choose files** or **Choose folder** reads text, Markdown, CSV, TSV, Office Word and Excel, ODT, TMX, TBX, and XLIFF references. Assignment emails saved as .eml include the message, reply address, links and supported attachments. Add one with **Choose files** even when Google sources are unavailable. Email imports, PDFs with selectable text and public HTTPS links use the connected CAT Bridge service. Add a Drive link with Drive connected to open a shared file or folder. Full follows relevant public pages from the links it finds for the job. Source cards show what was found, and the attention list identifies material that needs a different link or access. The same signed-in browser restores the job’s reference text and selections. **Save to client** makes a file available by default on new jobs for that client. When Phrase does not identify the client, choose it once for that project. **Recent & client references** also offers up to ten recently used files for manual addition. The active selection can contain ten references totaling 384 MB. Structured files and PDF/email extraction support up to 6 MB per file. Large plain-text files use an excerpt.

Keep the Phrase tab visible while CAT Bridge operates the editor. Discovery reads the project’s TM matches, termbase entries and context notes through the Phrase editor’s own lookups, without selecting segments, so Phrase does not request machine translation along the way. If a lookup is unavailable, Discovery retains the evidence it verified and reports the gap. Use **More → Refresh review** after a manual edit. Open **Discovery details → Run Discovery** to repeat the editor scan or **References → Find references** for a fresh Full search. Gmail and Drive searches run separately from editor navigation. Clear Phrase filters to include the entire available job. Expand **Inspect a segment’s references** to look up editor evidence. **Stop** cancels the scan or reference search and keeps completed findings. Use **Draft a query** or **Draft a deadline request** to prepare an editable message when Full finds a reply address. **Open in email app** opens the edited message in your mail app for sending. **Copy draft** copies it as plain text.

## Review and QA

Choose the suggested translation, MTPE or revision task, or type an instruction in **How can I help?**. The AI linguist chat stays at the bottom. Focus the field to expand it or open **Conversation** to read earlier messages. Enter sends a message and Shift+Enter adds a line. You can revoke the AI processing terms in **Settings**.

The [startup brief](backend/editor_brief.py) accompanies each AI request. It explains the assigned linguist’s role, how to use the job’s references, what counts as a justified edit, and how to report Phrase actions. Each request also includes the applicable job evidence and separate coverage for the editor scan and reference search. Expand **Why** to see each proposal’s reason and verified excerpts with their source and line where available.

| Working mode | What happens in Phrase |
| --- | --- |
| **One at a time** | Examine one editable target and expand **Why** to see its reasoning. Use Phrase discussions are checked before an editable review and again at handoff. CB checks the exact thread against the saved target, applies supported corrections in the chosen working mode and verifies the resolution in Phrase. A pending approval or ambiguous instruction appears as one question. **Leave open** keeps it visible in the handoff. Manual replies to a client remain with the translator.

Equivalent Phrase repetitions can start with different target text. CB groups reviewed occurrences that need the same final wording and verifies each resulting target and confirmation. A conflicting decision is shown with the affected segment numbers. During QA, CB follows up on new or remaining findings and asks when another edit would repeat an unsuccessful attempt.

**Apply & confirm**, **Keep & confirm** or **Leave open**. **View all** is available for comparing suggestions. When the review is complete, choose whether to start native QA. |
| **Semi-automatic** | CAT Bridge writes supported changes as drafts. One approval confirms the reviewed, eligible targets, including correct existing translations. It then runs Phrase QA and presents fixes for approval. |
| **Fully automatic** | CAT Bridge applies supported corrections, confirms reviewed targets and checks native QA. Uncertain decisions and editor conflicts go to **Needs review**. |

After sign-in and Discovery, **Not now** continues directly to suggestions. Choose a working mode once or save a default in Settings. Jobs without workflow steps use Translation. For a custom workflow, CAT Bridge drafts empty targets and checks filled ones. Readable jobs support preview. Applying requires editor-confirmed write access. In **Settings → Review settings → Repetitions**, choose grouped or individual review. Grouping uses Phrase repetition markers and matching context and proposed targets. Confirmation checks the actual outcome for each affected occurrence. A review only accepts existing targets that have an explicit assessment. In Full Discovery the assistant can check a short public name or term and cite a retrieved passage in **Why**. Unresolved research stays open.

**Apply & confirm** saves the original locally, verifies the written target, then confirms the segment. **View changes → Restore original** restores the target and its recorded confirmation state, including observed repetitions that Phrase changed along with it. Confirmation can propagate to repetitions and write to a writable translation memory. Restore recovers recorded editor targets and their confirmation state. A translation already written to the project memory may remain there. If the live target has since changed, review it against the original before restoring. Expand **Compare targets** to reopen an edited row and inspect its original **Why**. Use **Clear history** in the same panel to remove the saved copies for the job. For a draft, **Confirm selected** and **Confirm applied edits** are still available.

**Run Phrase QA** uses the warnings pane inside Phrase. CAT Bridge reads the findings, loads additional results when available, and prepares eligible target fixes. After applying QA fixes, it reruns Phrase QA and verifies the result before confirming the affected targets. A warning can be accepted as a project exception when CAT Bridge can cite the exact supporting project rule or approved term and verify the native Ignore action after a rerun. Unresolved and newly flagged work stays available in Phrase. QA can correct already confirmed targets. Edits to text beside known inline tags are available when the exact bounded change preserves the tags. Locked, read-only and incompatible rows remain available as Discovery context. **Ready for your review** requires full coverage of the job, confirmed targets and no unresolved findings.

During QA, **Apply fix & confirm** writes a proposed target and checks it in Phrase. **Ignore** marks one native finding. **Ignore all identical** shows the count of eligible findings with matching text, value and context. **Skip** keeps a finding open for this session and moves to the next one. Changed text is reviewed again. Phrase permissions control which findings can be ignored. The final review reports skipped findings and lets you return to Jobs.

In chat, **Resolve QA issues and comments** starts Phrase QA and follows up on open findings and discussions using the current working mode. **Resolve the comment on segment 4** checks what the commenter requested against the saved target and asks for a decision if needed. If you have already handled the request yourself, **Mark the comment on segment 4 as resolved** closes the chosen thread and verifies its status in Phrase.

Chat can also refresh Discovery after a saved edit, reveal a named segment, or confirm selected, applied, or numbered segments. For example, ask “Could you confirm the targets we just applied?” CAT Bridge shows the intended segments and reports the count Phrase verifies.

## Local test bundle

Unzip the local test bundle into a folder you can keep. Go to `chrome://extensions` or `edge://extensions`, enable Developer mode, select **Load unpacked**, and choose `catbridge/extension`. When updating an existing unpacked install, replace its files and reload the extension.

Basic and local reference reading work with the extension alone. To try links or AI through the local service, run `START-WINDOWS.bat` from the bundle with Python 3.10 or later. Keep the terminal open and pair once from the extension’s **Settings** using its current token. Use **Test and use key** in Settings for live AI: an Anthropic key (`sk-ant-…`) selects Claude, an OpenAI key selects OpenAI. The service environment can supply `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` instead. The key test submits a synthetic prompt. Install `pypdf` in this Python environment to enable PDF extraction. The terminal also prints the link for the synthetic practice job.

## Managed deployment

Managed builds use an HTTPS CAT Bridge service and an Auth0 native application with Universal Login. Enable the `google-oauth2` connection for **Continue with Google** and `Username-Password-Authentication` for **Use email**. Basic Discovery is available before sign-in. Enable Authorization Code with PKCE. Set the provider’s access-token audience and allow `https://<extension-id>.chromiumapp.org/signin` as a callback. Use RS256 and the issuer’s published JWKS. [Auth0 native PKCE flow](https://auth0.com/docs/get-started/authentication-and-authorization-flow/authorization-code-flow-with-pkce) · [Chrome Identity API](https://developer.chrome.com/docs/extensions/reference/api/identity)

| Service environment variable | Value |
| --- | --- |
| `OPENAI_API_KEY` | Operator-owned OpenAI API secret, entered on the service only |
| `CATBRIDGE_MODEL` | Responses API model for the operator’s OpenAI project. Defaults to `gpt-6.2-astra` at medium reasoning effort. |
| `ANTHROPIC_API_KEY` | Operator-owned Anthropic API secret for the Claude provider |
| `CATBRIDGE_PROVIDER` | `openai` or `anthropic` when both keys are present. With only `ANTHROPIC_API_KEY`, Claude is used. |
| `CATBRIDGE_CLAUDE_MODEL` | Claude model. Defaults to `claude-opus-5-5`. |
| `CATBRIDGE_CLAUDE_EFFORT` | Claude effort: `low`, `medium`, `high`, `xhigh` or `max`. Defaults to `high`. |
| `CATBRIDGE_OIDC_ISSUER` | Auth0 issuer with trailing slash |
| `CATBRIDGE_OIDC_AUDIENCE` | Registered API identifier |
| `CATBRIDGE_OIDC_CLIENT_ID` | Native application’s public client ID |
| `CATBRIDGE_EXTENSION_ORIGINS` | Exact released `chrome-extension://<id>` origin |

Build the managed container with `docker build -f backend/Dockerfile .`. Run it behind the hosting provider’s HTTPS ingress and use `/health` as the health check. The bundled configuration uses a single worker with a shared in-process rate limit. Use a shared rate limiter before scaling to multiple instances. Configure API spending limits in the operator’s OpenAI project. Account session tokens are checked per request. The managed service keeps project material in memory while it handles the request and uses responses with cache disabled.

For initial hosting setup, set `CATBRIDGE_SETUP_MODE=1`. The service returns its setup state at `/health` and rejects project requests until you remove that setting and deploy with the live settings above. Keep `OPENAI_API_KEY` in the hosting provider’s secret environment.

Set `CATBRIDGE_SETUP_CHECK_AI=1` for one deployment to check the configured model with a synthetic post-edit. In serving mode the background check also verifies that the identity provider publishes a signing key. Set the flag to 0 after verification.

For a keyless pilot ZIP, set the public build variables `CATBRIDGE_HOSTED_API`, `CATBRIDGE_OIDC_ISSUER`, `CATBRIDGE_OIDC_AUDIENCE`, and `CATBRIDGE_OIDC_CLIENT_ID`, then run `python scripts/package.py --managed`. This builds just the extension and defaults to the fixed pilot identity.

- Pilot extension origin `chrome-extension://blmmebeolggmmhpdhpilacdjacgomjjc`
- Pilot sign-in callback `https://blmmebeolggmmhpdhpilacdjacgomjjc.chromiumapp.org/signin`

Use the registered extension’s base64 DER public key in `CATBRIDGE_EXTENSION_PUBLIC_KEY` for the store identity. The build prints the extension origin and sign-in callback. The managed pilot includes its registered public Google Chrome Extension client ID. For a different extension identity, supply the matching `CATBRIDGE_GOOGLE_CHROME_CLIENT_ID`. Enable the Gmail and Drive APIs in that Google Cloud project and allow the work account in the OAuth audience while testing.

The Chrome Web Store ZIP has `manifest.json` at its root. For a managed release, test with the final extension ID, configured OAuth app, and a permitted live job. Publish the [data handling notice](PRIVACY.md) under your product domain and complete the store listing and any Google OAuth verification required by your scopes before opening the managed build to users. [Chrome Web Store publishing](https://developer.chrome.com/docs/webstore/publish) · [Google API user data requirements](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)

## Verification

Run the service tests with `python -m unittest discover -s tests -p 'test_*.py'` after installing `backend/requirements-hosted.txt`. Use `node tests/core.test.js` for editor permissions and attachment checks. Install `tests/requirements.txt` and `python -m playwright install chromium` to run the unpacked extension and browser fixtures with `python tests/browser_test.py` and `python tests/adapter_test.py`. They use synthetic jobs, responses, references, and account sessions. GitHub Actions runs these checks and builds both ZIPs from the tested source tree.
