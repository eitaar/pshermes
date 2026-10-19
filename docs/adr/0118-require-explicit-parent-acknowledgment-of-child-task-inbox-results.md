---
status: accepted
---

# Mark child task results handled only after an explicit parent acknowledgment

A child task's completed outcome is retained in its durable Task Inbox until its originating parent runtime explicitly acknowledges receipt of that particular result. Successfully delivering a notification or reference, showing the result in the UI, or pushing an event over a native transport does **not** automatically mark the result handled. This favors reliable eventual consumption over a simpler delivery-implies-consumption rule, accepting the need to track acknowledgments and duplicate delivery.

Acknowledgments must be correlated to a stable task/result identity and originate from the intended parent context; a duplicate acknowledgment must not consume unrelated results. The inbox may re-notify or redeliver an unacknowledged result, but doing so must not re-run child execution or repeat its side effects (ADRs 0011 and 0025). Parent closure and lazy reconnection do not erase pending results; separate retention policy governs how long they remain available.

Once explicitly acknowledged, full result content remains available within time-and-quota retention bounds, clearly marked as handled (ADRs 0122 and 0124). Unacknowledged results are not silently discarded by acknowledged-result quota cleanup. The exact acknowledgment protocol, acknowledgment loss/crash handling, optional user review and retention duration/cleanup remain open.
