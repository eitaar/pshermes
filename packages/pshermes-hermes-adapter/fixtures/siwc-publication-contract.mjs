import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { generation, preparePrivateDirectory, publishFixture, readFixtureState } from './siwc-publication-state.mjs'

/** Disposable separate-process authority/native consumers; never real OAuth. */
export async function probeSiwcPublication(fault = 'none') {
  assert(['none', 'retained-refresh', 'retained-access', 'wrong-expiry', 'unknown', 'crash', 'lost-lock', 'generation', 'generation-at-rename', 'lost-lock-at-rename', 'snapshot-stale', 'snapshot-extra', ...['store', 'snapshot'].flatMap(scope => ['permission', 'write', 'sync', 'rename'].map(point => scope + '-' + point))].includes(fault))
  const root = await fs.mkdtemp(join(tmpdir(), 'pshermes-siwc-publication-'))
  const directory = join(root, 'authority')
  const nativeRoots = ['a', 'b'].map(name => join(root, 'native-' + name))
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'PSHERMES_DSH_ENTRY']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]))
  const owned = []
  const audit = []
  const warmReady = Promise.withResolvers()
  const warm = new Set()
  let lockContention = false
  let held
  let report
  let faultTriggered = false
  let crashed
  let controlError
  const resume = () => {
    if (!held || !lockContention) return
    const source = held
    held = undefined
    void (async () => {
      const trigger = !fault.endsWith('-at-rename') || source.pausePhase === 'before-rename'
      if (trigger && /^(unknown|crash|lost-lock|generation)/.test(fault)) faultTriggered = true
      if (trigger && fault.startsWith('generation')) {
        const state = await readFixtureState(directory)
        await publishFixture(join(directory, 'oauth.json'), JSON.stringify({ ...state,
          generation: '22222222-2222-4222-8222-222222222222', attempt: null,
          credential: { accessToken: 'fixture-siwc-central-access-99', refreshToken: 'fixture-siwc-central-refresh-99', epoch: 99, expiresAt: 1000000 } }), audit)
      }
      if (trigger && fault.startsWith('lost-lock')) await fs.writeFile(join(directory, 'refresh.lock/owner.json'), 'foreign-fixture-owner')
      if (fault === 'crash') {
        source.crashedForTest = true
        crashed = source
        assert(source.cp.kill(), 'kill only the owned paused helper')
      } else source.cp.send({ type: 'continue' })
    })().catch(error => {
      controlError = error
      for (const child of owned) if (!child.closed) child.cp.kill()
    })
  }
  const launch = (file, args, environment, onMessage) => {
    const cp = spawn(process.execPath, [file, ...args], { cwd: root, env: environment,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    const child = { cp, stdout: '', stderr: '', closed: false }
    owned.push(child)
    cp.stdout.on('data', chunk => { child.stdout += chunk; if (child.stdout.length > 1048576) cp.kill() })
    cp.stderr.on('data', chunk => { child.stderr += chunk; if (child.stderr.length > 65536) cp.kill() })
    child.done = new Promise(resolve => {
      const timer = setTimeout(() => cp.kill(), 45000)
      const finish = code => { clearTimeout(timer); child.closed = true; resolve(code) }
      cp.once('error', () => finish(-1))
      cp.once('close', finish)
    })
    cp.on('message', message => onMessage(message, child))
    return child
  }
  const helper = async (index, now, selectedFault = now === 400000 ? fault : 'none') => {
    let response
    const child = launch(fileURLToPath(new URL('./siwc-publication-state.mjs', import.meta.url)),
      ['--resolve', directory, join(nativeRoots[index], 'siwc-access.json'), String(now), selectedFault], env, (message, source) => {
        if (message.type === 'result') { response = message; audit.push(...message.audit) }
        if (message.type === 'contended' && now === 400000) { lockContention = true; resume() }
        if (message.type === 'refresh-started' || message.type === 'before-rename') {
          source.pausePhase = message.type
          held = source
          resume()
        }
      })
    const code = await child.done
    if (child.crashedForTest) {
      assert(child.cp.signalCode, 'test crash must actually terminate the helper')
      throw Object.assign(new Error('fixture refresh outcome unknown'), { code: 'fixture/refresh-uncertain' })
    }
    assert.equal(code, 0, 'fixture helper exited: ' + child.stderr)
    assert(response, 'fixture helper must return a private result')
    if (!response.ok) throw Object.assign(new Error('fixture admission refused'), { code: response.code })
    assert.deepEqual(Object.keys(response.result).sort(), ['epoch', 'expiresAt', 'generation'])
    assert.equal(response.result.generation, generation)
    assert(Number.isSafeInteger(response.result.epoch) && response.result.epoch >= 0)
    assert(Number.isSafeInteger(response.result.expiresAt) && response.result.expiresAt - now > 300000)
    return response.result
  }
  try {
    for (const path of [root, directory, ...nativeRoots]) await preparePrivateDirectory(path)
    await publishFixture(join(directory, 'oauth.json'), JSON.stringify({ version: 1, generation, attempt: null,
      credential: { accessToken: 'fixture-siwc-central-access-0', refreshToken: 'fixture-siwc-central-refresh-0', epoch: 0, expiresAt: 600000 } }), audit)
    await publishFixture(join(directory, 'refresh.jsonl'), '', audit)
    const phases = [[], []]
    const natives = nativeRoots.map((nativeRoot, index) => {
      const reply = async (message, child) => {
        assert(Number.isSafeInteger(message.id))
        let result
        if (message.type === 'admit') {
          assert(['start', 'input-1', 'input-2'].includes(message.phase))
          assert(!phases[index].includes(message.phase))
          phases[index].push(message.phase)
          if (message.phase === 'input-2') {
            warm.add(index)
            if (warm.size === 2) warmReady.resolve()
            await warmReady.promise
          }
          result = await helper(index, message.phase === 'input-2' ? 400000 : 0)
        } else {
          assert.equal(message.type, 'wire-auth')
          const state = await readFixtureState(directory)
          result = message.authorization === 'Bearer ' + state.credential.accessToken
        }
        if (child.cp.connected) child.cp.send({ type: 'reply', id: message.id, ok: true, result })
      }
      return launch(fileURLToPath(new URL('./codex-native-contract.mjs', import.meta.url)),
        ['--codex-child', 'dsh', 'siwc-publication'], { ...env,
          HOME: nativeRoot, USERPROFILE: nativeRoot, APPDATA: nativeRoot, LOCALAPPDATA: nativeRoot,
          DSH_HOME: nativeRoot, HERMES_HOME: nativeRoot, PI_CODING_AGENT_DIR: nativeRoot, PI_OFFLINE: '1',
          TEMP: nativeRoot, TMP: nativeRoot, CODEX_CONTRACT_ROOT: nativeRoot,
          SIWC_FIXTURE_SESSION_ID: 'siwc-publication-' + ['a', 'b'][index], OPENAI_API_KEY: 'sk-fixture-ambient-forbidden',
        }, (message, child) => {
          void reply(message, child).catch(error => {
            if (child.cp.connected) child.cp.send({ type: 'reply', id: message.id, ok: false,
              code: /^fixture\/[a-z-]+$/.test(error.code) ? error.code : 'fixture/orchestration-failed' })
          })
        })
    })
    const exits = await Promise.all(natives.map(child => child.done))
    if (controlError) throw controlError
    const sessions = natives.map((child, index) => {
      assert.equal(exits[index], 0, 'native fixture exited: ' + child.stderr)
      try { return JSON.parse(child.stdout) }
      catch { throw new Error('native fixture must return one sanitized JSON result') }
    })
    assert.deepEqual(phases, [['start', 'input-1', 'input-2'], ['start', 'input-1', 'input-2']])
    const state = await readFixtureState(directory)
    // Independent worked examples, not the helper's credential constructor.
    const expectedCredentials = {
      0: { accessToken: 'fixture-siwc-central-access-0', refreshToken: 'fixture-siwc-central-refresh-0', epoch: 0, expiresAt: 600000 },
      1: { accessToken: 'fixture-siwc-central-access-1', refreshToken: 'fixture-siwc-central-refresh-1', epoch: 1, expiresAt: 1000000 },
      99: { accessToken: 'fixture-siwc-central-access-99', refreshToken: 'fixture-siwc-central-refresh-99', epoch: 99, expiresAt: 1000000 },
    }
    const centralCredentialMatchesExpected = isDeepStrictEqual(state.credential, expectedCredentials[state.credential.epoch])
    const refreshes = (await fs.readFile(join(directory, 'refresh.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => {
      try { return JSON.parse(line) } catch { throw new Error('invalid synthetic refresh record') }
    })
    const nativeEpochsAtRefusal = await Promise.all(nativeRoots.map(async path => {
      try { return JSON.parse(await fs.readFile(join(path, 'siwc-access.json'), 'utf8')).epoch }
      catch { throw new Error('invalid fixture native access snapshot') }
    }))
    let lockRetainedBeforeRepair = false
    let manualRepairAfterExit = false
    if (fault === 'crash' || fault.startsWith('lost-lock')) {
      lockRetainedBeforeRepair = (await fs.lstat(join(directory, 'refresh.lock'))).isDirectory()
      assert(owned.every(child => child.closed), 'manual fixture repair requires all owned processes exited')
      await fs.rm(join(directory, 'refresh.lock'), { recursive: true })
      manualRepairAfterExit = true
    }
    let restartRefusal
    let refreshCallsAfterRestart = refreshes.length
    let restartPreservedState = true
    if (fault !== 'none') {
      try { await helper(0, 400000, 'none') } catch (error) { restartRefusal = error.code }
      refreshCallsAfterRestart = (await fs.readFile(join(directory, 'refresh.jsonl'), 'utf8')).split('\n').filter(Boolean).length
      restartPreservedState = JSON.stringify(await readFixtureState(directory)) === JSON.stringify(state)
    }
    const nativeFiles = (await Promise.all(nativeRoots.map(async path => {
      const entries = await fs.readdir(path, { recursive: true, withFileTypes: true })
      return Promise.all(entries.filter(entry => entry.isFile()).map(entry => fs.readFile(join(entry.parentPath, entry.name), 'utf8')))
    }))).flat()
    report = { centralCredentialMatchesExpected, faultTriggered, lockRetainedBeforeRepair, manualRepairAfterExit,
      crashObserved: !!crashed?.closed && !!crashed.cp.signalCode, nativeEpochsAtRefusal, restartRefusal, refreshCallsAfterRestart, restartPreservedState,
      injections: audit.filter(entry => entry.injected).map(entry => ({ point: entry.injected, wroteBytes: entry.wroteBytes })),
      nativePids: natives.map(child => child.cp.pid), sessions, lockContention,
      refreshCalls: refreshes.length, refreshPids: refreshes.map(entry => entry.pid), centralEpoch: state.credential.epoch,
      attemptPending: state.attempt !== null, generationUnchanged: state.generation === generation,
      refreshInNativeFiles: nativeFiles.some(content => content.includes('fixture-siwc-central-refresh-')),
      permissionChecksBeforeWrites: audit.length > 0 && audit.every(entry => entry.protectedBeforeWrite && entry.wasEmpty),
      stagedFilesRemaining: (await fs.readdir(root, { recursive: true })).filter(name => name.endsWith('.tmp')).length,
    }
    report.secretInOutput = /fixture-siwc-central-(?:access|refresh)-|sk-fixture-ambient-forbidden/.test(
      JSON.stringify(report) + owned.map(child => child.stdout + child.stderr).join(''))
    return report
  } finally {
    for (const child of owned) if (!child.closed) child.cp.kill()
    await Promise.allSettled(owned.map(child => child.done))
    if (report) report.childrenExited = owned.every(child => child.closed)
    await fs.rm(root, { recursive: true, force: true })
  }
}
