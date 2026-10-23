import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION

function browser(...args) {
  const result = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], { encoding: 'utf8', timeout: 30_000 }))
  assert.equal(result.success, true, result.error)
  return result.data?.result
}

// Opt-in: uses an already-authenticated verification tab, without sending prompts.
test('the harness menu is visible and hit-testable outside the sidebar in both layouts', {
  skip: !entry || !session,
}, () => {
  assert.equal(browser('eval', '!!window.__ModuleLoader__'), true, 'open an authenticated dsh verification tab first')
  const trigger = 'button[aria-label^="現在のハーネス:"]'
  const visibleItems = `(() => {
    const menu = document.querySelector('[role="menu"]');
    return !!menu && [...menu.querySelectorAll('[role="menuitem"]')].length === 2 &&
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

test('Hermes shows read-only native settings and a friendly owner label while dsh keeps its selectors', {
  skip: !entry || !session,
}, () => {
  const rows = browser('eval', `(() => {
    const keys = [...document.querySelectorAll('[data-row-key]')].map(n => n.dataset.rowKey);
    return { hermes: keys.find(k => k.startsWith('session:session-pshermes-hermes-')),
      dsh: keys.findLast(k => k.startsWith('session:session-') && !k.startsWith('session:session-pshermes-')) };
  })()`)
  assert.ok(rows.hermes && rows.dsh, 'expand a verification workspace containing both runtimes')
  const original = browser('eval', 'document.querySelector("[data-row-key][aria-selected=true]")?.dataset.rowKey')
  const select = key => browser('click', `[data-row-key=${JSON.stringify(key)}]`)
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
