import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const entry = process.env.PSHERMES_AGENT_BROWSER_ENTRY
const session = process.env.PSHERMES_BROWSER_SESSION

// Opt-in: uses an already-authenticated verification tab, without sending prompts.
test('the harness menu is visible and hit-testable outside the sidebar in both layouts', {
  skip: !entry || !session,
}, () => {
  const browser = (...args) => {
    const result = JSON.parse(execFileSync(process.execPath, [entry, '--session', session, ...args, '--json'], { encoding: 'utf8' }))
    assert.equal(result.success, true, result.error)
    return result.data?.result
  }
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
