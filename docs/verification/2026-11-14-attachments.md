# Harness attachments (2026-11-14)

Manual browser checklist for #59. The attachment path cannot be exercised from
the command line: the WebUI uploads through its own file input and the Host
keeps no readable record of a live conversation, so every row is a browser step.

Run each row once per release in the owner profile, in a **new** conversation
per harness.

## Checklist

| # | Step | Pi | Hermes |
|---|------|----|--------|
| 1 | Attach an image and send it with no text | observed 2026-11-14 | observed 2026-11-14 |
| 2 | The user message shows the attachment thumbnail | observed 2026-11-14 | observed 2026-11-14 |
| 3 | Reload the page; the thumbnail and reply are still there | observed 2026-11-14 | observed 2026-11-14 | not run | not run |
| 4 | Ask the model to show a local image path; it renders inline | observed (Markdown note) | observed 2026-11-14 |
| 5 | Attach a file larger than 20 MB; a visible error appears and nothing is dispatched | observed 2026-11-14 | observed 2026-11-14 | not run | not run |
| 6 | Send with an attachment, then cancel the turn; the turn stops and no partial message is left running | observed 2026-11-14 | observed 2026-11-14 | not run | not run |
| 7 | After row 6, the next send is accepted (the session is not stuck busy) | observed 2026-11-14 | observed 2026-11-14 | not run | not run |

Every row was observed on the owner profile against the build from PR #77,
on both harnesses, in new conversations.

## What each row protects

- Rows 1-2: admitted attachments are recorded on the user message, not only
  consumed by the model.
- Row 3: the record is durable, not a transient render.
- Row 4: a harness reply can show an image; Hermes needs the Markdown note
  because it has no other way to know the chat renders local paths.
- Row 5: the adapter refuses oversized content before dispatch instead of
  falling back to text.
- Rows 6-7: a cancelled turn releases the session; the stuck-busy regression is
  what PR #77 fixed for a dead backend.

## Limits

Tool-result images are out of scope by decision: dsh shows them only through
its own `read_image` card, and a per-tool row in a harness conversation would be
a parity violation (#58).
