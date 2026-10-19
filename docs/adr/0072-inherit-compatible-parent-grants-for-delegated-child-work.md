---
status: accepted
---

# Allow scoped session approval inheritance by active child tasks

While a parent session is active, a child task delegated from it may reuse a valid parent-session approval grant for matching tool calls if the tool, action, resource boundary, time limit, and runtime-specific restrictions all remain satisfied. This reduces duplicate prompts when work crosses from Hermes to Pi or another native runner, at the cost of tracking grant provenance across delegation boundaries.

Inheritance does not widen the grant, make previously denied actions available, or bypass a child runner's own applicable deny policy. Evaluating an ordinary child file operation against the child's working directory (ADR-0083) does not enlarge inherited grants; delegation to a child workspace outside the parent's approved set requires its own authorization (ADR-0084). An inherited grant is evaluated centrally for each intercepted native call, and independent parents never share grants by default. A child is not given unrestricted credentials merely because it inherits the parent's approval. A session-wide permission to delegate into a particular workspace is tracked separately from operation-specific inherited tool grants (ADR-0090). Restart invalidates inherited parent approvals rather than silently reissuing them to child tasks (ADR-0094). Child tasks already running at the parent's closure may use an existing matching grant for a bounded continuation under one configurable post-close hard cap (ADRs 0114 and 0117). No new child inherits from a closed parent, and Control Plane restart still expires such permissions (ADR-0094).
