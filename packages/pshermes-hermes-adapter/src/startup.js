#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepareModelConfiguration, publishModelConfiguration } from './model-configuration.js'
import { defect } from './model-registry.js'
import { discoverBackend } from './backend.js'
import { validateNativeConfiguration } from './native-model-validation.js'
import { openHostOwnership } from './host-ownership.js'
import { inspectCentralAuthentication } from './central-auth.js'
import { hasHostOwnership, ownershipNonceEnvironment } from './host-lifecycle.js'

const samePath = (left, right) => process.platform === 'win32'
  ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right)

export async function runStartup(options, deps = {}) {
  if (options.check || (!options.guarded && !await hasHostOwnership(options.directory))) return runPreflight(options, deps)
  const guard = await openHostOwnership({ directory: options.directory })
  const nonce = await guard.reserve('startup')
  let launched = false
  let failure
  try {
    return await runPreflight(options, { ...deps,
      publish: async plan => {
        await guard.assertLauncher(nonce)
        return (deps.publish ?? publishModelConfiguration)(plan)
      },
      launch: async request => {
        await guard.assertLauncher(nonce)
        // Once spawn is attempted, only verified sealed shutdown may release ownership.
        launched = true
        const result = await (deps.launch ?? launch)({ ...request, ownership: { directory: options.directory, nonce, guard } })
        return { ...result, ownershipRetained: result.ownershipRetained !== false }
      },
    })
  } catch (error) { failure = error; throw error }
  finally {
    if (!launched) {
      try { await guard.release(nonce) }
      catch (cleanup) {
        if (failure) throw new AggregateError([failure, cleanup], 'Model configuration: startup and ownership cleanup failed; ownership retained')
        throw cleanup
      }
    }
  }
}

async function runPreflight(options, deps) {
  const plan = await (deps.prepare ?? prepareModelConfiguration)(options.directory)
  const env = deps.env ?? process.env
  const profileConfig = join(env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', options.profile, 'cordis.patch.yml')
  const hermesHome = env.HERMES_HOME ?? (process.platform === 'win32'
    ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'hermes') : join(homedir(), '.hermes'))
  if (!samePath(plan.registry.runtimes.dsh.configFile, profileConfig)) defect('runtimes.dsh', 'configFile must be the selected native profile patch')
  if (!samePath(plan.registry.runtimes.hermes.directory, hermesHome)) defect('runtimes.hermes', 'directory must be the existing native Hermes home; no second installation')
  await (deps.validate ?? validateNativeConfiguration)(plan, options.dshEntry)
  const chatgpt = Object.values(plan.registry.providers).some(provider => provider.enabled !== false && provider.auth === 'chatgpt')
  if (chatgpt && !options.check && !options.guarded && !await hasHostOwnership(options.directory)) defect('startup', 'ChatGPT requires guarded Host ownership')
  if (chatgpt) await inspectCentralAuthentication(join(options.directory, '.pshermes-auth'))
  if (options.check) return { checked: true, conflicts: plan.conflicts }
  if (!options.stopped) defect('startup', 'stop all affected runtimes and pass --stopped explicitly; live application is not supported in Phase 1')
  if (await (deps.discover ?? discoverBackend)()) defect('startup', 'Hermes is already running; stop it explicitly before projecting configuration')
  await (deps.publish ?? publishModelConfiguration)(plan)
  const launchEnvironment = { ...env }
  const environmentKey = key => process.platform === 'win32' ? key.toUpperCase() : key
  const managedKeys = new Set(Object.values(plan.registry.providers).filter(provider => provider.apiKeyEnv !== undefined).map(provider => environmentKey(provider.apiKeyEnv)))
  for (const key of Object.keys(launchEnvironment)) if (managedKeys.has(environmentKey(key))) delete launchEnvironment[key]
  return (deps.launch ?? launch)({ entry: options.dshEntry, profile: options.profile, args: options.args ?? [],
    env: { ...launchEnvironment, ...plan.environments.dsh, PSHERMES_MODEL_CONFIG_DIR: plan.directory },
  })
}
function launch({ entry, profile, args, env, ownership }) {
  return new Promise((resolveLaunch, reject) => {
    const launchEnv = { ...env }
    for (const key of Object.keys(launchEnv)) if (key.toUpperCase() === ownershipNonceEnvironment) delete launchEnv[key]
    if (ownership) launchEnv[ownershipNonceEnvironment] = ownership.nonce
    const preload = ownership ? ['--import', new URL('./host-bootstrap.js', import.meta.url).href] : []
    const child = spawn(process.execPath, [...preload, entry, '--profile', profile, ...args], {
      env: launchEnv, stdio: ownership ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit', windowsHide: false,
    })
    let approved = false
    let checking = false
    let failure
    const refused = () => {
      failure = new Error('Model configuration: Host ownership handshake failed; ownership retained')
      child.kill()
    }
    const timer = ownership ? setTimeout(refused, 30000) : undefined
    const claimed = async message => {
      if (message?.type !== 'pshermes/host-claimed' || checking) return
      checking = true
      try {
        if (message.pid !== child.pid || Object.keys(message).sort().join() !== 'pid,type') throw new Error('invalid claim')
        await ownership.guard.assertClaimed(ownership.nonce, child.pid)
        if (failure || !child.connected) throw new Error('claim expired')
        approved = true
        clearTimeout(timer)
        child.off('message', claimed)
        child.send({ type: 'pshermes/host-approved' }, error => { if (error) refused() })
      } catch { refused() }
    }
    if (ownership) child.on('message', claimed)
    const forward = signal => { if (!child.killed) child.kill(signal) }
    const interrupt = () => forward('SIGINT')
    const terminate = () => forward('SIGTERM')
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate)
    const cleanup = () => {
      clearTimeout(timer); child.off('message', claimed)
      process.off('SIGINT', interrupt); process.off('SIGTERM', terminate)
    }
    child.once('error', () => { cleanup(); reject(new Error('Model configuration: Host launch failed; no fallback was used')) })
    child.once('exit', async (code, signal) => {
      cleanup()
      if (failure || (ownership && !approved)) {
        reject(failure ?? new Error('Model configuration: Host exited without ownership approval; ownership retained'))
        return
      }
      let ownershipRetained = !!ownership
      if (ownership && code === 0) {
        try { await ownership.guard.release(ownership.nonce, { requireShutdown: true, settleMs: 10000 }); ownershipRetained = false }
        catch { /* Unknown or incomplete cleanup retains the durable exclusion. */ }
      }
      resolveLaunch({ exitCode: code ?? (signal ? 1 : 0), ...(ownership ? { ownershipRetained } : {}) })
    })
  })
}
function parseArguments(args) {
  const options = { args: [] }
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]
    if (argument === '--') { options.args = args.slice(index + 1); break }
    if (argument === '--check') options.check = true
    else if (argument === '--stopped') options.stopped = true
    else if (argument === '--guarded') options.guarded = true
    else if (['--config-dir', '--dsh-entry', '--profile'].includes(argument)) {
      const key = { '--config-dir': 'directory', '--dsh-entry': 'dshEntry', '--profile': 'profile' }[argument]
      if (!args[index + 1] || args[index + 1].startsWith('--') || options[key] !== undefined) defect('arguments', 'missing or duplicate option')
      options[key] = args[++index]
    } else defect('arguments', 'usage: pshermes --config-dir DIR --dsh-entry DSH_JS --profile NAME [--check | --stopped] [--guarded] [-- app-args]')
  }
  if (!options.directory || !isAbsolute(options.directory) || !options.dshEntry || !isAbsolute(options.dshEntry)
    || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(options.profile ?? '')) defect('arguments', 'absolute config-dir/dsh-entry and explicit profile required')
  // Prevent a later native overlay/profile switch from bypassing the validated projection.
  if (options.args.some(arg => /^--(?:patch|profile|from-default-profile|dump-config|dump-default-config|dump-config-schema)(?:=|$)/.test(arg))) defect('arguments', 'native configuration overrides are not allowed after preflight')
  return options
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const account = process.argv[2] === 'auth'
    let result
    if (process.argv[2] === 'recover') {
      console.log(JSON.stringify(await (await import('./request-recovery.js')).runRequestRecovery(process.argv.slice(3))))
      result = { exitCode: 0 }
    } else if (account) {
      await (await import('./account-cli.js')).runAccountCli(process.argv.slice(3))
      result = { exitCode: 0 }
    } else result = await runStartup(parseArguments(process.argv.slice(2)))
    if (result.checked) console.log(`Model configuration preflight passed for pi/hermes/dsh; ${result.conflicts.length} native section(s) will be replaced in managed fields only. Not Active; no inference performed.`)
    if (result.ownershipRetained) console.error('Managed Host exited; ownership retained until native consumer cleanup is verified.')
    process.exitCode = result.exitCode ?? 0
  } catch (error) {
    // Never render parser/native exception payloads, which may contain credentials.
    console.error(process.argv[2] === 'recover'
      ? 'Recovery refused. Verify acknowledgment, exact requests, exited owners and settled authentication; private details were not logged.'
      : process.argv[2] === 'auth'
      ? 'Account operation refused. Check consent, account selection and stopped Host ownership; private details were not logged.'
      : error instanceof Error && error.message.startsWith('Model configuration:')
      ? error.message : 'Model configuration: startup failed; Host not started; inspect local configuration (details redacted)')
    process.exitCode = 1
  }
}
