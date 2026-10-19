---
status: accepted
---

# Apply central approval policy edits to subsequent intercepted tool calls

In the ordinary centrally enforced profile, validated central approval policy changes take effect when the next native tool invocation is intercepted, including inside a currently active agent session or child task. This enables policy corrections and new restrictions without waiting for a native runner restart, trading a completely fixed per-session policy for administrative responsiveness. Explicit Deny changes also apply to subsequent calls (ADR-0019); already-started tool effects are not retroactively undone.

A native request's result must correspond to a specific validated policy revision. Changes while an approval is still pending must not let an old UI action authorize a request against a now-denied rule: the coordinator revalidates a pending decision against the current rule set before release. Existing session grants may authorize only actions still allowed by the current applicable policy; neither grants nor Hermes YOLO override a newly applicable explicit denial. In active Top-level YOLO central allow/ask/deny rules are bypassed (ADR-0097), so updated rules do not gate its tool calls until returning to the ordinary profile. The exact atomic revision storage, policy publication failure behavior, and live UI explanations remain open.
