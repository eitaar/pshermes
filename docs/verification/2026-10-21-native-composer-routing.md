# Native composer routing check (2026-10-21)

Scope: Issue [#3](https://github.com/eitaar/pshermes/issues/3). User requested the existing standard dsh input, changing only its send destination. Pinned upstream: dsh `0.2.1-rc.2`, source commit `687f282`.

## Result

**The native input itself works for an agentless session. A safe, public per-session send-registration hook was not found in this pin.** The custom textarea has not been removed: removing it without another routing seam would expose the native Agent-backed send path, not connect the input to pshermes. No upstream core patch, feature-method replacement, DOM interception or inference was used in this check.

## Executed browser experiment

A temporary host-only Loader entry re-exported the current PoC Host implementation without its `dsh.client` metadata. A temporary overlay disabled the installed dual-face plugin and loaded that entry. Thus the browser loaded no pshermes custom composer, while the existing agentless PoC session remained available.

Before accepting input, the probe registered an authenticated exact Fetch route at `/api/session/prompt` that **only recorded and rejected delivery**. This stopped the request before native SessionController could resolve an Agent. It is a diagnostic guard, not a proposed production router.

Observed in the real browser:

- `customComposer:false`, standard contenteditable `true`, pshermes client absent from the boot graph.
- The standard Send button enabled after text was entered, even without selecting a model. A model selection is not a prerequisite merely to use this input; the Host still owns actual model admission.
- Clicking Send produced the following capture, with no native Agent:

```json
{
  "method": "session/prompt",
  "sessionId": "session-pshermes-poc",
  "requestIdPresent": true,
  "mode": "queue",
  "contentTypes": ["text"],
  "text": "標準入力欄の送信経路確認",
  "agentAvailable": false
}
```

The rejected probe was not an accepted turn or a successful backend response. No Agent, model or Hermes call was invoked. The guard and overlay were temporary and are not enabled in the normal PoC profile.

## Pinned source findings

These are source inspection results, distinct from the browser experiment.

| Boundary | Finding | Source |
| --- | --- | --- |
| Default input sink | Constructed internally; `InputHub.sink` is private and calls `conversation.sendSession`. | `packages/client/ui-conversation/src/client/input/hub.ts:100–122,228–241` |
| Conversation send | Builds the pending submission and invokes `SessionFace.prompt`; the public interface has no per-session sink installation. | `packages/client/ui-conversation/src/client/service.ts:40–72,229–289` |
| Client Session | Ordinary sessions call the fixed `remote.session.prompt` transport. The alternative is a typed native subagent address, not an external-runtime registry. | `packages/api/session-controller/src/client/sessions/session.ts:254–315` |
| Public Session service | Exposes retention, listing, creation and binding access; no send-transport registration was found. | `packages/api/session-controller/src/client/contract/sessions.ts:1–6,49–174` |
| Host prompt | Validates the request and constructs the source, then calls `commands.prompt`, which resolves a native Agent before admission. | `packages/api/session-controller/src/index.ts:461–485`, `commands.ts:319–363` |
| Slash/input sources | Trigger adjudication requires a matching leading trigger; it is not a replacement sink for arbitrary ordinary text. | Installed `dsh-client-ui-input-trigger/lib/client.js:1280–1287` |

References are to [the pinned upstream tree](https://github.com/deepseek-ai/deepseek-harness/tree/687f282), except the explicitly named installed bundle.

## Why the generic transport hooks are not a drop-in solution

- `connection.fetch.register` can claim `/api/session/prompt`, as the real probe demonstrated. However, the shared carrier rejects **every non-owner before calling an exact route**. Routing PoC requests there and forwarding ordinary requests with public `typertGateway.invoke` would still regress native authorized non-owner requests to 403. That consequence is source-verified, not a live non-owner regression test.
- `connection.rpc.intercept('/api')` is single-occupant and already held by Gateway. Registering another interceptor is not an additive session router.
- `connection/request` is public middleware, but it receives the raw IncomingMessage stream. Consuming the body to discover its session ID leaves the native continuation without its bytes. Stream replay, protocol duplication or private method replacement would be additional transport work, not an existing per-session hook.

Deciding source: installed `dsh-client-connection/lib/index.js:818–838,873–885,1045–1056`; `packages/api/gateway/src/index.ts:243–247,407–408,780–811`. These API limitations were independently checked by a read-only `gpt-6.1-sol:high` scout.

## Smallest missing extension to evaluate

A disposable, session-ID-keyed prompt admission registration in the Host Session Controller. Invoke it **after** existing authentication, access checks, schema/content validation and source construction, but **before** native Agent resolution. Pass the validated request, source and cancellation signal; sessions with no registration retain the current path. Keep the existing Remote result/error envelope rather than creating a second transport.

This is a proposal, **not an accepted upstream API or an implemented patch**. No new ADR is warranted before deciding whether to test it on an isolated pinned-upstream worktree.

A bounded experiment must prove unchanged native composer → registered agentless handler → durable correlated message → retired optimistic echo, with zero Agent/model calls. It must also compare ordinary owner, authorized non-owner and denied non-owner requests against baseline, and check duplicate request IDs, cancellation and unregister behavior.

Current status: native-input display and emission **verified**; per-session public routing **blocked by a missing hook** under the preserved-access constraints. Existing custom-composer echo remains a narrower PoC, not evidence that native submission has been integrated.

## C1 probe result (2026-10-21)

**C1 works, with a required correction to how it is installed.** Proven on the throwaway `pshermes-poc` profile with a temporary overlay; nothing was committed and no dsh source was edited.

| Attempt | Result |
| --- | --- |
| Assign `ctx.sessionController.prompt` on the instance | **fails silently**: no own property is created by the assignment, and readback still returns the original |
| `Object.defineProperty` on the instance | **fails** |
| `Object.defineProperty` on `Object.getPrototypeOf(service)` | **works**: readback returns the wrapper; the prototype descriptor is `writable:true, configurable:true` |

With the wrapper installed on the prototype and the PoC host half still running (session live):

- The **standard composer** (no `dsh.client` bundle loaded, `customComposer:false`) sent text; the wrapper logged `ENTER` for `session-pshermes-poc`, handled the turn, and the fixed reply rendered in the existing Chat view.
- A newly created ordinary session sent through the same composer logged `ENTER` → **`DELEGATE`**, and the original method ran.
- No native Agent existed for the PoC session while it was live.

### A second, more important finding

In the earlier probe where the whole pshermes package was disabled, the PoC session was not live. **Selecting its row then cold-resumed a native Agent** (`agent/created` for `session-pshermes-poc`). The "no dsh agent loop" property therefore depends on pshermes keeping the session live (published from one write handle); it is not a property of the stored session alone.

### Limits of this evidence

The probe mutated a class prototype process-wide, which is not a supported extension point and is not scoped to one session. The restore path was registered but not exercised (no HMR disable was performed). The ordinary session's final native outcome after delegation was not observed visually; only delegation itself was confirmed. Nothing here is integrated into the committed plugin.
