# Domain Docs

How the engineering skills should read and maintain domain documentation for `eitaar/pshermes`.

## Layout: single-context

- Root `CONTEXT.md` records the project's domain terminology and shared concepts.
- Root `docs/adr/` holds numbered architecture decision records (ADRs) affecting the whole project.
- There is no `CONTEXT-MAP.md` or per-package domain-doc hierarchy unless the repository later becomes a genuine multi-context monorepo.

## Before exploring or modifying code

1. Read `CONTEXT.md` at the repository root, if present.
2. Read applicable ADRs under `docs/adr/`, if present.
3. Use the established terminology when naming issues, components, tests, interfaces, and proposals.
4. If a proposed change conflicts with an ADR, explain the conflict and ask for an explicit decision rather than silently overriding it.

The repo may not yet contain `CONTEXT.md` or `docs/adr/`; proceed silently when absent. Do not create placeholder domain documents during setup. Let `/domain-modeling` create or update them when actual terminology or decisions have been established.

## Writing domain knowledge

- Update `CONTEXT.md` when stable domain terms or invariants are agreed.
- Add a numbered ADR to `docs/adr/` when an architectural choice and its trade-offs are decided.
- Record unresolved alternatives as questions or proposals, not as accepted facts.
- Keep high-level domain knowledge and architectural rationale in these documents, rather than duplicating them across tickets.
