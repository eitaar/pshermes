---
status: accepted
---

# Wait for active native tool calls to finish before changing global YOLO modes

When the user requests a Top-level YOLO ON or OFF transition while a native tool call is running, pshermes defers changing affected runner permissions until that call has ended and a verifiable safe boundary has been reached. This avoids changing the rules halfway through a command or MCP operation, accepting that a long-running operation may delay the global transition. It is a refinement of verified live transitions in ADR-0101, not a general demand to restart native harnesses.

During the transition, new managed work admission remains blocked under ADR-0102 so that sessions do not begin under a mixed mode. A tool already in flight is governed by the mode and permission state in effect when it began; transition staging does not retroactively approve or revoke it. A runner with an unknown in-flight outcome does not count as at a verified safe boundary merely because the UI stopped streaming.

If an in-flight tool call does not reach the safe boundary within a bounded timeout, abandon the proposed mode transition without cancelling or retrying the tool call (ADR-0109). How to recognize safe points across parallel tool calls, the exact configured maximum wait, and transition cleanup remain open.
