export const name = 'pshermes-managed-default-bridge'
export const inject = ['agentDefaultModel']

/** Read the native default from its isolated realm without publishing its writer. */
export function apply(ctx) {
  ctx.provide('pshermesManagedDefault', {
    currentSelection: () => ctx.agentDefaultModel.currentSelection(),
  })
}
