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

### Delegation

A request initiated by one runtime for another runtime to perform work without transferring ownership of the originating session.

### Child Task

Delegated work executed by a target runtime, logically linked to an originating session, and reporting its outcome back to the origin. It is not a continuation of the original runtime's agent loop.

### Tool Catalog

The set of available tools and extensions discoverable across agent runtimes. Discoverability alone does not authorize execution.

### Runtime Tool Permission

A policy grant or restriction specifying which tools a given agent runtime may use. Permissions are not automatically equivalent across runtimes, even when they share a catalog.

## Not yet defined

The exact session synchronization and recovery contracts, child-task lifecycle and retry semantics, permission enforcement and approval flows, and handling of cross-runtime credentials remain design questions.
