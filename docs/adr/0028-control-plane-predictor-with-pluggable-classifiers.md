---
status: accepted
---

# Predict upcoming delegation in the Control Plane using pluggable classifiers

pshermes owns speculative prewarm prediction outside dsh, Pi, and Hermes agent loops. It may use JEV-style classification, a D1 predictor, or other configurable lightweight predictive models to estimate demand and decide when to prepare a runner. This improves latency without coupling each native agent to the prewarm policy. A prediction is advisory only: it may start or release an unused runner, but must never silently execute the predicted user task.

The existing Jev Skill Router classifies skill relevance; it is not itself an implemented pshermes prewarm predictor. Any JEV reuse requires an appropriate task-to-runner predictor interface. Predictor model selection, operating cost, failure behavior, and threshold calibration remain open.
