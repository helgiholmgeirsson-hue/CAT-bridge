# CAT Bridge data handling

Basic Discovery reads the open Phrase job in the browser. It uses segment text, job metadata, translation memory results, terminology, and context notes. These findings are held in the side panel for the attached job. Detaching, navigating to another job, or closing the panel clears this session material. CAT Bridge stores discovery preferences and the version of the AI processing terms you accepted in the browser.

Change history stores the target before the first CAT Bridge edit, its segment identity and confirmation state, and the text needed to verify a restore. These copies stay in the browser and are scoped to the attached job and, for managed builds, the signed-in account. Use **Clear history** to remove them for the current job or clear the extension’s browser data to remove all saved originals.

Enhanced reads the files, folders, and links you choose. Most local reference files are read in the browser. The connected CAT Bridge service retrieves public web links and extracts text from PDFs. Its requests to public websites use the address you provide or a relevant link found for that job. Website requests omit your browser cookies and sign-in credentials. The service holds the material in memory while it handles the request.

During Full review, the assistant can request an isolated public-name or terminology lookup. The search request contains the short public term. Relevant excerpts from cited public pages are supplied to the review.

Full can use Google read access you grant separately for Gmail and Drive. It looks for assignment messages and related references using identifiers from the attached job. It uses matching message excerpts, supported attachments, and linked Drive documents for the job brief. Drafts use the assignment’s reply address and remain editable until you copy them. Google manages the account token used for those requests. Disconnect the sources in Settings to clear them from CAT Bridge, or remove the app grant in your Google Account controls.

If you accept the AI processing terms and request AI assistance, CAT Bridge sends relevant segment text, job context, reference excerpts, QA findings, and recent conversation to OpenAI for that request. The app uses Google Workspace data in accordance with the Google Workspace API User Data and Developer Policy, including the Limited Use requirements. CAT Bridge uses Google reference excerpts to assist with the user's translation work. [Google Workspace data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) · [OpenAI API data controls](https://platform.openai.com/docs/guides/your-data)

Managed sign-in uses the provider configured by the CAT Bridge operator. The extension keeps the active session token in browser session storage and records AI consent separately for each managed account on that browser. The service checks the token and request limits before processing managed requests. It does not persist job content or write it to request logs. Sign out in Settings to clear the session token and reference session. Revoke AI permission in Settings to stop future AI calls until you accept the terms again.

Use CAT Bridge with project material you may process under your agreement with the client. Your organisation and the connected providers can apply their own access and retention policies.
