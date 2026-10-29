---
status: accepted
---

# Register external-runtime Agent handles beside the native dsh factory

Hermes-owned conversations use a registered dsh `Agent` handle as their UI
control boundary. The handle forwards text input and cancellation to Hermes'
native gateway and publishes scoped status and assistant-stream events. It does
not run inference, native tools, or canonical conversation history in dsh.
The existing dsh Agent factory remains unchanged and continues to create
ordinary chats and delegated dsh work.

This supersedes ADR-0133's prohibition on Agent registration, not its prohibition
on replacing the native factory or using dsh inference as a forwarding hop.
`AgentRegistry.enter/announce` admits an already-constructed handle without
claiming the single `setFactory` slot. The earlier factory-conflict rationale
therefore did not rule out this route. Owner-authorized experiments demonstrated
standard-composer Hermes streaming, native Stop and ordinary dsh responses in
the same Host with the prototype prompt router disabled.

The alternative agentless route required both a process-wide prompt-method
replacement and a synthetic Agent stream subject. We prefer a real registered
subject and the existing controller validation/admission path, accepting the
cost of explicitly implementing the applicable Agent lifecycle. Unsupported
queueing, steering, attachments and maintenance fail rather than pretend to
provide native dsh semantics. Model and permission controls are not proof of the
external runtime's effective settings; full control synchronization is separate.

A small persistent Session Index stores the Hermes **stored** session ID, a
gateway-exposed history fingerprint and an uncertain-submission marker.
Live gateway IDs are connection-local and are not used as durable identities.
Before new input, resume verifies the stored identity, idle state and the history
exposed by `session.history`. An absent mapping for an existing transcript, unknown prior outcome,
or divergent history requires explicit recovery; it never creates a replacement
conversation or retries a submitted prompt. No transcript is replayed into
Hermes. Native lazy resume avoids its automatic interrupted-turn continuation.
This is a conservative equal-projection reconciliation gate, not proof of full
canonical-history equality: the gateway omits some raw tool outputs. Changes to
omitted data cannot be detected without an upstream native transcript digest.
A count/projection mismatch also blocks sending. Importing external history
changes remains a separate recovery operation (ADRs 0001, 0115, 0119).

For an in-flight text step, the same local index may retain a bounded
non-authoritative `{turn, text}` display checkpoint. Native events are processed
serially and the checkpoint write completes before live frames are published.
A settled cached message is flushed before removing that checkpoint. Restoring
it never creates a native message or a completed view turn: the owner settings
route exposes unavailable/recovery-required state and the UI labels the text
**outcome unknown**. The pending marker and send/rebind gates remain unchanged.
Only active-step text is copied, capped at 1,000,000 string characters and
validated before writing as well as on reopen; tool arguments and provider
reasoning are not part of this checkpoint. Unresolved checkpoints remain local
until settlement/recovery rather than being silently discarded. This is not a
general unified-event-cache retention policy or full history reconciliation.

Recovery for an unknown outcome is exactly one owner action: **discard**. It
requires an idle native session with the same stored identity, closes the
still-open durable turn as aborted (never completed or failed, never a fabricated
assistant message), records `abandoned: { at, reason: 'abandoned by user', checkpoint? }`,
clears `pending`, and re-baselines the history fingerprint to the native history
observed at that moment so the same conversation can continue. That record is a
user declaration, not native proof of non-delivery; a reply produced while the
Host was down stays undisplayed rather than being claimed as undelivered. An
abandoned turn keeps its labelled prefix in `abandoned.checkpoint`, separate from
the active turn's checkpoint, after later streaming, settlement and restart.
The closure is always flushed before committing the index, including a retry
after a failed flush. Before the index commit, a crash leaves pending true and
requires an explicit retry; after commit the discard remains effective even if
the response was lost. A partial log with unresolved tool calls is closed using the pinned SDK's own
`ToolCallRecovery` seam: a recorded `tool/call` without its result becomes the
`TOOL_OUTCOME_UNKNOWN` error result, whose model-visible text states that the
outcome is unknown and forbids blind retry. A call that only an assistant message
advertised, with no local call record, is refused instead: the SDK's
`TOOL_NOT_STARTED` repair asserts the call never started, which a remote runtime
cannot establish. Discard never invents a completed or failed tool outcome.
Both Hermes and Pi-owned views offer this discard; they share one local closure
implementation, and Pi reopens its child in recovery mode only after verifying the
same native identity, idle state, model and thinking level.

New display sessions carry the reserved `pshermes-hermes-owned` preset identity
in their header. It is not a runnable native dsh preset: without the owner plugin,
native cold activation must refuse it instead of running the cached Hermes
transcript on dsh. Older PoC sessions lacking a verified native mapping are not
silently migrated. Publication/teardown must retain the Session writer until
Agent work drains, then detach the Agent and its scope.

Creation stays inside the owner plugin: the sidebar **brand row** hosts a
conversation-mode dropdown. Its primary **pshermes** mode selects a model and
resolves the runtime through ADR-0030's explicit table; **Hermes** and **DeepSeek
Harness** are manual runtime choices. Owner-only exact routes mint the display
identity. Hermes creation records the view directory, publishes through the
same session owner and registers that conversation's Agent; model-driven dsh
creation uses the unchanged native session controller. Clients never supply an
identity, directory or preset, and native dsh blanks are never reused as Hermes
views. Ordinary **New Session** defaults to pshermes through a scoped client
adapter; explicit native preset/draft requests and the manual dsh entry retain
the native creation path. Manual conversations show their owner wordmark;
model-routed conversations keep the pshermes wordmark without changing native
ownership. A model or mode change starts a new conversation, never rebinding
the visible one; effort-only changes remain within that conversation.
The brand seats elect one occupant by priority. pshermes disables the official
brand row to avoid an equal-priority registration conflict, which would fail
the whole client entry; distinct-priority registrations are otherwise supported. Reopening enumerates the index
instead of guessing from stored
logs. All conversations share one backend owner; only plugin teardown may stop a
backend pshermes started. The index keeps version 1 because the pinned local
storage backend rejects any version difference even when `compatibleVersions` is
declared, so additive tables are the supported change here.

The Pi chat preview uses the same registered-handle boundary over a separate
native `pi --mode rpc` process (ADR-0061), with reserved identity
`pshermes-pi-owned` and its own `pshermes_pi` index. Pi's native session files
remain canonical; an opened view retains its own warm child rather than spawning
an agent loop in the Host. Model-routed Pi views keep the pshermes mode label;
the explicit Pi menu creates a manual Pi view. Both sending and effort mutation
verify native identity, idle state and conversation history before accepting a
changed fingerprint. Pi's post-settlement `om.observations.recorded` custom
records are excluded from that comparison, with their parent links traversed;
this is a documented conversation comparison, not full extension-state equality.
Pi's existing RPC dialogs use dsh's native `userQuestions.ask` service, mounted
through a `userQuestions`-injected plugin in the exact calling Agent's scope.
The stock question composer owns presentation; the adapter's custom `PiDialog`
form is removed. Explicit selection, typed text, No and cancellation return over
the existing `extension_ui_response` path, never through a second agent loop.
Stop, native dialog expiry, child exit and disposal close the matching question
lifetime; late or duplicate answers cannot settle it again. No missing answerer
or transport failure authorizes an action. Editor prefill is shown as supporting
detail because the stock composer has no default-value API; it is never silently
treated as a submitted answer.

Pi's RPC walker flattens a question into one text dialog: numbered option lines
and, for multi-select, a fixed free-text placeholder. The adapter recognises
that documented shape and presents the recovered options as the matching native
control, so multi-select becomes real checkbox rows and the walker's own
free-text row is dropped in favour of dsh's. A typed alternative is encoded as
1-based option numbers with an optional `; text` suffix, exactly what the walker
parses. This is a pinned-text adaptation, not a second protocol: an unrecognised
shape stays an ordinary question, and a different Pi or extension version simply
loses the option rendering rather than misreporting an answer. Batch questions
still arrive one at a time because the walker asks sequentially, and a
multi-select settles only when the owner presses Submit.
The native factory and prompt method stay untouched. A lifecycle-scoped guard
on Host session creation prevents native blank restoration from recomposing an
owned handle before the client guard loads: matching explicit ownership returns
the existing verified handle, a different explicit preset is refused, and a
native default creation that proposes an external blank receives a fresh native
identity. Teardown restores the original creation method. Blank restoration
with the owner plugin absent still needs separate acceptance evidence.

Hermes backend ownership remains ADR-0135's rule. Existing backends are
credential-authenticated and identity-verified through Hermes' per-user native
rendezvous; attaching never grants shutdown/restart ownership. Backends started
by this adapter may be restarted with bounded backoff. Backend credentials are
neither stored in the Session Index nor included in logs. A display checkpoint
can contain the same sensitive answer text as the cached Chat transcript; it is
served only through the authenticated owner route, not as a diagnostic log.
The native rendezvous is not
the spawn ledger, and its installed-version layout is a pinned compatibility
boundary.

This is a change in integration route, not a declaration that all of #3/#4 or
the MVP is complete. Model-driven creation now resolves a configured dsh/Hermes model to its
runtime, but it does not migrate an existing conversation. Full plugin-unload regression,
credential-gated remote configurations and native permission/approval coverage
still require their own acceptance evidence. Hermes-to-Pi/dsh delegation remains
#5/#6 and is not implemented by Agent registration.

## Skill discovery and `/name` invocation for owned conversations

A native Agent reads the local skill catalog through its preset's scope layer;
`dsh-web-app` disables the host discovery row for exactly that reason. An owned
conversation has no preset, so the adapter mounts dsh's filesystem provider into
the Agent's own scope (a scoped plugin that declares the `skills` dependency)
and widens the runtime's own library roots by one level, because dsh inspects
only a root's immediate entries. The catalog therefore belongs to that
conversation alone: it never leaks into the global layer a native conversation
reads, and it disappears with the Agent. Registered roots are the dsh defaults
(project and user `.dsh`/`.agents` skills) plus Hermes's `$HERMES_HOME/skills`
and project `.hermes/skills`, or Pi's agent-directory and project `.pi/skills`.

A `/name` gesture is rendered into the prompt sent to the external model with
dsh's own skill grammar, user-invocable filter and `<skill_content>` block,
because the model-facing skill tool's pre-step hook never runs here. The durable
user message keeps exactly what the owner typed: the display transcript is not
rewritten to imply the owner wrote the instructions, and an unknown name is
skipped rather than invented. A registry failure stops the send instead of
silently dropping the requested skill. The display log records each injected
block as a separate native `user/message` with source
`{kind: 'skill-invocation', name, form: 'instructions'}`, after the original
human message and before the first assistant step. This is the context actually
sent to the owning runtime, not a second human turn. Native Chat uses that
source to make the original `/name` token clickable; the existing skill catalog
path opens `SKILL.md` in dsh's read-only file sidebar with its normal filesystem
access checks. No custom viewer or model call is needed to inspect it. Old
transcripts without that evidence are not backfilled from today's catalog.
Preset-only commands (`/compact`,
`/goal`, `/plan`) stay unavailable because they drive the native loop.

The runtime's own slash commands join the same scope layer through dsh's command
registry, which already supports per-agent shadowing, so they never appear in a
native conversation. Names that conflict with dsh Host commands or client-only
contributions (`model`, `file`) receive an owner prefix such as `hermes-model`;
execution resolves that alias back to the native command. Host-only collision
checks are insufficient because a client-contribution collision rejects the
whole command popup. All runtime commands accept argument input.
Hermes supplies its catalog through `commands.catalog` and executes through
`slash.exec`; Pi supplies `get_commands` and expands a command from the prompt
text it is given. An active ready Pi view refreshes its catalog without requiring
a model turn. Commands share the Agent's busy/cancellation boundary. Pi command
results retain native notification/widget/status text and visible custom
messages in `command/done`, not a fabricated assistant reply; native extension
errors remain command errors. RPC does not provide Pi's arbitrary terminal UI.
A runtime command that rewrites native history leaves the stored fingerprint
stale, and the next send requires reconciliation like any other native divergence.
