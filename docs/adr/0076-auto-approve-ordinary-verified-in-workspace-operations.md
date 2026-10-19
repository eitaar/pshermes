---
status: accepted
---

# Auto-approve ordinary workspace-confined operations

As its initial default deterministic policy, pshermes automatically approves ordinary file reads and writes whose effects are verifiably confined to the active working directory. Operations outside that boundary require a human approval unless a more specific, authorized explicit rule applies. This favors uninterrupted coding-agent work while accepting that ordinary in-scope edits can still be mistaken.

Being inside a workspace is not itself a blanket authorization: an explicit deny still wins, and protected credentials, actions with external effects, command execution whose full effects cannot be established, indirect paths, symbolic links, or unknown side effects must not be silently classified as ordinary file operations. Unclassifiable effects are escalated to an explicit user approval (ADR-0080), and the workspace basis for a delegated child is that child's own working directory (ADR-0083). This is not inherited authorization to modify paths outside a parent's existing grant. Configured protected resources within the workspace require explicit human approval instead of routine automatic approval (ADR-0085). Delegation to a previously unauthorized child workspace requires its own approval (ADR-0084). Resource classification and workspace-canonicalization details remain open. Central decisions remain effective only on verified native approval-gated paths (ADRs 0069 and 0079).
