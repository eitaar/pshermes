# Domain Glossary

This file defines pshermes domain terms. It records shared language, not implementation instructions or proposed architecture.

## Core concepts

### Client

A user-facing entry point into pshermes. A client is distinct from the agent runtime that handles a request.

### Agent Runtime

An independently operating agent execution system that owns its own agent loop. In pshermes, dsh, Pi, and Hermes are distinct agent runtimes.

### Agent Loop

A runtime's own execution cycle for model inference, tool use, and continued interaction. The Control Plane is not an agent loop.

### Control Plane

The coordination boundary responsible for connecting clients, sessions, selected runtimes, and work delegated between runtimes. It does not execute a replacement agent loop.

### Session

An ongoing interaction bound to one agent runtime. For the initial pshermes design, a session does not switch its runtime mid-conversation.

### Delegation

A request for work to be carried out by a different runtime from the one handling the originating session. The relationship between the original session and delegated execution will be defined during design.

## Terms awaiting clarification

The ownership of conversation history, the lifecycle of delegated work, and tool-access boundaries remain open decisions. Keep these separate from the definitions above until the design discussion resolves them.
