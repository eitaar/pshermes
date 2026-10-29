// Native abort cannot cancel an extension handler's awaited promise.
export default function (pi) {
  pi.registerCommand('pshermes-fixture-wait', { handler: async (_args, ctx) => {
    ctx.ui.notify('Fixture command waiting', 'info')
    await new Promise(() => {})
  } })
}
