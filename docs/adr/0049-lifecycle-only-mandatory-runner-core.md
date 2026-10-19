---
status: accepted
---

# Require runner lifecycle operations but not universal session APIs

All Runner Adapters must expose lifecycle start, readiness/health, stop, and capability discovery through the mandatory core. Session creation, messaging, history, streaming, resumption, and delegated task management are typed capabilities rather than required universal methods. This allows specialized or differently shaped runtimes to join the Control Plane without inventing a fake conversational session abstraction, at the cost of capability-aware call sites.

pshermes' concrete dsh, Pi, and Hermes adapters still need the features required for their intended roles. Missing capabilities must not be represented as successful operations. Detailed signatures and the minimal functional eligibility profile for each role remain to be designed.
