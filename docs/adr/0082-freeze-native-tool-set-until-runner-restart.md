---
status: accepted
---

# Freeze eligible tool and plugin capabilities for the lifetime of a runner

For centrally enforced execution, pshermes fixes the active runner's executable tool/plugin set to the capabilities validated at startup, instead of admitting additional tools through dynamic hot-registration. A newly installed or declared capability becomes available only after a restart-time validation of approval coverage and native permissions. This favors deterministic enforcement over immediate plugin flexibility.

The frozen boundary must be enforceable through the runner; if a tool or plugin can dynamically become usable despite this restriction, pshermes cannot truthfully claim covered execution and must refuse the centrally enforced profile or contain the uncovered path under ADR-0079. Existing sessions and running child tasks should not be automatically cancelled simply to refresh the tool list. Reliable native plugin change detection and configuration drift response remain to be tested.
