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

The selection of the agent runtime for a new session. A default may depend on task context, and the user can override it before a session is bound to its runtime.

### Cached Session View

A potentially stale, non-authoritative representation of a runtime-owned session that may remain readable when the owning runtime is unavailable.

### Delegation

A request initiated by one runtime for another runtime to perform work without transferring ownership of the originating session.

### Child Task

Asynchronously delegated work executed by a target runtime, logically linked to an originating session, and reporting its outcome back to the origin. A child task has a trackable identity and status. It is not a continuation of the original runtime's agent loop.

### Tool Catalog

The set of available tools and extensions discoverable across agent runtimes. Discoverability alone does not authorize execution.

### Runtime Tool Permission

A policy grant or restriction specifying which tools a given agent runtime may use. Permissions are not automatically equivalent across runtimes, even when they share a catalog.

### Tool Broker

The access boundary that enforces permissions when agent runtimes invoke shared tools. Runtime-specific tools remain subject to their native permission controls.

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

A set of idle prepared runner processes eligible for later assignment to work. A process assigned to active work is not concurrently assigned to another independent task under the exclusive-use policy.

### Runner Pool Slot

A logical place reserved for a runner type in the warm pool. It can be refilled by a new process after the previous process finishes work and is recycled.

### Process Recycling

Terminating the process that handled completed work and starting a clean replacement process when the warm pool still needs that slot, rather than treating the previous task's process as a clean idle runner.

### Runner Lease

An exclusive claim on a prepared runner process for an active execution, released only when the execution has stopped and the process can safely be reused.

### Parent Release Signal

An instruction from the originating agent runtime, issued through an explicit agent-facing tool, that an unused speculative child runner is no longer needed. It is not permission to terminate an active child task.

### Per-Runner Prewarm Limit

A configured bound on how many speculative idle instances of a specific agent runtime pshermes may keep ready.

## Not yet defined

Precise parent release-tool arguments, tool availability and authorization; parent disappearance and TTL precedence; restart success criteria and cleanup of old per-task state; runner allocation under severe local resource pressure; minimal-vs-capability-driven adapter API (Q47); model–harness mapping precedence; secret-copy lifecycle and rotation; event ordering and intermediate-event loss; child-task cancellation and acknowledgment; task-result delivery races; and scoped grant invalidation remain open design questions.

