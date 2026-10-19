---
status: accepted
---

# Centralize approval decisions without centralizing native tool execution

For pshermes-managed sessions, default policy is to require an explicit pre-execution approval decision for every tool invocation covered by a verified native approval gate. A runner-specific Native Approval Bridge connects the native pre-tool hook or approval prompt to the pshermes Central Approval Coordinator; the coordinator evaluates configured permissions, scoped session grants, and risk policy, then either allows that single call automatically, rejects it, or requests a user approval before returning its decision. The runner itself still executes its native tools and MCP calls. This offers centralized auto/human permission UX while preserving native agent loops and direct MCP execution (ADR-0068).

"Default ask" means the harness waits for an approval decision, not that a human must manually approve every tool call. Explicit denies in any applicable system prevail (ADR-0019); temporary grants can be evaluated centrally without teaching native tools the pshermes grant format (ADRs 0026 and 0067). In an enforced integration, missing coordinator, timeout, broken transport or invalid response must fail closed rather than allow the tool to run; a failure to initialize the gate must make the runner ineligible for the centrally enforced execution profile.

Approval coverage is not assumed: a hook may cover agent-initiated tools but not direct OS/process operations, plugin initialization, privileged operations that bypass the tool API, or autonomous background effects. Until tested for each pinned native version, pshermes must not claim every possible action is intercepted. Native runtime permission policy and sandboxing still apply. Gate installation, comprehensive supported-path tests (including MCP), policy decision caching, loopback/callback correlation, latency, timeout and cancellation behavior, and treatment of unsupported or bypassing paths remain open.
