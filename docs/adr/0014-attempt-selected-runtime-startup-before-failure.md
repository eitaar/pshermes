---
status: accepted
---

# Attempt to start the selected local runtime and report repeated failures

When the selected runtime is not running, pshermes should try starting that specified runtime locally rather than treating an initially inactive process as an immediate permanent unavailability. If repeated startup attempts fail, notify the user. This keeps the user's selected runtime central to the operation while reducing the need for manual startup.

The number and spacing of attempts, the definition of repeated failure, and whether pshermes then automatically switches to a different runtime remain open. The automatic-fallback answer from Round 3 is interpreted together with the user's more specific startup-first note; it must not be taken as a settled authorization for silent runtime substitution.
