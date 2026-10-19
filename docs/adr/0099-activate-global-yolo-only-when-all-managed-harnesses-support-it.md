---
status: accepted
---

# Make pshermes-wide YOLO an all-or-nothing mode across Pi, Hermes and dsh

Top-level YOLO counts as **active** only when every managed harness type can honor its requested unrestricted behavior and the required runner instances have adopted that behavior. pshermes does not silently offer a mixed profile where one harness is unrestricted and another still uses ordinary approvals. The alternative of partial application was rejected because it would make the name and user expectations misleading.

The user's premise is broadly supported by known surface capabilities: Pi has no built-in permission popups unless extensions add them; Hermes exposes YOLO/off; dsh exposes a YOLO/unrestricted preset. These facts do **not** settle whether a particular installed version supports a safe live switch, whether a third-party Pi extension can restore a restricted policy, or whether native sessions currently in progress can adopt the profile without disruption. Consequently all-or-nothing compatibility remains a real activation requirement, not a hypothetical to discard.

If any runner cannot adopt or validate the mode, pshermes must not report global YOLO as active. The Control Plane prefers native live transitions for existing sessions when verifiably supported (ADR-0101). On incomplete application, it attempts to roll back every already-changed runner (ADR-0102) and does not announce global active state. Persistent YOLO restoration failure after startup blocks new work rather than falling back to ordinary operation (ADR-0106). Tool calls already in progress must reach a safe boundary before native mode changes (ADR-0105). Stopped but installed runners are automatically started for validation before global activation (ADR-0112), without resuming previous conversations. Runner startup failures still prevent all-or-nothing activation, and failed rollback containment plus native compatibility remain open.
