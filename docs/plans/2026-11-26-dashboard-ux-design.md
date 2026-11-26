# pshermes dashboard UX — 3-layer operate screen

Status: approved design, implementation pending
Scope: `packages/pshermes-hermes-adapter/src/client.js` only. No new dependency, no
build step, no new server route, no modal library.

## Why

The dashboard is one panel with a flat `dl`, `ul`s and a `details` form. Two
complaints were confirmed by reading the code:

1. Overview is crammed: registry state, missing keys, authentication, account
   rows, runtimes and Apply all sit in one column, so nothing says what matters
   now or what to do next.
2. The add-provider form is a `details` with raw inputs: no per-field help, no
   error placement, no progress state, and an optional reasoning level entered
   as free-form comma text.

The Setup tab repeats the Overview content, which makes "where do I look?"
ambiguous.

## Decisions

- Owner-facing surface is Japanese only; harness tokens stay as-is.
- dsh native look: existing `--dsw-*` custom properties only. No new tokens, no
  new palette, no framework.
- State is always a word plus a colour, never colour alone.
- The panel keeps one tab (`Overview`); the former Setup content becomes the
  "やること" section, which shows only actions that are currently required.
- Polling stays at 5 s; the footer becomes a relative "最終更新: N秒前" and a
  small "更新中" marker instead of an ISO timestamp.

## Layout

```
pshermes                                        [状態バッジ]
最終更新: 3秒前

やること
  (cards for actions that are required right now; nothing required -> one line)
    設定を生成して適用 / 適用 / ChatGPT にログイン

ランタイム
  Hermes   [状態]  保留: なし / モデル構成の適用待ち …
  Pi       [状態]  …
  dsh      [状態]  …

プロバイダ
  [プロバイダを追加]  (opens the form card)
  form: 接続名 / Base URL / API キー / 推論レベル(checkbox ×6)

詳細  ▸ 折りたたみ
  レジストリ / 未登録のキー / 認証アカウント一覧 + ログイン・ログアウト
```

Readiness banner (`role="alert"`) stays above everything when the Host cannot
serve yet, because the panel needs a registry before any of this is true.

## State vocabulary

| Today | New |
| --- | --- |
| `Runtimes` | `ランタイム` |
| `Registry` / `Valid` / `Invalid` | `レジストリ` / `有効` / `要修正` |
| `Connected` / `Disconnected` | `接続済み` / `未接続` |
| `Applied — Hold remains` | `適用済み（保留が残っています）` |
| `Pending` | `適用待ち` |
| `Failed` | `失敗` |
| `hold` | `保留` |
| `hold: none` | `保留なし` |

Badge states: `稼働中` (ready active, every hold none), `要適用` (stale or any
hold), `未初期化` (uninitialized), `設定エラー` (validation defect).

## Add-provider form

- Rendered, but collapsed until the owner presses "プロバイダを追加".
- `label for` + `id` binding for every input; help text is a `small`; the field
  error is inserted directly under its input and linked with
  `aria-describedby`.
- Reasoning levels: six checkboxes (`minimal, low, medium, high, xhigh, max`)
  instead of comma text. The request body still carries `reasoningLevels` as an
  array; an empty selection omits the field.
- Submitting disables every field and the button reads `登録中…`.
- Success shows the candidate count and the next step; the form stays open so the
  message and the remaining values are visible, and failure keeps every value so the
  owner can correct them.

## Visual rules

- Section gap 24 px, card padding 16 px, row gap 8 px, control height 32 px.
- One `h1` (1.25 rem). Section titles are `h2` at 0.9 rem in
  `--dsw-alias-label-secondary`, so the content leads.
- Two button kinds only: primary (filled) for the single recommended action of a
  card, secondary (outlined) everywhere else.
- `:focus-visible` gets a 2 px `currentColor` outline; contrast comes from the
  dsh tokens, never from a hand-picked colour.
- Everything stays under `[data-pshermes-dashboard]`.

## Verification

- `packages/pshermes-hermes-adapter/test/client.test.js`: existing contracts
  (`role=status`, `role=alert`, action labels, absence of a Runtimes tab) still
  hold; new assertions cover the badge text, the runtime rows and the form's
  field errors.
- `packages/pshermes-hermes-adapter/test/client-browser.test.js`: the browser
  lane still opens the dashboard, finds "プロバイダを追加" and renders the form.
- Isolated preview screenshot at desktop width before merge.

## Out of scope

Saved-connection listing (needs a new route), modals, extra tabs, dark-mode
overrides, motion beyond a colour/border transition.
