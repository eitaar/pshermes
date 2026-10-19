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

## Not yet defined

The exact session identity and event synchronization contracts, session recovery edge cases, child-task cancellation/retry semantics, tool approval flows, and credential isolation remain design questions.
