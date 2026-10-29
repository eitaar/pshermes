/**
 * The official observer keeps running, but inside a named service realm, so the
 * root `workspaceChanges` is free for the adapter's retained Pi evidence. This
 * entry sees the realm's native implementation and republishes it under a
 * different name for the adapter to delegate to.
 */
export const name = 'pshermes-changes-bridge'
export const inject = ['workspaceChanges']

export function apply(ctx) {
  ctx.provide('pshermesNativeChanges', {
    summary: (sessionId, seq) => ctx.workspaceChanges.summary(sessionId, seq),
    diff: (sessionId, seq, index, signal) => ctx.workspaceChanges.diff(sessionId, seq, index, signal),
  })
}
