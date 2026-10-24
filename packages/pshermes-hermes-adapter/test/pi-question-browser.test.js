import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION
const view = process.env.PSHERMES_PI_QUESTION_VIEW

// Opt-in: an isolated Host with a /pshermes-question-test fixture invoking the installed Pi tool.
// Never install that verification command into the user's preview or ask a model to manufacture UI events.
test('Pi questions use the real dsh composer and return native selections, text, cancellation and No', {
  skip: !entry || !session || !view,
}, () => {
  const browser = (...args) => {
    const result = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], { encoding: 'utf8', timeout: 35_000 }))
    assert.equal(result.success, true, result.error)
    return result.data?.result
  }
  const owner = () => assert.equal(browser('eval', 'document.querySelector("[data-conversation-session]")?.dataset.conversationSession'), view)
  const results = `Array.from(document.querySelectorAll('[data-state="ok"]')).filter(n => n.textContent.includes('QUESTION_RESULT:'))`
  const run = args => {
    owner()
    // A leftover card from an interrupted run would cover the composer.
    if (browser('eval', '!!document.querySelector("[role=radiogroup],[role=group]")')) {
      browser('click', 'button[aria-label="Dismiss all questions"]')
      browser('wait', '--fn', '!document.querySelector("[role=radiogroup],[role=group]")')
    }
    const count = browser('eval', `${results}.length`)
    browser('focus', '[role=textbox]')
    browser('press', 'Control+a')
    browser('press', 'Backspace')
    assert.equal(browser('eval', 'document.querySelector("[role=textbox]").innerText.trim()'), '')
    browser('type', '[role=textbox]', '/pshermes-question-test')
    browser('wait', '[role=option]')
    browser('press', 'Enter')
    if (args) browser('type', '[role=textbox]', args)
    browser('press', 'Enter')
    return count
  }
  const submitted = before => {
    browser('wait', '--fn', `${results}.length === ${before + 1}`)
    owner()
    assert.equal(browser('eval', '!!document.querySelector("[data-pshermes-pi-dialog]")'), false)
    return browser('eval', `${results}.at(-1).textContent`)
  }
  const submit = () => browser('find', 'role', 'button', 'click', '--name', 'Submit', '--exact')
  const native = () => {
    browser('wait', '--fn', '!!document.querySelector("[role=radiogroup],[role=group]")')
    owner()
    assert.equal(browser('eval', `!!document.querySelector('style[data-plugin-css="@deepseek-ai/dsh-client-ui-user-questions/QuestionComposer.module.css"]')`), true)
    assert.equal(browser('eval', '!!document.querySelector("[data-pshermes-pi-dialog]")'), false)
  }

  // Pi loads its extension catalog during startup; commands are unlisted until ready.
  browser('eval', `(async () => {
    for (let i = 0; i < 225; i++) {
      const r = await fetch('/api/pshermes/pi/settings?sessionId=' + ${JSON.stringify(view)});
      const s = await r.json();
      if (s.status === 'ready') return true;
      if (s.status === 'unavailable') return false;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    return false;
  })()`)

  let count = run()
  native()
  assert.equal(browser('eval', 'document.querySelector("h2").textContent'), 'Choose a verification option', 'Pi header stays out of the title')
  assert.match(browser('eval', 'document.querySelector("[role=radiogroup],[role=group]").closest("section").innerText'), /^Native test/)
  browser('find', 'role', 'radio', 'click', '--name', 'Second — Second value', '--exact')
  submit()
  assert.match(submitted(count), /"kind":"option","answer":"Second"/)

  count = run()
  native()
  browser('fill', 'textarea[placeholder="Type your answer"]', 'My own answer')
  submit()
  assert.match(submitted(count), /"kind":"custom","answer":"My own answer"/)

  count = run()
  native()
  browser('click', 'button[aria-label="Dismiss all questions"]')
  assert.match(submitted(count), /"cancelled":true/)

  count = run('confirm')
  native()
  browser('find', 'role', 'radio', 'click', '--name', 'No', '--exact')
  submit()
  assert.match(submitted(count), /QUESTION_RESULT:false/)

  count = run('input')
  native()
  browser('fill', 'textarea[placeholder="Type your answer"]', 'Native free text')
  submit()
  assert.match(submitted(count), /QUESTION_RESULT:"Native free text"/)

  count = run('multi')
  native()
  assert.equal(browser('eval', `document.querySelectorAll('[role=checkbox]').length >= 3`), true, 'multi-select renders native checkbox rows')
  browser('find', 'role', 'checkbox', 'click', '--name', 'Apple — fruit', '--exact')
  browser('find', 'role', 'checkbox', 'click', '--name', 'Cod — fish', '--exact')
  submit()
  assert.match(submitted(count), /"kind":"multi".*"Apple".*"Cod"/)

  count = run('preview')
  native()
  const previewCard = browser('eval', `(() => {
    const card = document.querySelector('[role=radiogroup],[role=group]').closest('section');
    return { title: card.querySelector('h2').textContent, text: card.innerText };
  })()`)
  assert.equal(previewCard.title, 'Pick a preview', 'previews stay out of the question text')
  assert.doesNotMatch(previewCard.text, /--- \d+\. .* preview ---/)
  assert.match(previewCard.text, /\+---+[\s\S]*\| A \|/)
  browser('find', 'role', 'radio', 'click', '--name', 'Split — two', '--exact')
  submit()
  assert.match(submitted(count), /"answer":"Split"/)
  assert.match(submitted(count), /selected preview: \+--\+--\+/)

  count = run('timeout')
  native()
  assert.match(submitted(count), /QUESTION_RESULT:null/)
  assert.equal(browser('eval', '!!document.querySelector("[role=radiogroup]")'), false)
})
