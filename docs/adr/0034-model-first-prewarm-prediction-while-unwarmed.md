---
status: accepted
---

# Run prewarm prediction for unready targets on each relevant conversation turn

The Control Plane uses the configurable JEV/D1-style prediction model directly at each relevant user turn, rather than gating model invocation behind a separate rules-based prefilter. Predictions target runners not already ready for the mapped model or role. Once the selected harness is successfully started and ready, pshermes stops repeating *startup/prewarm* prediction for that target until it becomes unavailable or is released. This reduces missed early signals at the cost of classifier usage during the lead-up to warmup, while avoiding redundant repeated predictions after it succeeds.

No speculative task or model session runs as a result of the prediction (ADR-0029). A separate unresolved question is whether eviction decisions may request a fresh model prediction after a runner is warm: existing ADR-0031 requires adaptive eviction, but this decision does not authorize continuous redundant startup classification for already-ready targets.
