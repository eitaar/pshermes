# Upstream provenance

- Repository: https://github.com/Lzcdebear/better-dsh-session-deletetool
- Commit: `68e16871573be29b23cd6b598a7d006c1e6b13cb`
- Upstream version: `0.5.3`
- Local version: `0.5.3-pshermes.1` (`private: true`)
- License: MIT; upstream copyright is retained in `LICENSE`.

The existing Host/Client implementation and Host tests are retained in this
local derivative. No GitHub fork, upstream issue, PR or publication was created.

## Local changes

- Register HTTP routes through the Host's authenticated Connection service,
  under `/api/better-dsh-session-deletetool/`, instead of raw webServer routes.
- Delegate a single managed Pi target to the adapter's awaited
  `pshermesSessionDeletion.remove(id, removeDisplay)` coordinator before any
  native dsh cleanup. Fail closed without it, for mixed Pi/descendant selections,
  and for unsupported Hermes ownership.
- Make Pi display cleanup strict and let the coordinator publish completion.
- Expose stored pending Pi deletion headers in inspect/catalog for retry after
  the display artifact has disappeared.
- State the additional Pi deletion scope in both confirmation dialogs.
- Build the fixed bulk-button SVG with DOM APIs instead of an HTML assignment;
  remove its unused React renderer and avoid the special `require` parameter.
- Add Pi ownership, real-storage restart and isolated-browser regression coverage.

Native dsh deletion otherwise retains upstream behavior and known limitations.
A future upstream update must recheck the handler adaptation, owner hook ordering,
Client slot contract, and JSONL backend's pinned `locate(header)` hook.
