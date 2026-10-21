/**
 * pshermes prompt router: the one place that diverts a session's standard
 * composer submission away from dsh's Agent path.
 *
 * A submission arrives through the Host SessionController.prompt method. The
 * original is kept, and every session without a registered handler is handed
 * back to it untouched. Handlers are plugins: they answer the Cordis
 * `pshermes/prompt` parallel event and set `handled`.
 *
 * Not a supported dsh extension point: the prototype method is replaced while
 * this plugin is mounted and restored from the same effect. Pin the dsh
 * version; see docs/verification/2026-10-21-native-composer-routing.md.
 */

export const name = 'pshermes-prompt-router'

/** The Host service whose prompt method is routed. */
export const inject = ['sessionController']

/**
 * Mount the router.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx) {
  const service = ctx.sessionController
  const prototype = Object.getPrototypeOf(service)
  const original = Object.getOwnPropertyDescriptor(prototype, 'prompt')
  if (original === undefined || typeof original.value !== 'function') {
    throw new Error('pshermes-prompt-router: sessionController.prompt is not a prototype method')
  }

  async function routedPrompt(request, signal) {
    if (request === undefined || typeof request.sessionId !== 'string') {
      return original.value.call(this, request, signal)
    }
    const attempt = { sessionId: request.sessionId, request, signal, handled: false, result: undefined }
    await ctx.parallel('pshermes/prompt', attempt)
    if (!attempt.handled) return original.value.call(this, request, signal)
    return attempt.result
  }

  // The instance does not accept the replacement; the prototype does.
  Object.defineProperty(prototype, 'prompt', {
    ...original,
    value: routedPrompt,
  })
  ctx.effect(() => () => {
    Object.defineProperty(prototype, 'prompt', original)
  }, 'pshermes-prompt-router.restore')
}
