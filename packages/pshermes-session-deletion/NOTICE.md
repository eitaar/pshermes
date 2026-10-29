# Notices

`@pshermes/session-deletion` is a private, modified copy of
[pshermes-session-deletion](https://github.com/Lzcdebear/pshermes-session-deletion)
by 陆知辰 (Lzcdebear), used and modified under the MIT License in `LICENSE`.

- Upstream version: `0.5.3`
- Upstream commit: `68e16871573be29b23cd6b598a7d006c1e6b13cb`
- Upstream license: MIT (retained in `LICENSE`, with a modification notice added)

## What was taken

`host.js`, `cordis.patch.yml` and `icon.svg`, plus the Host test suite, are
derived from that commit. The Host file operations (session artifact removal,
workspace accounting, projection checkpoints, descendant lineage walk and
`api-session/removed`) are still substantially upstream code.

## What was changed or removed

- The Client half (delete menu, confirmation dialog, bulk-delete button) was
  removed; dsh's own Archive action is the only trigger.
- Routes moved behind the Host's authenticated `connection.fetch`, under
  `/api/pshermes/session-deletion/`.
- Managed Pi conversations are delegated to this repository's awaited deletion
  coordinator before any native dsh cleanup.
- Additional refusal and retry handling, and Pi-specific regression coverage.

The detailed list is in `UPSTREAM.md`. Bug reports about the upstream project
belong upstream; this copy is not published, redistributed or offered as a
substitute for it.
