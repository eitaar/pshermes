export const name = 'pshermes-managed-default'
export const inject = ['pshermesManagedDefault']

/** Keep native session selection; only suppress its persistent-default side effect. */
export function apply(ctx) {
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ctx.pshermesManagedDefault.currentSelection(),
    async saveSelection() {},
  })
}
