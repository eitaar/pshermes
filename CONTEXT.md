# Domain Glossary

This file defines pshermes domain terms. It records shared language, not implementation instructions or proposed architecture.

## Core concepts

### Client

A user-facing entry point into pshermes, distinct from the runtime handling a request.

### Agent Runtime

An independently operating agent execution system. dsh, Pi, and Hermes are distinct agent runtimes.

### Agent Loop

A runtime's own execution cycle for inference, tool use, and continuation. The Control Plane is not an agent loop.

### Control Plane

The coordination boundary linking clients, runtime sessions, delegated work, and shared tool discovery and access policy. It is distinct from each runtime's agent loop.

### Session

An ongoing interaction bound to a single agent runtime. A child task does not change which runtime owns its originating session.

### Canonical Conversation History

The authoritative conversation record maintained by the runtime that owns a session. A pshermes view or index of that history is not the authoritative record.

### Session Index

Cross-runtime metadata and references that let pshermes identify and reach sessions without taking ownership of their canonical histories.

### Routing Decision

The selection of the agent runtime for a new session. In pshermes mode the selected model resolves through the explicit Model–Harness Lookup Table; manual dsh/Hermes/Pi modes are explicit runtime overrides before a session is bound.

### Harness Selector

The manual runtime override in the conversation-mode dropdown, alongside the primary model-driven pshermes mode. In pshermes mode the user selects a model and its configured mapping determines the harness; manual dsh/Hermes/Pi entries choose a runtime explicitly. The dropdown displays the conversation's selected mode, not a claim that pshermes is another runtime. Selecting another model or mode starts a new session and never rebinds an established session.

### Cached Session View

A potentially stale, non-authoritative representation of a runtime-owned session that may remain readable when the owning runtime is unavailable.

### Observed File Change

A file-content difference supported by evidence from the owning runtime's operation. A requested edit or a file's current contents alone does not establish that a particular call changed it.

### File Change Evidence

The before/after content or native applied-change record supporting an Observed File Change. Evidence determines which paths, differences and line counts can be stated; missing evidence remains unknown.

### Presented File

A file explicitly offered to the user as an output to inspect or use. A Presented File need not have changed, and an Observed File Change does not by itself make a file a presented deliverable.

### Delegation

A request initiated by one runtime for another runtime to perform work without transferring ownership of the originating session.

### Child Task

Asynchronously delegated work executed by a target runtime, logically linked to an originating session, and reporting its outcome back to the origin. A child task has a trackable identity and status. It is not a continuation of the original runtime's agent loop. The MVP does not implement this form; it uses synchronous delegated execution instead.

### Synchronous Delegated Execution

The MVP form of delegation, in which a delegating turn waits for the target runtime to finish and receives the outcome before its own turn ends. It produces a minimal result and status record rather than a durable task with an inbox. Do not describe it as a Child Task.

### Tool Catalog

A central inventory of discoverable tool registrations and related capabilities. Catalog visibility does not itself grant permission to use any tool.

### Canonical Model Registry

The authoritative pshermes inventory of model providers, models, and their declared capabilities. It defines what may be distributed to managed agent runtimes, independently of which runtime a model selection routes to.

### Startup Configuration Preflight

A strict pshermes initialization check of the complete current canonical registry, required adjacent `.env` credentials, references, defaults, model identities, and the structurally valid projections for all supported managed runtimes. Any configuration defect fails pshermes-managed initialization before its routing/service functionality is exposed, rather than allowing partial startup with defective managed configuration. It does not require inference probes or terminating independent native runner processes.

### Missing Required Provider Credential

An enabled provider's secret reference that does not resolve to a usable nonempty configured value in pshermes' adjacent canonical `.env`. This is a Startup Configuration Preflight failure, not an inference-time surprise or reason to silently omit the provider.

### Canonical Configuration Directory

The installation-configurable location holding the canonical model/provider registry YAML and its adjacent canonical `.env`; neither file is a separate per-runtime authority.

### Canonical Configuration Directory Migration

An explicit relocation of the single authoritative registry YAML and adjacent canonical `.env` to another directory, performed without active managed runtime work and validated before designating the new location authoritative.

### Failed Canonical Directory Migration

A failed relocation of the canonical configuration directory that leaves all pshermes-managed runtimes unavailable for managed work until the owner manually repairs the migration. Successful migration is not inferred from a partially copied registry or secret file.

### Model Distribution Eligibility

Whether a registered model may be projected into a particular managed agent runtime. Every supported runtime is eligible by default unless explicitly excluded; pshermes assumes its supported runtimes are compatible rather than performing per-model cross-harness compatibility discovery. Eligibility is distinct from a routing decision and does not establish actual provider access.

### Canonical Model Provider

The provider of an API model offering and its associated credentials, independent of the Harness chosen to execute a model. Native provider aliases and Harness names do not create additional canonical providers.

### Canonical Model ID

A stable pshermes identity for one model offered through a particular provider, distinct from its runtime-specific identifiers and from the runtime chosen to execute it. Offerings of the same upstream model through different providers have distinct Canonical Model IDs.

### Native Model Mapping

The correspondence between a Canonical Model ID and the model/provider identifiers used by an individual agent runtime. A mapping identifies the same registered model without making that runtime the configuration authority.

### Native Model Identity Collision

A conflict in which two distinct Canonical Model IDs would resolve to the same model identity within one native runtime, making the intended upstream provider/model offering ambiguous. A colliding projection is not eligible for application to that runtime.

### Runtime-Specific Model Alias

An explicitly configured, runtime-specific model identifier associated with a Canonical Model ID, used to distinguish entries in native runtime configuration without changing the canonical identity or the provider's actual API model identifier.

### Provider Model Identifier

The model name or identifier accepted by a specific provider's API, which may change without necessarily changing the Canonical Model ID of that provider's underlying offering.

### Managed Model Configuration

The provider entries, model entries, and runtime-specific default-model settings for which pshermes is the configuration authority. Unmanaged native settings remain owned by the respective agent runtime.

### Model Configuration Projection

The runtime-specific native model and provider configuration derived from the Canonical Model Registry, distribution eligibility, and managed defaults. A projection is staged until the runtime starts or is explicitly restarted; it does not itself change a running session.

### Native Reasoning Translation

The explicit correspondence between a provider's reasoning-control values and the values and capabilities used by an individual agent runtime. It is not an inferred universal scale of reasoning effort.

### Representable Reasoning Capability

The subset of a provider's reasoning controls that can be expressed exactly by a particular agent runtime. Other controls are not advertised as available through that runtime, without making the model itself ineligible for distribution.

### Managed Model Withdrawal

Removal of a model or provider entry from a runtime's centrally managed configuration at its next user-initiated startup or safe restart, without deleting independently managed native entries.

### Retiring Model

A model centrally marked for withdrawal from a runtime but still present in that runtime's active configuration until the next explicit restart. A Retiring Model is no longer eligible for new pshermes sessions, although existing sessions retain their native owner and may continue while the runtime still supports the model.

### Per-Runtime Default Model

The centrally designated default model for one agent runtime, independent of the default route or model selection used to start a pshermes conversation. Selecting a model within a pshermes-managed session does not redefine this default. A valid default must remain eligible for distribution to that runtime.

### Session Model Selection

The model chosen for a particular session without changing the centrally managed Per-Runtime Default Model.

### Pending Model Configuration Change

A change accepted by the central configuration authority that an existing running agent runtime has not yet adopted. A pending change is not evidence that the runtime can already use the changed model or provider.

### Pending Model Configuration Generation

The latest valid desired configuration selected for a runtime's next explicit safe startup/restart. Multiple central edits made before that boundary do not require applying each intermediate generation in turn.

### Per-Runtime Pending Drift Inspection Suspension

The suspension of pre-dispatch managed-native-configuration drift checks for a particular agent runtime while that runtime has a Pending model configuration update. Other runtimes remain subject to their ordinary checks. During this suspension, absence of detected drift is not evidence of native configuration integrity.

### Pending Configuration Admission Hold

A prohibition on new managed sessions and further turns on an affected runtime while a model configuration update or ordinary provider credential rotation remains Pending. Model-configuration Pending may suspend per-runtime pre-dispatch drift verification; credential-only rotation does not by itself require such suspension. Histories remain owned by their runtime, and a turn already in flight is not automatically cancelled.

### Failed Application Admission Hold

A prohibition on new managed sessions and further turns through a runtime whose pending model configuration application has failed, even if its previous Active configuration remains available. The hold is not cleared by restoring last-known-good settings or abandoning the failed desired edit; the intended corrected configuration must be successfully applied.

### Failed Model Configuration Projection

A desired model/provider configuration that could not be applied to its target runtime. The central desired state remains pending while the runtime retains its previous verified configuration or is unavailable; failure is not evidence of activation.

### Configuration Syntax Validation

A check that a generated native configuration is well formed according to its known syntax or schema. It is required for, but does not by itself establish, Configuration Activation.

### Configuration Activation

The state reached when a runtime-specific model/provider configuration has passed syntax validation and the agent runtime has subsequently completed an explicit successful startup or restart using the staged configuration path. The activation evidence associates the intended configuration generation with that successful startup; runtime model-directory readback and inference are not prerequisites. Activation does not certify provider reachability, credentials, or every configured model's usability.

### Activation Generation Evidence

Evidence associating a particular staged configuration generation with the successful startup of its target runtime, without requiring an inference request or a readback of the native model catalog. An externally initiated runtime restart may supply this evidence if it can be reliably verified.

### Registry Editing Surface

An interface, such as a configuration file or WebUI editor, that changes the same global Canonical Model Registry rather than maintaining a separate registry authority.

### pshermes Dashboard

A global configuration-management view in the existing dsh WebUI, reached through a dedicated pshermes sidebar panel entry. It presents central registry and native runtime configuration state without becoming a session, changing the stock Model Picker, or owning native inference.

### Central Secret Editing

An authorized edit of provider credentials in pshermes' canonical adjacent `.env`, including through the WebUI, without embedding secret values into the Canonical Model Registry or revealing stored secret values on readback.

### Routine Managed OAuth Renewal

Replacement of an expiring access token under the same pshermes-managed OAuth authorization, without replacing the authorized account or the session's native owner. It is distinct from explicit login/account replacement, logout, or ordinary provider API-key rotation. The approved current integration requires central checks at session/input admission and before each native model request, including tool-loop continuation. Native consumers receive access auth only; pshermes alone refreshes. Renewal failure blocks pending dispatch without replay or billing fallback. This supersedes the earlier input-boundary-only experimental slice; request-time product integration is not established by that slice's tests. Native-source modifications remain excluded.

### Pending Credential Rotation

A canonical provider secret value changed in the central `.env` but not yet distributed to an affected runtime at its next explicit safe restart. Its old native credential may remain loaded, but pshermes blocks new managed sessions and further turns through the affected runtime until the rotation is applied. It is distinct from emergency credential revocation.

### Secret-Only Registration Repair

Completion or retry of the secret-writing portion of an Incomplete Provider Registration without deleting and re-creating its already committed canonical provider definition.

### Key-Scoped Secret Edit

An update to one managed credential key in the current canonical `.env`, preserving unrelated keys and their latest values rather than replacing the entire file with an editor's stale snapshot. The edit uses a fresh read and atomic write but does not guarantee isolation from uncoordinated concurrent external file writes.

### Last-Writer-Wins Registry State

The canonical registry state produced by the most recently completed valid write through any Registry Editing Surface. An earlier editor's changes may be overwritten without a revision-conflict rejection; pshermes does not preserve a registry edit history for restoring overwritten versions.

### Invalid Canonical Registry

An unreadable or invalid canonical registry file whose current contents cannot form authoritative model/provider configuration. At initial startup it prevents pshermes-managed initialization; if invalidity is introduced after startup, pshermes blocks new managed sessions, additional turns and managed configuration application/restart until repair. A previously loaded valid configuration is not silently substituted as a new registry authority.

### Canonical Registry Repair

An explicit correction of an Invalid Canonical Registry that restores a valid global registry without resetting it or silently substituting previously cached contents. Before pshermes has started, repair must be possible through editing local configuration files and reading startup diagnostics; an already-running WebUI may offer the previously specified repair editor when the file becomes invalid after startup.

### Post-Repair Model Admission

Resumption of eligible previously Active model sessions after a valid registry repair, subject to existing admission and runtime state requirements. Models whose new desired configuration has not been activated remain Pending.

### Per-Runtime Model Configuration State

The distinction between the last successfully applied and pending centrally managed model configuration for one agent runtime, independently of the configuration states of other agent runtimes.

### Active Model Catalog

The centrally managed model entries in a runtime's configuration that has reached Configuration Activation, distinct from Pending or Failed registrations. Membership is established by successful configuration syntax validation and subsequent runtime startup or restart, not by querying the runtime's live model directory or by running an inference. Membership does not guarantee provider reachability or permit admission for a retiring or drift-affected model.

### Historical Model Session

A preserved native conversation whose configured model has been withdrawn from its runtime. Its history remains accessible, but pshermes cannot send another turn under that unavailable model; using a different model requires a new session rather than silently changing this session.

### Last-Known-Good Model Configuration

The most recent model/provider configuration that a particular agent runtime was verified to load successfully, retained as a recovery source without implying the runtime is currently operational.

### Managed Model Configuration Drift

A difference between centrally owned model/provider/default settings and a native runtime's corresponding settings, including differences introduced through native CLI changes. Unmanaged native settings do not constitute this drift.

### Persisting Known Drift Hold

An admission restriction for an already observed managed configuration drift that remains in effect even if a new Pending change suspends further drift inspection.

### Model Admission Hold

A refusal to start new pshermes sessions with an affected model while its managed native configuration is known to differ from central authority. It does not imply that an existing native session was cancelled or that the drift has already been repaired.

### Drift-Affected Session Hold

A refusal to submit additional turns in an existing native-owned session after pshermes detects drift in the managed configuration required by that session. Its native canonical history is retained; a turn already running when drift is discovered may complete rather than being automatically cancelled.

### Pre-Dispatch Drift Check

A comparison of a runtime's managed model/provider/default configuration against the Canonical Model Registry when pshermes creates a new session or accepts a new turn for dispatch. It is a boundary check rather than continuous file-system monitoring and cannot detect every out-of-band change before it occurs.

### Indeterminate Drift State

A state in which pshermes cannot complete the required Pre-Dispatch Drift Check, and therefore cannot establish whether the relevant managed runtime configuration is consistent with central authority. New-session and next-turn dispatch is held until the check succeeds.

### Safe Runtime Restart Boundary

A user-initiated opportunity to apply staged native configuration only when the affected runtime is not performing active work. A rejected restart request does not become an automatic queued restart.

### Shared MCP Registration

An MCP server registration maintained by pshermes for distribution to selected local agent runtimes; it is configuration, not a Control Plane-executed tool call.

### MCP Configuration Projection

The runner-specific MCP client configuration derived from pshermes' central MCP registrations and synchronized to the runner while preserving independently managed settings.

### Native MCP Execution

A tool call executed by an agent runtime through its own MCP client, without forwarding the execution through pshermes.

### Central Approval Coordinator

The decision service that evaluates a native runtime's pre-execution approval requests against central policy and any applicable session-scoped grants, returning allow, deny, or a request for human approval.

### Native Approval Bridge

A runner-specific integration that intercepts eligible native tool calls before execution, obtains an approval decision from the Central Approval Coordinator, and applies the result through that runner's native gating mechanism.

### Approval Coverage

The set of native tool execution paths for which a runner's approval bridge can reliably enforce a pre-execution decision. Paths outside this set must not be described as centrally enforced.

### Runtime Tool Permission

A policy grant or restriction specifying which tools a given agent runtime may use. Permissions are not automatically equivalent across runtimes, even when they share a catalog.

### Tool Broker (superseded term)

A previously proposed central execution intermediary for shared tool calls. pshermes does not use this mechanism for Shared MCP registrations; native runtimes invoke MCP tools directly.

### Global Session ID

A pshermes-assigned identifier for a session that stays distinct from its owning runtime's session identifier.

### Native Session ID

A runtime-assigned identifier that the runtime uses to access or resume a session.

### Session Mapping

The association between a Global Session ID, an owning agent runtime, and the corresponding Native Session ID.

### History Reconciliation

The process of updating a cached session view against the owning runtime's authoritative conversation history after a disconnection or interruption.

### Unknown Task Outcome

The condition in which pshermes cannot establish whether a child task completed, failed, or performed some of its requested work.

### Tool Approval Policy

A configurable rule that decides whether a tool invocation is permitted, denied, or needs user approval based on its risk and scope.

### Canonical Environment Configuration

The authoritative source for secrets and environment configuration used to provision local agent runners.

### Provider Secret Reference

A registry reference to a credential stored in pshermes' Canonical Environment Configuration rather than a secret value embedded in the model/provider definition.

### Incomplete Provider Registration

A centrally committed provider definition whose associated credential-writing step has not completed successfully. A valid registry entry and a usable credential are separate facts; policy for a permanently absent credential is not implied by this term.

### Managed Runner Environment

A runner's locally materialized environment configuration derived from the canonical source rather than an independent authority for secret values.

### Runtime Tool Settings

The configuration of a particular runtime's tool behavior and availability, distinct from ownership of its secret credentials.

### Runtime Availability

Whether an agent runtime is currently able to accept a new session or continue work.

### Session Rebinding

Re-association of an existing Global Session ID with a replacement or recovered Native Session ID.

### History Gap

An interval of previously observed session content that is absent from the owning runtime's currently available authoritative history.

### Task Reattachment

Recovery of a connection to an existing native child execution without creating or starting another execution attempt.

### Detached Child Task

A child task whose originating session has been closed but whose execution and retained parent link remain available.

### Policy Denial

A tool-execution prohibition imposed by an applicable permission policy, distinct from a request for user approval.

### Prewarmed Runtime

A runner started speculatively in anticipation of future work, before an actual task has been delegated to it.

### Model–Harness Mapping

A mapping from a selected model or task context to an eligible runner capable of executing it.

### Session Event Projection

A non-authoritative view of runtime events that can be reconciled with the runner's canonical conversation history.

### Cached History Snapshot

A retained, historical copy of a previously observed session view, kept separate from canonical runtime history.

### Cooperative Cancellation

A request to stop work that relies on acknowledgment and action by the owning runner rather than guaranteed immediate termination.

### Task Inbox

A durable destination for child-task progress and outcomes awaiting consumption by an originating session.

### Scoped Approval Grant

An approval bounded by tool, action scope, and validity constraints rather than unrestricted or permanent execution permission.

### Prewarm Predictor

A Control Plane classifier that estimates whether a runner that is not yet ready will be needed soon, before there is an actual execution request.

### Predictor Signal

Information used by the Control Plane's optional prediction model to decide whether to prepare a not-yet-ready runner for possible future work.

### Model–Harness Lookup Table

A configured mapping that associates model identifiers or task roles with preferred eligible harness runners.

### Prewarm Lease

A bounded idle period during which a speculative runner is kept ready without creating a user task or granting execution permissions.

### Runtime Event Checkpoint

A point at which an event-derived session view can be reconciled with the owning runtime's authoritative history.

### Optional Prewarming

An opt-in optimization, disabled by default, that starts an eligible runner before the first actual work request using a prediction model. Disabling it leaves normal runner execution available.

### Cold Start

Starting a runner only when work actually needs it, without assuming that the runner has been prewarmed.

### Warm Process

A started local agent runner process with its adapter ready to accept work, but without any speculative task or conversation execution. A warm process does not imply that model inference has already happened.

### Warm Pool

A collection of idle prepared runner processes reserved by their originating parent sessions. Each reserved process is available only to its own parent until released or retired. A process assigned to active work is not concurrently assigned to another independent task.

### Runner Pool Slot

A logical place for a runner type within a parent's warm reservation. It can be refilled by a new process after the previous process finishes work and is recycled.

### Process Recycling

Terminating the process that handled completed work and starting a clean replacement process when the warm pool still needs that slot, rather than treating the previous task's process as a clean idle runner.

### Runner Lease

An exclusive claim on a prepared runner process for active execution. It prevents concurrent assignment; after work finishes, the process is recycled before the reserved pool slot may be reused.

### Parent Release Signal

An instruction from the originating agent runtime, issued through an explicit agent-facing tool, that an unused speculative child runner is no longer needed. It is not permission to terminate an active child task.

### Per-Runner Prewarm Limit

A configured bound on the total number of speculative idle instances of a specific agent runtime, across all parent reservations. The limit does not reserve a guaranteed slot for every parent.

### Parent Warm Reservation

A parent's exclusive claim to an idle prewarmed process or its pool slot, unavailable for speculative use by other parents. It is separate from the lease protecting active execution.

### Runner Adapter

The integration boundary exposing a local agent runtime to the pshermes Control Plane without replacing that runtime's native agent loop.

### Native Runner Integration

A connection from pshermes to an agent runtime through that runtime's own process-control interface or internal service API, without requiring a shared cross-runtime transport protocol.

### Runner Transport

The native interface and message channel used by an Adapter to communicate with a runner or its internal services. Different runtime adapters may use different transports.

### Core Adapter Contract

The small set of lifecycle, health, and capability-discovery operations that every Runner Adapter must support.

### Typed Runner Capability

An explicitly declared and typed optional interface, such as session resumption, event streaming, or cancellation, that a Runner Adapter supports beyond its core contract.

### Runner Startup Failure

Failure to launch or establish required readiness for an additional runner, after the configured attempt policy. An authorized request that experiences this failure is not silently queued or reassigned to a different runtime.

### Static Capability Manifest

A versioned declaration of optional capabilities and their support requirements supplied by a Runner Adapter, without probing its connected native runtime dynamically at startup.

### First-Come Warm Admission

A non-preemptive policy that awards the next available speculative reservation to the earliest eligible request, subject to per-runner limits.

### Parent Exit Reclamation

Release of an unused speculative reservation after its originating parent has exited, without canceling any independently running child task.

### Conversational Runner

A runner serving interactive chat sessions rather than only background or single-shot delegated work.

### Streaming Event Capability

A capability that exposes incremental conversation activity through a runner's adapter, including the events needed by a conversational client.

### Compatibility Gate

A verification boundary that checks whether an installed native runner's version is supported by its adapter's static capability declaration before enabling the affected capabilities.

### Protocol Readiness

The state in which a runner has completed its actual connection and initialization protocol and can accept the required operations; merely having a running operating-system process does not establish readiness.

### Normalized Runner Event

A runtime-independent representation of conversational or task activity, derived from a native runner event, that uses common names and fields across runners.

### Native Event Payload

The runner-specific event content retained alongside a normalized event when its original details are useful for debugging or richer integrations.

### Supported Version Range

A declared interval or set of compatible native runner versions for which an adapter can expose particular functionality.

### Conversational Capability Profile

A named group of capabilities needed for interactive chat, distinct from the lifecycle operations required of every adapter.

### Session-pinned Harness Mapping

The model-to-harness assignments selected for an originating session and kept stable for subsequent new delegations from that session, regardless of later table edits.

### Managed Runner Environment File

A runner-visible environment configuration file provisioned from pshermes' canonical environment source, rather than an independent source of secret values.

### Embedded Runner Adapter

A runtime-specific integration module executed within the local pshermes Control Plane process. The native runner itself may remain a separate process connected by its own transport.

### Debug Event Capture

Optional diagnostic retention of native runner event data while debug mode is enabled, distinct from the transient native payload needed to normalize live events.

### Managed Environment Merge

An update to a runner's existing environment file that changes only pshermes-managed credential entries and preserves other runner-specific entries.

### Local Native Debug Log

A bounded, redacted local diagnostic record of runner-native events captured only while debug mode is enabled. It is not the canonical conversation history.

### Managed Environment Key

An environment variable entry in a runner's configuration whose value is owned by the canonical pshermes environment source rather than the runner's unmanaged settings.

### Session-scoped Approval Grant

A temporary permission bounded to a single originating session and an explicitly approved tool, action, and resource scope. It cannot override a policy denial.

### Bounded Pending Approval

A pre-execution approval request temporarily awaiting an unavailable human responder, with a finite deadline after which execution is not authorized.

### Deterministic Approval Rule

An explicit and reproducible policy condition governing whether a covered tool invocation is allowed automatically, denied, or requires human approval.

### Approval Scope Inheritance

Application of a parent's valid, operation-scoped approval grant to a delegated child task only when that task and requested action are within the grant's authorized boundary.

### Approval Decision Audit

A durable local record of an approval request's identity, policy decision, actor, and outcome that does not store unrelated raw tool contents or replace native conversation history.

### Session Autonomy Signal

A per-session preference, such as Hermes YOLO state, indicating a request for reduced manual confirmations; it does not independently override an explicit central policy denial or prove a native approval gate is present.

### Restart-invalidated Approval

A pending pre-execution approval request that becomes unusable after the Central Approval Coordinator restarts, regardless of a former UI prompt.

### Workspace-local Ordinary Action

A tool operation whose relevant effects are verifiably confined to the current workspace and are not covered by an explicit restrictive policy.

### Pending MCP Configuration Change

A central MCP registration edit awaiting the runner's next explicitly initiated restart before its native client configuration reflects the change.

### Approval Audit Degraded Mode

An operating condition in which central approval decisions remain enforced but durable audit-record writes cannot be completed and audit completeness is no longer guaranteed.

### Uncovered Tool Capability

A native tool execution path that has not been demonstrated to pass through an effective pshermes pre-execution approval gate.

### Unclassified Tool Effect

A proposed tool action whose resource targets or consequential effects cannot be reliably bounded from the available pre-execution information.

### MCP Restart Quarantine

A runner state in which an MCP registration has been removed from pshermes while the native runner still holds an older loaded configuration, so it cannot accept new work until an explicit safe restart.

### Frozen Tool Set

The set of native tools and plugin capabilities verified at a runner's startup and allowed under its active approval-gated execution profile. Newly introduced tool capabilities remain unavailable until revalidation on restart.

### Child Working Directory

The working directory assigned to a delegated child execution and used to evaluate ordinary workspace-local tool activity for that child, independent of the parent's working directory.

### Cross-workspace Delegation Approval

A user authorization required when a parent session assigns a child task to a workspace outside the parent's already authorized workspace scope.

### Protected Workspace Resource

A configured sensitive file or resource that requires explicit human approval even when it is inside the runner's otherwise auto-approved working directory.

### Quarantined In-flight Task

An execution already active when its runner enters MCP restart quarantine, which is permitted to continue under applicable approval policies but cannot initiate new independent work for that runner.

### Approval Audit Gap Marker

A durable notice, written after audit storage recovers, identifying an interval in which approval decisions may have occurred without corresponding durable audit entries.

### Removed MCP Invocation

A new native tool call against an MCP registration deleted from pshermes but still loaded by a quarantined runner.

### Protected Resource Preset

A built-in group of sensitive resource patterns used to require explicit human approval for matching tool operations, with configurable user extensions and adjustments.

### Session Workspace Delegation Grant

A temporary authorization scoped to one originating parent session and one identified target workspace, allowing further child delegations into that workspace while the authorization remains valid.

### YOLO-eligible Approval Rule

An explicit deterministic central policy rule whose human-approval requirement may be satisfied automatically for a verified Hermes YOLO session without overriding protected-resource prompts or applicable denials.

### Managed MCP Name Collision

A runner's native MCP configuration entry whose name matches a centrally managed MCP registration but whose connection definition differs.

### Live Approval Policy Revision

A changed version of pshermes' central approval rules used to evaluate subsequent, not already-dispatched native tool requests.

### Ephemeral Session Approval Grant

An approval grant whose authority exists only within the current Control Plane lifetime, without revival from previously recorded approvals after a restart.

### Curated YOLO-eligible Rule Set

The built-in, explicitly enumerated subset of central Ask policy rules eligible for automatic resolution under Hermes session YOLO, excluding protected and unclassified effects.

### Top-level YOLO Mode

A globally requested pshermes execution profile that turns off centrally managed per-tool approval policy and requires unrestricted native permission modes across all managed agent runtimes, distinct from Hermes session YOLO and from the ordinary approval profile.

### Global Approval Policy Bypass

The Top-level YOLO profile's suspension of central allow, ask, and deny decisions for covered tool operations, including central protected-resource prompts and removed-MCP call restrictions.

### Native Unrestricted Mode

A runner's supported permission configuration that bypasses its ordinary native tool-approval prompts and restrictions without altering its own agent loop or removing OS-level constraints.

### All-or-nothing YOLO Activation

A global mode transition that is considered effective only when every managed runner type supports and has adopted the required unrestricted execution behavior.

### Persistent Global YOLO Intent

The user's stored choice to keep Top-level YOLO enabled across Control Plane restarts, distinct from proof that all native runner instances have adopted the mode.

### Live YOLO Transition

A global execution-profile change applied to a runner's existing native session without replacing that session's agent loop or restarting the runner, when its native integration supports the transition.

### YOLO Transition Rollback

A recovery attempt to return all affected native runners and central policy state to their prior execution profiles after an incomplete global-mode switch.

### User-initiated Global YOLO Activation

An explicit decision from a local human-controlled pshermes UI or CLI to enable the Top-level YOLO execution profile, not a request that any agent can authorize on its own.

### Globally Quiescent Agent Work

A point at which no managed Pi, Hermes, or dsh job, delegated child execution, or native tool call is active, and the Control Plane can reliably verify that absence of work.

### Idle-only MCP Removal

A centrally managed MCP registration deletion permitted only during a verified globally quiescent period, before native runner settings are refreshed at a user-initiated restart.

### Tool-call Safe Boundary

A point in a native runner's execution at which no currently running tool invocation will cross a requested global permission-mode transition.

### YOLO Restoration Block

A state in which persistent Top-level YOLO is requested but at least one required runner has not restored its unrestricted native mode, so new managed work cannot be admitted.

### Native Permission Snapshot

A retained record of a runner's permission settings from before global YOLO was enabled, used to restore the user's native preferences when the global mode is disabled or rolled back.

### Staged MCP Removal

A proposed MCP registration deletion prepared and validated across all affected native runner configuration projections before the central removal can be committed.

### YOLO Transition Deadline

A finite waiting period for an in-progress global execution-mode transition to reach a native tool-call safe boundary, after which the transition attempt is abandoned without cancelling the tool call.

### Native Permission Configuration Conflict

An externally modified runner permission setting that differs from the state pshermes expected to restore from a pre-YOLO snapshot, requiring explicit resolution.

### Committed MCP Removal Recovery

Completion of a previously committed centrally managed MCP deletion after a crash, using the durable transaction record to finish or repair staged native configuration projections.

### YOLO Validation Startup

Launching a stopped managed runner in a non-working, protocol-ready state so its native unrestricted permission mode can be applied and verified during an all-or-nothing global activation.

### Unified Event Projection

A non-authoritative, cross-runtime view joining normalized Pi, Hermes and dsh execution events with Control Plane delegation and lifecycle events, using session and task correlation without becoming canonical conversation history.

### Bounded Detached-child Approval Continuation

Limited reuse of an existing parent-origin approval grant by a child already active when the originating parent session closes, within the original authorization bounds and a finite post-closure duration.

### Lazy Native Session Reconnection

Native conversation recovery triggered by actual access or an operation requiring that specific session, instead of eagerly reconnecting every known session after pshermes restarts.

### Chronological Unified Event View

A time-oriented presentation of the Unified Event Projection that orders runner and Control Plane activities by the best available event timestamps without implying an exact distributed causal order.

### Detached-child Grant Hard Cap

A configurable common maximum duration after parent-session closure during which an already-active child may reuse otherwise valid inherited approvals.

### Explicit Child Result Acknowledgment

A durable, identity-bound acknowledgment from the originating parent runtime that a particular task inbox result has actually been received, distinct from mere notification or transport delivery.

### Reconnection Reconciliation Barrier

The requirement to verify a reconnecting native conversation session and reconcile its canonical history before submitting a new user turn to it.

### Source-time Event Ordering

A chronological presentation strategy preferring a native event's reported occurrence timestamp over Control Plane receipt time, with receipt time as a distinctly labelled fallback when source time is missing.

### Non-resetting Detached Grant Deadline

A post-parent-closure child approval expiry boundary that cannot be extended or reset merely by reopening the same parent conversation.

### Retained Acknowledged Task Result

A child-task result whose parent receipt has been explicitly acknowledged but whose full content remains available under a bounded retention policy.

### Durable Deferred User Input

A user-authored message kept persistently while native-session identity and history reconciliation are pending, without automatic dispatch after a Control Plane restart.

### Time-and-Quota Task Result Retention

A policy that retains acknowledged child-task result content only within configured age and storage bounds, using oldest acknowledged results for eviction before touching unacknowledged outcomes.

### Editable Deferred User Input

A durably stored message not yet dispatched to a native session that its human author may revise or delete before explicitly resuming transmission.

### Historical Late-event Insertion

Placement of a delayed native or Control Plane event at its selected occurrence-time position in the Unified Event Projection rather than simply appending it to the newest visible events.

### Thirty-minute Detached Grant Default

The initial configurable common post-parent-closure hard cap of thirty minutes, further restricted by each inherited grant's earlier original expiry.

### Bounded Durable Event Projection

A capacity- and age-limited local cache of normalized runner and Control Plane events shown in the unified timeline, without ownership of canonical conversations.

### Active-child Deletion Barrier

A rule preventing permanent parent-session deletion while a child remains active or cannot be confirmed stopped, separate from simply closing the parent conversation.

### Verified Native Input Correlation

Evidence from a native message or turn identity sufficient to recover a deferred input's delivery status without retransmission.

### External Credential Revocation Response

Containment of affected local native runners while a user invalidates a compromised MCP credential at its issuing provider.

### Hermes-first MVP Vertical Slice

A first implementation milestone in which the user accesses a Hermes-owned parent conversation through the dsh WebUI and Hermes delegates independent tasks to dsh or Pi through pshermes, without routing the Hermes parent conversation through the dsh agent loop.

### dsh WebUI Entry Point

The existing dsh user-facing web interface serving as the initial pshermes client for a Hermes-owned conversation, distinct from dsh running an agent task.

## Not yet defined

Exact YOLO transition timeout duration, minimal native state handshake, conflict-resolution UI for external edits, partial rollback containment, and emergency YOLO termination; restored persistent global intent blocks work until every required harness is verified; committed MCP deletion is rolled forward after crash while pre-commit failures abort, and native restart is deferred; Q104 remains open on whether Top-level YOLO bypasses restart-required MCP Quarantine; approval coverage verification and enforceable deactivation of uncovered tools, including newly installed extensions, Hermes YOLO behavior, and native MCP paths; pending approval request deadlines and native interruption correlation; workspace canonicalization and protected-resource detection/redaction, the precise curated Hermes YOLO defaults, and authorization identity for cross-workspace session grants; MCP removal requires verified global quiescence and a no-new-work admission boundary plus pre-commit validation for every affected runner; native configuration still becomes effective at the user's later runner restart; durable audit gap timing accuracy, recovery and redaction; any non-tool actions requiring separate authorization; MCP client config compatibility, rollout and rollback; native event timestamp reliability, clock skew, per-source ordering and duplicate suppression; detached-child grant revocation and close/reopen races; exact acknowledged-result retention period and storage quotas, quota exhaustion when unacknowledged results dominate, acknowledgment idempotency; atomic draft-edit versus dispatch races, session reconnection failure and explicit resume transmission; bounded debug log retention period, maximum file size, redaction and cleanup; local Pi RPC, Hermes TUI Gateway JSON-RPC and dsh integration reconnection; adapter fault containment; dotenv atomic merging and removal of deleted managed keys; version ranges and capability schemas; explicit overrides to pinned model–harness mapping; parent disappearance versus UI close; session grant time-to-live and revocation semantics for detached child work; child task-result delivery races remain open design questions.

