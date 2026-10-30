import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION
const enabled = process.env.PSHERMES_PI_STOP_BROWSER === '1' && entry && session
const artifacts = process.env.PSHERMES_STOP_ARTIFACTS

function browser(...args) {
  const reply = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], {
    encoding: 'utf8', timeout: 40_000,
  }))
  assert.equal(reply.success, true, reply.error)
  return reply.data?.result
}

// Only enable against the isolated offline Host with pi-command-fixture.js loaded.
test('a waiting Pi command can be stopped from the real composer without reload or resend', {
  skip: !enabled, timeout: 120_000,
}, async () => {
  browser('press', 'Escape')
  browser('click', 'button[aria-label^="現在のモード:"]')
  browser('find', 'role', 'menuitem', 'click', '--name', 'Pi', '--exact')
  browser('wait', '--fn', 'document.querySelector("[data-conversation-session]")?.dataset.conversationSession?.startsWith("session-pshermes-pi-")')
  const id = browser('eval', 'document.querySelector("[data-conversation-session]").dataset.conversationSession')
  const assertView = () => assert.equal(browser('eval', 'document.querySelector("[data-conversation-session]").dataset.conversationSession'), id)
  const settings = () => browser('eval', `(async () => fetch('/api/pshermes/pi/settings?sessionId=' + ${JSON.stringify(id)}).then(r => r.json()))()`)
  const deadline = Date.now() + 30_000
  while (settings().status !== 'ready') {
    assert(Date.now() < deadline, 'isolated Pi must be ready before submitting any command')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const run = name => {
    assertView()
    browser('focus', '[role=textbox][data-lexical-editor]')
    browser('press', 'Control+a')
    browser('press', 'Backspace')
    browser('type', '[role=textbox][data-lexical-editor]', '/' + name)
    browser('wait', '[role=option]')
    assert(browser('eval', `Array.from(document.querySelectorAll('[role=option]')).some(n => n.textContent.startsWith(${JSON.stringify(name)}))`))
    browser('press', 'Enter')
    browser('press', 'Enter')
  }
  run('pshermes-fixture-wait')
  browser('wait', '--text', 'Running…')
  const button = `button[data-pshermes-command-stop="${id}"]`
  assert.equal(browser('eval', `!!document.querySelector(${JSON.stringify(button)})`), true,
    'a locked nonempty command draft must offer Stop')
  if (artifacts) browser('screenshot', join(artifacts, 'command-stop-visible.png'))
  assertView()
  browser('click', button)
  browser('wait', `[data-pshermes-recovery="${id}"]`)
  assertView()
  assert.equal(settings().recoveryRequired, true)
  assert.equal(browser('eval', `!!document.querySelector(${JSON.stringify(button)})`), false, 'Stop retires when the command finishes')
  assert.equal(browser('eval', 'document.querySelector("[role=textbox][data-lexical-editor]").getAttribute("contenteditable")'), 'true')
  if (artifacts) browser('screenshot', join(artifacts, 'command-stop-unknown.png'))
  browser('click', `button[data-pshermes-discard="${id}"]`)
  browser('wait', '--fn', `!document.querySelector('[data-pshermes-recovery="${id}"]')`)
  assert.equal(settings().recoveryRequired, undefined)
  run('pshermes-fixture-stats')
  browser('wait', '--text', '"networkRequests":0')
  assertView()
  assert.equal(settings().recoveryRequired, undefined)
  if (artifacts) browser('screenshot', join(artifacts, 'command-stop-followup.png'))
})
