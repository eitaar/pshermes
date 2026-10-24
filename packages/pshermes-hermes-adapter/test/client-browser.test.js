import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION

function browser(...args) {
  const result = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], { encoding: 'utf8', timeout: 120_000 }))
  assert.equal(result.success, true, result.error)
  return result.data?.result
}

// Opt-in: uses an already-authenticated verification tab, without sending prompts.
test('the harness menu is visible and hit-testable outside the sidebar in both layouts', {
  skip: !entry || !session,
}, () => {
  assert.equal(browser('eval', '!!window.__ModuleLoader__'), true, 'open an authenticated dsh verification tab first')
  const trigger = 'button[aria-label^="現在のモード:"]'
  const visibleItems = `(() => {
    const menu = document.querySelector('[role="menu"]');
    return !!menu && [...menu.querySelectorAll('[role="menuitem"]')].length === 4 &&
      [...menu.querySelectorAll('[role="menuitem"]')].every(item => {
        const r = item.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
  })()`
  browser('press', 'Escape')
  if (browser('eval', '!!document.querySelector(\'button[aria-label="Open sidebar"]\')')) {
    browser('click', 'button[aria-label="Open sidebar"]')
  }
  try {
    for (const layout of ['expanded', 'collapsed']) {
      browser('wait', '--fn', `(() => {
        const b = document.querySelector('${trigger}');
        if (!b) return false;
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })()`)
      browser('click', trigger)
      assert.equal(browser('eval', visibleItems), true, `${layout}: DOM presence alone is not visibility`)
      const first = browser('eval', `(() => { const n=document.querySelector('[role="menuitem"]'); return { text:n.textContent, images:n.querySelectorAll('img').length }; })()`)
      assert.deepEqual(first, { text: 'pshermes', images: 0 })
      browser('press', 'Escape')
      assert.equal(browser('eval', '!!document.querySelector(\'[role="menu"]\')'), false)
      browser('click', trigger)
      browser('eval', 'document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))')
      assert.equal(browser('eval', '!!document.querySelector(\'[role="menu"]\')'), false, 'outside click closes the menu')
      if (layout === 'expanded') browser('click', 'button[aria-label="Collapse sidebar"]')
    }
  } finally {
    browser('press', 'Escape')
    if (browser('eval', '!!document.querySelector(\'button[aria-label="Open sidebar"]\')')) {
      browser('click', 'button[aria-label="Open sidebar"]')
    }
  }
})

test('pshermes uses the real dsh model selector for both runtimes, with native search and keyboard dismissal', {
  skip: !entry || !session,
}, () => {
  const original = browser('eval', 'document.querySelector("[data-row-key][aria-selected=true]")?.dataset.rowKey')
  const views = browser('eval', `(async () => {
    const views = [];
    const seen = new Set();
    for (let page = 0; page < 10; page++) {
      const keys = [...document.querySelectorAll('[data-row-key^="session:session-pshermes-model-"]')].map(n => n.dataset.rowKey);
      for (const key of keys) {
        if (seen.has(key) || key.startsWith('session:session-pshermes-model-pi-')) continue;
        seen.add(key);
        const response = await fetch('/api/pshermes/hermes/settings?sessionId=' + encodeURIComponent(key.slice(8)));
        if (response.ok) {
          const settings = await response.json();
          if (!settings.recoveryRequired && (settings.model || settings.selectedModel)) views.push({key, hermes: true, model: settings.model || settings.selectedModel});
        } else if (response.status === 404) views.push({key, hermes: false});
      }
      if (views.some(v => v.hermes) && views.some(v => !v.hermes)) break;
      const more = [...document.querySelectorAll('button')].filter(n => n.textContent.trim().startsWith('Show ') && n.textContent.includes('more sessions'));
      if (!more.length) break;
      more.forEach(button => button.click());
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    return views;
  })()`)
  assert.ok(views.some(v => v.hermes) && views.some(v => !v.hermes), 'expand the workspace with verified model-routed Hermes and dsh conversations')
  try {
    for (const hermes of [true, false]) {
      const view = views.findLast(v => v.hermes === hermes)
      const key = view.key
      browser('eval', `document.querySelector('[data-row-key=${JSON.stringify(key)}]').scrollIntoView({ block: 'center', behavior: 'instant' })`)
      browser('click', `[data-row-key=${JSON.stringify(key)}]`)
      browser('wait', `[data-conversation-session=${JSON.stringify(key.slice(8))}]`)
      browser('wait', 'button[aria-label^="現在のモード: pshermes"]')
      browser('wait', '--fn', `document.querySelector('button img[src="/api/pshermes/wordmark.svg"]')?.naturalWidth > 0`)
      const state = browser('eval', `({
        modelVisible: !!document.querySelector('[data-slot="conversation.input.model"] button')?.checkVisibility(),
        permissionVisible: [...document.querySelectorAll('[data-slot="conversation.input.permission"]')].some(n => getComputedStyle(n).display !== 'none')
      })`)
      assert.equal(state.modelVisible, true)
      assert.equal(state.permissionVisible, !hermes)
      browser('wait', '--fn', `(() => {
        const label = document.querySelector('[data-slot="conversation.input.model"] button')?.getAttribute('aria-label');
        return !!label && label.startsWith('Select model, current ') && ${hermes ? `label.includes(${JSON.stringify(view.model)})` : 'true'};
      })()`)
      browser('click', '[data-slot="conversation.input.model"] button')
      browser('wait', '[role="menuitem"]')
      assert.ok(browser('eval', `Array.from(document.querySelectorAll('[role="menuitem"]'), n => n.textContent).some(text => text.startsWith('Effort'))`), `${hermes ? 'Hermes' : 'dsh'} must retain the stock Effort row`)
      browser('click', '[role="menuitem"]:nth-of-type(2)')
      browser('wait', '[role="menuitemradio"]')
      const efforts = browser('eval', `Array.from(document.querySelectorAll('[role="menuitemradio"]'), n => ({ text: n.textContent, visible: n.checkVisibility() }))`)
      assert.ok(efforts.some(level => level.text === 'High' && level.visible))
      assert.ok(efforts.some(level => level.text === 'Max' && level.visible))
      browser('press', 'Escape')
      browser('click', '[role="menuitem"]:first-of-type')
      browser('wait', '[role="menuitemradio"]')
      const choices = browser('eval', `Array.from(document.querySelectorAll('[role="menuitemradio"]'), n => n.textContent)`)
      assert.ok(choices.some(label => label.includes('upstage/solar-mini4:free')))
      assert.ok(choices.some(label => label.includes('deepseek-ai/DeepSeek-V4.1-Flash-1017')))
      assert.equal(browser('eval', `!!document.querySelector('style[data-plugin-css="@deepseek-ai/dsh-client-ui-model-selection/ModelSelect.module.css"]')`), true)
      browser('fill', '[role="searchbox"][placeholder="Search models…"]', 'solar')
      browser('wait', '--fn', `document.querySelectorAll('[role="menuitemradio"]').length === 1`)
      assert.match(browser('eval', `document.querySelector('[role="menuitemradio"]').textContent`), /solar/)
      browser('press', 'Escape')
      browser('press', 'Escape')
      assert.equal(browser('eval', `document.querySelector('[data-slot="conversation.input.model"] button').getAttribute('aria-expanded')`), 'false')
    }
  } finally {
    browser('press', 'Escape')
    if (browser('eval', '!!document.querySelector(\'button[aria-label="Open sidebar"]\')')) browser('click', 'button[aria-label="Open sidebar"]')
    if (original && browser('eval', `!!document.querySelector('[data-row-key=${JSON.stringify(original)}]')`)) {
      browser('eval', `document.querySelector('[data-row-key=${JSON.stringify(original)}]').scrollIntoView({ block: 'center', behavior: 'instant' })`)
      browser('click', `[data-row-key=${JSON.stringify(original)}]`)
    }
  }
})

test('Hermes shows read-only native settings and a friendly owner label while dsh keeps its selectors', {
  skip: !entry || !session,
}, () => {
  // Each click reveals one page, not every older verification session.
  browser('press', 'Escape')
  browser('wait', '--fn', `(() => {
    if (document.querySelector('[data-row-key^="session:session-pshermes-hermes-"]') &&
      [...document.querySelectorAll('[data-row-key^="session:session-"]')].some(n => !n.dataset.rowKey.startsWith('session:session-pshermes-'))) return true;
    [...document.querySelectorAll('button')].filter(n => /^Show \\d+ more sessions$/.test(n.textContent.trim())).forEach(n => n.click());
    return false;
  })()`)
  const rows = browser('eval', `(() => {
    const keys = [...document.querySelectorAll('[data-row-key]')].map(n => n.dataset.rowKey);
    return { hermes: keys.find(k => k.startsWith('session:session-pshermes-hermes-')),
      dsh: keys.findLast(k => k.startsWith('session:session-') && !k.startsWith('session:session-pshermes-')) };
  })()`)
  assert.ok(rows.hermes && rows.dsh, 'expand a verification workspace containing both runtimes')
  const original = browser('eval', 'document.querySelector("[data-row-key][aria-selected=true]")?.dataset.rowKey')
  const select = key => {
    browser('eval', `document.querySelector('[data-row-key=${JSON.stringify(key)}]').scrollIntoView({ block: 'center', behavior: 'instant' })`)
    browser('click', `[data-row-key=${JSON.stringify(key)}]`)
  }
  try {
    select(rows.hermes)
    browser('wait', '[data-pshermes-settings]')
    assert.equal(browser('eval', '!!document.querySelector("[data-pshermes-settings]")'), true)
    browser('wait', '--fn', `document.querySelector('[data-pshermes-settings]')?.textContent.includes('確認中') === false`)
    const result = browser('eval', `(() => {
      const pane = document.querySelector('[data-conversation-session]');
      const header = document.querySelector('[data-slot="conversation.session.header.actions"]');
      return { text: document.querySelector('[data-pshermes-settings]')?.innerText,
        header: header?.innerText,
        hidden: ['conversation.input.model', 'conversation.input.permission'].every(slot =>
          [...pane.querySelectorAll('[data-slot="' + slot + '"]')].every(n => getComputedStyle(n).display === 'none')) };
    })()`)
    assert.equal(result.hidden, true)
    assert.match(result.text, /読み取り専用/)
    assert.doesNotMatch(result.header, /pshermes-hermes-owned/)
    assert.match(result.header, /Hermes/)
    select(rows.dsh)
    const native = browser('eval', `({settings: !!document.querySelector('[data-pshermes-settings]'),
      modelVisible: [...document.querySelectorAll('[data-slot="conversation.input.model"]')].some(n => getComputedStyle(n).display !== 'none'),
      permissionVisible: [...document.querySelectorAll('[data-slot="conversation.input.permission"]')].some(n => getComputedStyle(n).display !== 'none')})`)
    assert.equal(native.settings, false)
    assert.equal(native.modelVisible, true)
    assert.equal(native.permissionVisible, true)
  } finally {
    if (original && browser('eval', `!!document.querySelector('[data-row-key=${JSON.stringify(original)}]')`)) select(original)
  }
})
// Opt-in like the tests above: native read-only commands only, no model prompt or delegation.
test('owned command menus execute Hermes status and retain Pi native output and errors', {
  skip: !entry || !session,
}, () => {
  const original = browser('eval', 'document.querySelector("[data-row-key][aria-selected=true]")?.dataset.rowKey')
  const open = label => {
    browser('press', 'Escape')
    if (browser('eval', '!!document.querySelector(\'button[aria-label="Open sidebar"]\')')) browser('click', 'button[aria-label="Open sidebar"]')
    browser('click', 'button[aria-label^="現在のモード:"]')
    browser('find', 'role', 'menuitem', 'click', '--name', label, '--exact')
    const harness = label.toLowerCase()
    browser('wait', `[data-conversation-session^="session-pshermes-${harness}-"]`)
    const id = browser('eval', 'document.querySelector("[data-conversation-session]").getAttribute("data-conversation-session")')
    const ready = browser('eval', `(async () => {
      // Cold Pi loads installed extensions; allow its existing 90s RPC startup budget.
      for (let i = 0; i < 225; i++) {
        const response = await fetch('/api/pshermes/${harness}/settings?sessionId=' + ${JSON.stringify(id)});
        const settings = await response.json();
        if (settings.status === 'ready') return true;
        if (settings.status === 'unavailable') return false;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      return false;
    })()`)
    assert.equal(ready, true, `${label} must be ready before commands (no first model turn required)`)
    return id
  }
  const run = (name, args = '') => {
    browser('focus', '[role=textbox]')
    browser('press', 'Control+a')
    browser('press', 'Backspace')
    browser('type', '[role=textbox]', '/' + name)
    browser('wait', '[role=option]')
    assert.equal(browser('eval', `Array.from(document.querySelectorAll('[role=option]')).some(e => e.textContent.startsWith(${JSON.stringify(name)}))`), true)
    browser('press', 'Enter') // Select the native leading-input claim.
    if (args) browser('type', '[role=textbox]', args)
    browser('press', 'Enter')
  }
  try {
    const hermes = open('Hermes')
    run('status')
    browser('wait', '--text', 'Hermes TUI Status')
    assert.equal(browser('eval', 'document.querySelector("[data-conversation-session]").getAttribute("data-conversation-session")'), hermes)
    const pi = open('Pi')
    run('ponytail', 'status')
    browser('wait', '--text', 'Ponytail: current')
    assert.equal(browser('eval', 'document.querySelector("[data-conversation-session]").getAttribute("data-conversation-session")'), pi)
    run('subagents-guide', 'too many') // Invalid arguments are rejected before any subagent work.
    browser('wait', '--fn', `Array.from(document.querySelectorAll('[data-state="error"]')).some(e => e.textContent.includes('Usage: /subagents-guide'))`)
    run('ponytail', 'status')
    browser('wait', '--fn', `Array.from(document.querySelectorAll('[data-state="ok"]')).filter(e => e.textContent.includes('Ponytail: current')).length === 2`)
  } finally {
    browser('press', 'Escape')
    if (original && browser('eval', `!!document.querySelector('[data-row-key=${JSON.stringify(original)}]')`)) {
      browser('eval', `document.querySelector('[data-row-key=${JSON.stringify(original)}]').scrollIntoView({ block: 'center' })`)
      browser('click', `[data-row-key=${JSON.stringify(original)}]`)
    }
  }
})
