import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {test} from 'node:test'

const root = process.env.PSHERMES_CHANGE_FIXTURE_ROOT
const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION
const enabled = process.env.PSHERMES_PI_CHANGE_BROWSER === '1' && root && entry && session
const replay = process.env.PSHERMES_CHANGE_REPLAY === '1'
const marker = 'pshermes-disposable-offline-change-matrix'
const cases = [['basic', 4], ['revert', 2], ['failed', 1], ['denied', 1], ['limits', 8], ['abort', 1]]
function browser(...args) {
  // Do not echo command arguments: private login URLs may be used by the launcher.
  let reply
  try {reply = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], {
    encoding: 'utf8', timeout: 40_000, stdio: 'pipe',
  }))} catch {throw new Error('Browser command failed: ' + args[0])}
  assert.equal(reply.success, true, reply.error)
  return reply.data?.result
}
const evaluate = script => browser('eval', script)
const state = () => evaluate('(async()=>fetch("/api/change-fixture/state").then(r=>r.json()))()')
const selected = () => evaluate('document.querySelector("[data-conversation-session]")?.dataset.conversationSession')
// The CLI does not await a promise returned to `wait --fn`, so poll here instead.
const until = (check, label, timeoutMs = 120_000) => {
  const end = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out: ' + label)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
  }
}
const assertView = id => assert.equal(selected(), id)
function expand() {
  evaluate('for(const b of document.querySelectorAll("button"))if((b.textContent.startsWith("Completed in")||b.textContent.startsWith("Stopped in"))&&b.getAttribute("aria-expanded")==="false")b.click()')
  evaluate('for(const b of document.querySelectorAll("button[data-process-activity]"))if(b.getAttribute("aria-expanded")==="false")b.click()')
  evaluate('for(const b of document.querySelectorAll("[data-tool] [data-disclosure-row]"))if(b.getAttribute("aria-expanded")==="false")b.click()')
  evaluate('for(const b of document.querySelectorAll("button[data-process-activity]"))if(b.getAttribute("aria-expanded")==="false")b.click()')
}
const arm = () => evaluate(`(()=>{window.__matrixSends=[];const original=window.__matrixOriginalFetch??=window.fetch;window.fetch=function(input,init){const u=typeof input==='string'?input:input?.url??String(input);if(u.includes('/api/session/prompt')||u.includes('/api/commands/execute'))window.__matrixSends.push(u);return original.apply(this,arguments)};return true})()`)
function inspect(record) {
  const {id, scenario, count} = record
  assertView(id)
  const view = state().views.find(v => v.id === id)
  assert(view && !view.mapping.pending)
  assert.equal(view.mapping.storedId, record.nativeId)
  const results = view.events.filter(e => e.type === 'tool/result')
  assert.equal(results.length, count)
  expand()
  const cards = evaluate('[...document.querySelectorAll("[data-tool]")].map(n=>({text:n.innerText,diff:!!n.querySelector("[data-diff]"),visible:n.checkVisibility(),state:n.dataset.state}))')
  assert.equal(cards.length, count, scenario + ': actual tool cards')
  assert(cards.every(c => c.visible), scenario + ': cards must be visibly expanded')
  assert.equal(cards.filter(c => c.diff).length, scenario === 'basic' ? 3 : scenario === 'revert' ? 2 : 0)
  for (const [i, result] of results.entries())if (result.data.message.isError)assert.notEqual(cards[i].state, 'ok', scenario + ': native error cannot become success')
  if (scenario === 'basic') {
    for (const [i, counts] of [[0, /\+3\s*-0/], [1, /\+1\s*-1/], [2, /\+2\s*-2/]])assert.match(cards[i].text, counts)
    assert.match(cards[3].text, /No file-content change observed/)
    assert(!/[+]\d/.test(cards[3].text), 'no-op must not get guessed additions')
  } else if (scenario === 'revert') {
    assert(cards.every(c => /\+1\s*-1/.test(c.text)))
  } else if (scenario === 'failed')assert.match(cards[0].text, /missing text|not found|could not find/i)
  else if (scenario === 'denied')assert.match(cards[0].text, /Fixture policy denial/)
  else if (scenario === 'limits') {
    assert(cards.every(c => !/[+]\d/.test(c.text)), 'excluded evidence must not get guessed additions')
    assert.equal(results.filter(e => e.data.message.isError).length, 1)
    assert(cards.some(c => /size-limit/.test(c.text)))
    assert(cards.some(c => /capture-unavailable/.test(c.text)))
  } else if (scenario === 'abort') {
    // Stock failed-call cards keep error text; retained partial hunks open in Review.
    assert.equal(results[0].data.meta.partial, true)
    assert.match(cards[0].text, /Partial file change/)
  }
  const announcements = view.events.filter(e => e.type === 'workspace/changes')
  assert.equal(announcements.length, ['basic', 'abort'].includes(scenario) ? 1 : 0)
  if (announcements.length) {
    const seq = announcements[0].seq
    const summary = evaluate(`(async()=>{const r=await fetch('/api/changes.summary?sessionId='+${JSON.stringify(id)}+'&seq=${seq}');return {status:r.status,value:await r.json()}})()`)
    assert.equal(summary.status, 200)
    assert.equal(summary.value.added, scenario === 'basic' ? 3 : 1)
    assert.equal(summary.value.deleted, 0)
    const file = scenario === 'basic' ? 'sample.txt' : 'abort-after.txt'
    const button = `button[aria-label="View changes to ${file}"]`
    browser('click', button)
    browser('wait', 'button[aria-label="Choose the file to review"]')
    const history = evaluate(`document.querySelector(${JSON.stringify('[data-slot="sidebar.right.pane.tab"]')}).innerText`)
    assert.match(history, scenario === 'basic' ? /ALPHA[\s\S]*OMEGA/ : /applied before abort/)
    const current = `button[aria-label^="Open "][aria-label$="${file} in sidebar"]`
    browser('click', current)
    browser('wait', '[data-textpreview-state="text"]')
    const preview = evaluate('Array.from(document.querySelectorAll("[data-textpreview-state=text]"),n=>n.innerText).join("\\n")')
    assert.match(preview, scenario === 'basic' ? /CURRENT CONTENT DIFFERS/ : /applied before abort/)
    record.seq = seq
  } else assert.equal(evaluate(`document.querySelectorAll(${JSON.stringify('button[aria-label^="View changes to "]')}).length`), 0)
  browser('screenshot', join(root, `${scenario}-${replay ? 'restart' : 'initial'}.png`))
  return view
}
function choose(id) {
  const row = `[data-row-key="session:${id}"]`
  const workspace = '[data-row-key^="workspace:"]'
  browser('wait', workspace)
  if (evaluate(`document.querySelector(${JSON.stringify(workspace)}).getAttribute('aria-expanded')`) === 'false')browser('click', workspace)
  if (!evaluate(`!!document.querySelector(${JSON.stringify(row)})`)) {
    browser('wait', '[data-row-key^="overflow:"]')
    evaluate(`document.querySelector(${JSON.stringify('[data-row-key^="overflow:"]')}).scrollIntoView({block:'center'})`)
    browser('click', '[data-row-key^="overflow:"]')
  }
  browser('wait', row)
  evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`)
  browser('click', row)
  browser('wait', `[data-conversation-session="${id}"]`)
}

// Mutation opt-in is guarded by a scratch marker, exact root, dedicated endpoint
// and native/view identities; never point this test at an owner profile.
test('offline Pi change matrix renders real cards and retained historical/current previews', {skip: !enabled, timeout: 600_000}, async () => {
  assert.equal(readFileSync(join(root, 'fixture-marker'), 'utf8'), marker)
  const owner = JSON.parse(readFileSync(join(root, 'owner.json')))
  const login = [...readFileSync(owner.logfile, 'utf8').matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)].at(-1)?.[0]
  assert(login, 'Inspect this owned Host before another launch')
  const origin = new URL(login).origin
  if (replay) {
    const auth = await fetch(login, {redirect: 'manual', signal: AbortSignal.timeout(5000)})
    assert.equal(auth.status, 303)
    const cookie = auth.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    const ready = await fetch(new URL(login).origin + '/api/change-fixture/state', {headers: {cookie}, signal: AbortSignal.timeout(5000)})
    assert.equal(ready.status, 200, 'Cold Host restart must restore the real persisted Pi views; inspect its private activation log')
  }
  const initial = state()
  assert.equal(initial.fixture, marker)
  assert.equal(resolve(initial.root), resolve(root))
  assert.equal(evaluate('location.origin'), origin)
  evaluate('(()=>{const d=document.querySelector("[role=dialog]");const b=d&&[...d.querySelectorAll("button")].find(x=>/^(閉じる|Close)$/.test(x.getAttribute("aria-label")||x.textContent.trim()));if(b){b.click();return true}return false})()')
  const path = join(root, 'matrix-result.json')
  let report
  if (replay || existsSync(path)) {
    report = JSON.parse(readFileSync(path))
    assert.deepEqual(report.records.map(r => [r.scenario, r.count]), cases, 'Incomplete capture must not be automatically resent')
    if (replay) {
      assert.equal(report.phase, 'verified-reload')
      assert.notEqual(report.pid, owner.pid, 'Replay must use a different Host process')
    } else {
      assert.equal(report.pid, owner.pid)
      assert(['captured-abort', 'verified-reload'].includes(report.phase), 'Only complete captures can resume read-only inspection')
    }
  } else {
    report = {root, pid: owner.pid, phase: 'starting', records: []}
    for (const [scenario, count] of cases) {
      let id
      if (scenario === 'basic' && process.env.PSHERMES_CHANGE_VIEW) {
        id = process.env.PSHERMES_CHANGE_VIEW
        assert(initial.views.some(v => v.id === id), 'Preflight view must belong to this fixture')
        choose(id)
      } else {
        browser('click', 'button[aria-label^="現在のモード:"]')
        browser('wait', '[role=menuitem]')
        browser('find', 'role', 'menuitem', 'click', '--name', 'Pi', '--exact')
        browser('wait', '[data-conversation-session^="session-pshermes-pi-"]')
        id = selected()
        assert(!report.records.some(r => r.id === id), 'Each scenario gets a fresh owned view')
        assert(state().views.some(v => v.id === id))
        report.phase = 'submitting-' + scenario
        report.pendingId = id
        writeFileSync(path, JSON.stringify(report, null, 2))
        assertView(id)
        browser('fill', '[role=textbox][data-lexical-editor]', scenario)
        browser('press', 'Enter')
      }
      until(() => {
        const v = state().views.find(candidate => candidate.id === id)
        return v?.status === 'idle' && !v.mapping?.pending
          && v.events.filter(event => event.type === 'tool/result').length === count
      }, scenario + ' turn results')
      assertView(id)
      const view = state().views.find(v => v.id === id)
      report.records.push({scenario, count, id, nativeId: view.mapping.storedId})
      report.phase = 'captured-' + scenario
      writeFileSync(path, JSON.stringify(report, null, 2))
    }
    // Deliberately change only today's scratch file: historical evidence must
    // remain ALPHA/beta/OMEGA while the authorized current-file reader differs.
    writeFileSync(join(root, 'workspace/sample.txt'), 'CURRENT CONTENT DIFFERS\n')
  }
  arm()
  for (const record of report.records) {choose(record.id); inspect(record)}
  assert.deepEqual(evaluate('window.__matrixSends'), [], 'Inspection must not send prompts or commands')
  browser('reload', '--wait-until', 'domcontentloaded')
  arm()
  for (const record of report.records) {choose(record.id); inspect(record)}
  assert.deepEqual(evaluate('window.__matrixSends'), [])
  report.phase = replay ? 'verified-restart' : 'verified-reload'
  if (replay)report.restartedPid = owner.pid
  writeFileSync(path, JSON.stringify(report, null, 2))
})
