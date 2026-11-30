# pshermes モデル自動検出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Models タブの「候補を取得して全登録」で、API キープロバイダは `GET {baseUrl}/models`、ChatGPT は SIWC トークンで `GET https://api.openai.com/v1/models`（`visibility=="list"`）から候補を取得し、全候補を既存 `addModel` 経路で登録する。

**Architecture:** 取得は `model-discovery.js` の純関数（fetch を注入可能）に置き、dashboardルート `models/discover` が候補を得て in-process で `addModel` を全候補に適用する。UI は Models タブにプロバイダ単位のボタン1つと結果文言のみ。models.yml の権威と holds/Apply 規律は一切変更しない。

**Tech Stack:** Node.js ESM（node:test + node:assert/strict）、グローバル `fetch`（既存 dsh-auth と同じ注入スタイル）。

**Spec:** `docs/superpowers/specs/2026-11-19-model-discovery-design.md`（§アプローチ①、§実装詳細 1-6）。

## Global Constraints

- 中央レジストリ `models.yml` が単一権威（ADR-0137）。
- シークレット（`.env` 値・アクセストークン）は一切の応答に含めない。ネットワーク/パース失敗は全て固定文言（spec §実装詳細5）。
- 未サインインの ChatGPT は 400 固定文言で拒否（既存サインイン文言に合わせる）。
- dsh Fetch シームは正確パス・POST のみ。ルートは `routes` 配列への追加で、`/api/pshermes/dashboard/models/discover`。辞書形状は `routeMethods` 検証があるため `test/dashboard-service.test.js` の `routeMethods` に `'models/discover': 'POST'` を追加。
- 登録は既存 `addModel` と同一 semantics（重複は skipped、失敗で止まらない）。
- テスト一括: `cd packages/pshermes-hermes-adapter && node --test`（bare 実行。`node --test test/` はこの環境では失敗する）。full-suite baseline: 1217 tests / 1058 pass / 0 fail / 159 skipped。
- 日本語 UI 文言は実装レビューで確定。コード内文言は client.js の既存スタイルに倣う。
- コミットは feat: / test: / fix: プレフィックス、1 タスク 1 コミット。

## Review Focus

実装テストが拾わないが実利用で噛みやすい入力・故障。それぞれ所有タスクにピン留めテストを追加済み:

1. **`/models` が OpenAI 形でない応答**（HTML エラーページ、`{data:[{id:"…"}]}` 以外）: 固定文言で失敗し、生の応答本文を返さない — Task 1 Step 1 test 'discovery refuses non-OpenAI-shaped catalog responses without echoing them'。
2. **トークン/キーが無効**（401/403）: 「候補の取得に失敗しました」固定文言で 400、シークレットも本文も露出しない — Task 1 Step 1 test 'discovery maps upstream auth failures to a fixed refusal copy'。
3. **ChatGPT 未サインイン**: 「ログインしてください」文言（既存サインイン誘導と同じ語彙）、レジストリは一切変わらない — Task 2 Step 1 test 'discover refuses a chatgpt provider while signed out'。
4. **候補の一部が validate で弾かれる**（既存重複・空slug）: 追加されたものと skipped が正しく報告され、1件の失敗で全体が止まらない — Task 2 Step 1 test 'discover registers all valid candidates and reports duplicates as skipped'。
5. **baseUrl が `/v1` 以外のスラッシュ終端**（`https://x/v1/` / `https://x/v1`）: どちらも `https://x/v1/models` に結合される — Task 1 Step 1 test 'discovery composes the catalog URL for trailing-slash variants'。

---

### Task 1: 候補取得の純関数（model-discovery.js）

**Files:**
- Create: `packages/pshermes-hermes-adapter/src/model-discovery.js`
- Test: `packages/pshermes-hermes-adapter/test/model-discovery.test.js`

**Interfaces:**
- Produces: `export async function discoverProviderModels({ provider, apiKey, accessToken, fetch })` → `{ ok: true, candidates: [{ model, name }] }` または固定文言 `{ ok: false, reason }`（reason は列挙 `'unreachable' | 'unauthorized' | 'invalid-catalog'`）。
  - `provider` は registry の provider 行全体（`baseUrl`, `api`, `auth` を読む）。
  - `provider.auth === 'chatgpt'` のとき `accessToken` を使い `https://api.openai.com/v1/models`、応答 `models[]` から `visibility === 'list'` をフィルタし `{ model: slug, name: display_name }`。
  - それ以外は `apiKey` で `new URL('models', provider.baseUrl)`（末尾スラッシュ両対応）に GET。応答 `data[]` の `{ id }` を `{ model: id, name: id }`。
  - どちらの応答も `response.ok` でなければ 401/403 → `'unauthorized'`、それ以外 → `'unreachable'`。JSON パース失敗・形状不一致 → `'invalid-catalog'`。fetchAll 例外 → `'unreachable'`。本文は決して返さない。
- Produces: `export const discoveryCopies = { unreachable: '候補の取得に失敗しました。エンドポイントと資格を確認してください', unauthorized: '候補の取得に失敗しました。資格が拒否されました', invalidCatalog: '候補の取得に失敗しました。応答形式を確認してください' }`（固定文言、Task 3 が UI でも参照）。

- [ ] **Step 1: Write the failing tests**（fetch は全て注入スタブ、実ネットワーク禁止）

```text
test('discovery composes the catalog URL for trailing-slash variants')
  — baseUrl 'https://x/v1' と 'https://x/v1/' の両方で注入 fetch が受け取る URL が 'https://x/v1/models'。

test('discovery lists api-key provider models from an OpenAI-shaped catalog')
  — { data: [{ id: 'm1' }, { id: 'm2' }] } → candidates [{model:'m1',name:'m1'},{model:'m2',name:'m2'}]。
    Authorization ヘッダーが 'Bearer <apiKey>' であること。

test('discovery lists chatgpt models filtered by visibility')
  — auth:'chatgpt' のとき URL が https://api.openai.com/v1/models、
    { models: [{slug:'sol',display_name:'Sol',visibility:'list'},{slug:'x',visibility:'hidden'}] }
    → [{model:'sol',name:'Sol'}] のみ。accessToken が Bearer。

test('discovery maps upstream auth failures to a fixed refusal copy')
  — 401 と 403 → { ok:false, reason:'unauthorized' }。本文・URL を含まない。

test('discovery refuses non-OpenAI-shaped catalog responses without echoing them')
  — status 200 で HTML 本文 → 'invalid-catalog'。本文が結果に現れないこと。

test('discovery maps network failures to unreachable')
  — fetch が reject → { ok:false, reason:'unreachable' }。
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/model-discovery.test.js`
Expected: FAIL（module not found）

- [ ] **Step 3: Implement `discoverProviderModels` in `src/model-discovery.js`**

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/model-discovery.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/model-discovery.js packages/pshermes-hermes-adapter/test/model-discovery.test.js
git commit -m "feat: discover provider model candidates from the provider catalog endpoint"
```

### Task 2: dashboard ルート models/discover（dashboard-service.js + dashboard-registry.js）

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/dashboard-service.js`（`routes` 配列 + auth 面の注入）
- Modify: `packages/pshermes-hermes-adapter/src/dashboard-registry.js`（必要时は `addModel` 再利用のみ、直接は触らない予定）
- Test: `packages/pshermes-hermes-adapter/test/dashboard-service.test.js`（`routeMethods` に `'models/discover': 'POST'` を追加 + 新規テスト）

**Interfaces:**
- Consumes: Task 1 の `discoverProviderModels({ provider, apiKey, accessToken, fetch })` と `discoveryCopies`。
- Consumes: 既存 `readDashboardState(directory)`（`.env` の secrets を読む）、既存 `addModel(directory, model)`。
- Produces: `POST /api/pshermes/dashboard/models/discover`、body `{providerId}`。応答: 成功 `{ ok: true, added: [<id>…], skipped: [<id>…] }`。失敗: `{ error: <固定文言> }` と 400/404（未知 providerId は 404 'Unknown provider ID' 既存文言）。
  - chatgpt provider のアクセストークンはルートハンドラ内で `createAuth` → `auth.admit`（既存の SIWC token 面の用法に合わせる。dsh-auth の `authority.admit()` が返す `{accessToken}`）。未サインイン（authority が無い/`isConfigured` false）は 400 固定文言『ChatGPT にログインしてください』（既存サインイン文言の語彙に合わせる）。
  - API キー provider の key は `readDashboardState` の secrets から `provider.apiKeyEnv`。欠けていれば 400 固定文言（incomplete 既存文言 'Provider API key is missing' に合わせる）。
  - 各候補は `addModel(directory, { id: `${providerId}/${candidate.model}`, provider: providerId, model: candidate.model, name: candidate.name, capabilities: { input: ['text'], contextWindow: 128000, maxTokens: 16384, reasoning: [] } })` を呼ぶ。`duplicate model ID` を含む失敗は skipped に加算し続行。その他の失敗は続行し `failed` 配列には入れない（文言に skip 数のみ）。
  - ルートハンドラは `routes` 配列の heaviest 既存スタイル（入力 shape 検証 → handle → respond）に従う。

- [ ] **Step 1: Write the failing tests**（dashboard-service の既存 `routes()` fixture スタイル。network fetch と auth は注入スタブ）

```text
test('discover registers all valid candidates and reports duplicates as skipped')
  — 2候補の provider で 1件が既存 models.yml に重複 → added 1 / skipped 1、models.yml に
    新規模型が追加され pending hold が立つ（addModel の既存 semantics）。

test('discover refuses a chatgpt provider while signed out')
  — auth:'chatgpt' provider、auth status signed-out → 400、error がサインイン誘導文言、
    models.yml は不変。

test('discover lists chatgpt candidates with the central access token')
  — authority.admit が accessToken を返すスタブで /v1/models を叩く注入 fetch →
    added に slug 由来の id、応答に token が現れない。

test('discover maps a missing api key to a fixed refusal')
  — apiKeyEnv の値が .env に無い → 400 固定文言。

test('discover answers an unknown provider with 404')
  — 既存 'Unknown provider ID' 文言。
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/dashboard-service.test.js`
Expected: FAIL（routeMethods 検証が `'models/discover'` を拒否）

- [ ] **Step 3: Implement the route**

`routes` 配列へ `['models/discover', 'POST', input => shape(input, ['providerId']) && text(input.providerId), handle]` を追加。`test/dashboard-service.test.js` の `routeMethods` に `'models/discover': 'POST'`。

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd packages/pshermes-hermes-adapter && node --test test/dashboard-service.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/dashboard-service.js packages/pshermes-hermes-adapter/test/dashboard-service.test.js
git commit -m "feat: register discovered provider models through the dashboard discover route"
```

### Task 3: Models タブ UI（client.js）

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/client.js`（Models タブの provider 行）
- Test: `packages/pshermes-hermes-adapter/test/client.test.js`

**Interfaces:**
- Consumes: Task 2 の `POST /api/pshermes/dashboard/models/discover` `{providerId}` と応答 `{ok, added, skipped}` / `{error}`。Task 1 の `discoveryCopies` 由来の文言。
- Produces: Models タブの各 provider 行に `候補を取得して全登録` ボタン。成功 → `${added.length} 件を登録しました（スキップ ${skipped.length} 件）`。失敗 → alert 既存スタイルで固定文言。

- [ ] **Step 1: Write the failing test**（client.test.js の既存 dashboardHarness スタイル）

```text
test('the models tab registers discovered candidates and reports the outcome')
  —Models タブを開き river provider 行の「候補を取得して全登録」をクリック →
    '/models/discover' へ {providerId:'river'} が送られ、
    { ok:true, added:['river/m1','river/m2'], skipped:[] } に対して文言
    '2 件を登録しました（スキップ 0 件）' が表示される。

test('the models tab shows a fixed refusal copy when discovery fails')
  — { ok:false } 相当の 400 { error: '候補の取得に失敗しました…' } → 同文言が alert に表示、
    再取得ボタンはenabledのまま。

test('the discover button is disabled while a discovery is in flight')
  — 連打で重複 POST しない（既存ボタン busy パターン踏襲）。
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/client.test.js`
Expected: FAIL

- [ ] **Step 3: Implement the button and copy in the Models tab**

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd packages/pshermes-hermes-adapter && node --test test/client.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/pshermes-hermes-adapter/src/client.js packages/pshermes-hermes-adapter/test/client.test.js
git commit -m "feat: register discovered provider models from the models tab"
```

### Task 4: full suite + docs

**Files:**
- Modify: `docs/STATUS.md`（スライス欄に1行追加）
- Test: なし（実行のみ）

**Interfaces:**
- Consumes: Task 1–3 の完了。

- [ ] **Step 1: Run the full suite**

Run: `cd packages/pshermes-hermes-adapter && node --test`
Expected: 1219+ tests / 0 fail（baseline 1217/1058/0/159 からの増分は Task 1–3 の新規テスト）

- [ ] **Step 2: Add the STATUS.md slice line and commit docs**

```bash
git add docs/STATUS.md
git commit -m "docs: record the model discovery slice"
```

- [ ] **Step 3: Commit the spec and plan docs**（ADR 参照解消の前例 29c6a64 に従い、.superpowers/sdd は除く）

```bash
git add docs/superpowers/specs/2026-11-19-model-discovery-design.md docs/superpowers/plans/2026-11-19-model-discovery.md
git commit -m "docs: record the model discovery spec and plan"
```
