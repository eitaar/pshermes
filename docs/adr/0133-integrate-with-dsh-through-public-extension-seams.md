---
status: superseded
---

# Integrate with the dsh WebUI through public extension seams, not the agent factory

Superseded by [ADR-0136](0136-register-external-runtime-agents-without-replacing-the-native-factory.md).
The native factory still must not be replaced; registering an external-runtime
Agent beside it is now the selected route. The text below records the original
agentless decision and its rationale.

pshermes attaches to the existing dsh WebUI by creating a session with `ctx.sessions.create()`, contributing the composer and conversation view through the client Slots, and writing standard session events for the owning runtime's turns. It does not register an Agent, replace `ctx.agents.setFactory()`, or wrap `@deepseek-ai/dsh-agent-loop`.

The agent registry accepts exactly one factory and throws on a second registration; the loop package registers itself on construction. Taking that slot would put ordinary dsh chat behind pshermes' own load and failure behavior, which the fixed scope forbids. The public seams already carry the requirement: a session is created without an Agent, `ctx.sessionPersistence` accepts a writer, and `conversation.composer` (chain) and `conversation.view` (list) render a session the plugin owns. A session whose turns never enter the dsh loop also satisfies the rule that Hermes user turns must not pass through dsh inference.

Consequences follow directly. Sessions stay listable and resumable only when the plugin attaches a persistence writer and emits the standard event types; a custom event type must be marked `ignorable`, or log reads reject the session. Hermes- and Pi-owned sessions do not inherit dsh agent capabilities such as the approval bridge or steering, which ADR-0069 defers in any case. Runtime affinity is fixed at session creation because nothing rebinds it, which is the ADR-0005 guarantee obtained by construction rather than enforcement.

**Considered options.** A per-session `AgentPreset` that selects a different driver is not available: presets compose plugins inside an agent's scoped context while the loop remains the driver, and the factory slot cannot be shared. Taking the factory was rejected above. Routing all three runtimes over ACP was rejected by ADR-0064, and `dsh-acp` deliberately omits the DSH-specific presentation this milestone exists to reuse.

**Open verification.** Whether a session created this way appears in the DSH session list and sidebar, whether a plugin may publish transient `assistant/live-chunk` deltas, and whether the selected view can render an agentless session without a live Agent are checked before the first slice is claimed complete.
