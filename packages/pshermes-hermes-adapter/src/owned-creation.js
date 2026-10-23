/** Native blank reuse must not recompose an external Agent into a dsh preset. */
export function guardOwnedCreation(ctx, ownerOf) {
  const controller = ctx.sessionController
  const original = controller.create
  const create = async function (request) {
    const owner = ownerOf(request.sessionId)
    if (!owner) return original.call(this, request)
    if (request.agentPreset !== owner) {
      // A native New Session may propose any workspace blank. Mint a native identity instead.
      const { sessionId: _sessionId, ...fresh } = request
      if (request.agentPreset !== undefined) throw new Error('Cannot change the owner of an external conversation')
      return original.call(this, fresh)
    }
    const agent = ctx.agents.get(request.sessionId)
    const workspace = request.workspaceId === undefined ? undefined : ctx.workspaceRegistry.get(request.workspaceId)
    if (!agent || agent.session.header.agentPreset !== owner
      || (request.workspaceId !== undefined && (!workspace || !workspace.sessionIds.includes(request.sessionId)))
      || (workspace && request.cwd !== undefined)
      || ((workspace?.path ?? request.cwd) !== undefined && (workspace?.path ?? request.cwd) !== agent.session.header.cwd)
      || ctx.workspaceRegistry.archivedSessionIds?.includes(request.sessionId)) {
      throw new Error('External conversation ownership or workspace could not be verified')
    }
    return { sessionId: request.sessionId, agentPreset: owner }
  }
  controller.create = create
  ctx.effect(() => () => { if (controller.create === create) controller.create = original }, 'pshermes.owned-create-guard')
}
