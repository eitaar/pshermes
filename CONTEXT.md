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

### Credential Store

The shared authority for maintaining secret credentials used by pshermes integrations and runtimes.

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

### Scoped Credential Injection

Provision of an authorized credential from the central store to a native tool or runtime for a limited purpose rather than unrestricted sharing.

## Not yet defined

Runtime supervision and startup retry bounds; criteria for safe session rebinding; retention and presentation of incomplete history; child-task cancellation and result-delivery timing; approval scope and revocation; secret lifetime and native-tool credential exposure remain open design decisions.
