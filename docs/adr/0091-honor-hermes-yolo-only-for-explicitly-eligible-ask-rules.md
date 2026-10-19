---
status: accepted
---

# Automatically satisfy only explicitly eligible central Ask rules in Hermes YOLO mode

For a verified Hermes session with YOLO enabled, pshermes may auto-approve a central Ask decision only when the specific deterministic central policy rule is explicitly designated as YOLO-eligible. Central policy denials and native runtime denials always prevail (ADR-0019); requests concerning protected resources (ADR-0085), unauthorized workspace delegation, and other human-required categories do not become YOLO-eligible merely because the mode is on. This chooses selective autonomy over both blanket YOLO approval and wholly ignoring the mode.

YOLO eligibility is a property of the rule and bounded request context, not a generic grant shared with other harnesses or sessions. Automatic decisions must still be correlated, auditable where storage works, and passed through an effective pre-execution native approval gate; if Hermes' own YOLO mechanism skips that gate, pshermes must not misrepresent the operation as centrally approved. No automatic human-approval bypass is assumed for native execution paths lacking verified hook coverage (ADRs 0069 and 0079).

Curated low-risk eligible rules will ship by default (ADR-0095), while the exact entries and UI overrides still require definition. Top-level YOLO is a separate pshermes-wide execution profile with explicit central policy bypass (ADRs 0096–0097); this ADR defines only Hermes session YOLO while the ordinary central approval profile is active. Native hook compatibility and whether a Hermes session can change YOLO state mid-run remain open.
