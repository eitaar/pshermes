# pshermes dsh ライブ適用 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** dashboard の Apply で dsh のモデル/プロバイダ変更を Host 再起動なしで反映する（dsh settings シーム経由のライブ適用）。

**Architecture:** plan の dsh 投影のうち volatile な ns（`llm-pi-ai` providers、`agent-default-model` default）を Host 内 `SettingsForms` 経由で書き、dsh 自身に volatile-update の発火とプロファイル `cordis.patch.yml` の直列化を任せる。non-volatile 差分がある場合は従来の raw 公開 + 次回再起動へフォールバック。admission gate（`chatgptModelsForDsh`）は active スライスを実ストリーム時に読むよう凍結を解除し、readiness は `targets.dsh` のバイト不一致時に YAML 意味比較へフォールバックする。

**Tech Stack:** Node.js ESM（node:test + node:assert/strict）、`yaml` パッケージ、既存 dsh 0.2.2-rc.3 の cordis サービス（`settings` / `configEditor`）。

**Spec:** `docs/superpowers/specs/2026-11-19-pshermes-dsh-live-apply.md`（§1 三分割、§2 gate ライブ化、§3 readiness 意味フォールバック、§4 フロー、§5 Setup 現行維持、§6 UI）。

## Global Constraints

- 中央レジストリ `models.yml` が単一権威（ADR-0137）。
- Failed Application Admission Hold: ライブ適用失敗は `dsh: 'failed'` 報告で hold を下げない（spec §4.6）。
- volatile ns 以外（アダプタ行、bridge、isolate、`generated/dsh.env`）への settings 経由の書き込みを試みない（spec §1）。`generated/dsh.env` は引き続き plan の raw write。
- Setup/publish 経路（`publishSequence` in dashboard-service.js、`stageDshActivation`）は一切変更しない（spec §5）。
- テスト一括: `cd packages/pshermes-hermes-adapter && node --test test/`（実行は各 Task の Step に従う）。full-suite baseline: 1172 tests / 1013 pass / 0 fail / 159 skipped。
- 日本語 UI 文言は実装レビューで確定させる（spec §6）。コード内文言は client.js の既存スタイル（`— ...` 接頭）に倣う。
- コミットは feat: / test: / fix: のプレフィックス、1 タスク 1 コミット。テストと実装を同コミットに含める。

## Review Focus

実装テストが拾わないが実利用で噛みやすい入力・故障。それぞれ所有タスクに ピン留め テストを追加済み:

1. **settings サービス不在の Host**（dsh-base なし/proファイル外起動）: `settings.replace` が不可能なとき Apply が 500 で沈黙せず、既存の「フォールバック → 次回再起動」を報告すること — Task 2 Step 1 test 'apply falls back to raw publication and next-restart reporting when the settings service is missing'。
2. **revision 競合**（オーナーが dsh 設定画面で同時編集）: SettingsConflictError は refused（400）として UI の既存 refused-banner に載ること — Task 2 Step 1 test 'apply surfaces a settings revision conflict as a refusal, not a crash'。
3. **意味的には等しいがバイトが違う dsh ファイル**（dsh 直列化の引用/コメント差）: boot が stale 偽陽性にならず active ままなこと — Task 3 Step 1 tests。
4. **意味的な差分が残る場合**（オーナーが手で providers を書き換えた後の起動）: フォールバック比較でも stale のままでドリフト検知が死なないこと — Task 3 Step 1 test。
5. **プロバイダ撤去**（適用で provider を 1 つ消す）: `settings.replace('llm-pi-ai', ...)` の ns 全置換が古い provider 行を残さないこと — Task 1 Step 1 test 'dshSettingsSections replaces the whole providers namespace'.

---

### Task 1: dsh ns 分割純関数（model-configuration.js）

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/model-configuration.js`（`runtimeTargets` 近く、export 追加）
- Test: `packages/pshermes-hermes-adapter/test/model-configuration.test.js`（既存ファイルに追記; ファイル名は `prepareModelConfiguration` の既存テスト群の場所）

**Interfaces:**
- Consumes: `prepareModelConfiguration` の返す plan（`registry`, `entries.dsh`, `writes`, `targets`）と、`dashboard-registry.js` は触らない。
- Produces: `export function dshSettingsSections(fresh) -> { providers: <object>, default: { provider, model } } | undefined`
  - `providers`: plan が今日 `llm-pi-ai` ns に書き込む `config.providers` 全体（`configOf(providerRow)` 相当の最終形）。キー順は plan の entries 順に従う。
  - `default`: `{ provider: <defaults.dsh.provider>, model: <defaults.dsh.model> }`（reasoningEffort は plan が書かないので含めない）。
  - volatile 到達可能性が保証できない構成（後述 `nonVolatileDshDrift` が真）で呼ばれた場合は `undefined` を返さない — 判定は Task 2 が `hasNonVolatileDshDrift(fresh)` で行い、本関数は常に sections を返す純関数。
- Produces: `export function hasNonVolatileDshDrift(fresh) -> boolean` — plan.writes のうち `targets.dsh` への write の `content !== before` で、かつその差が volatile ns（`llm-pi-ai.config.providers`、`agent-default-model.config`）の意味的差分に還元できないとき真。実装方針: `yaml` の `parseDocument` で before/after をパースし、`llm-pi-ai` 行と `agent-default-model` 行の `config` を除外した残りの行（`id`, `name`, `isolate`, `insert` 子、アダプタ行、bridge 行、`credentials` 行）が deep-equal でなければ真（`config.providers`/`config` の deep-equal 比較には `node:util` の `isDeepStrictEqual` を使う）。

- [ ] **Step 1: Write the failing tests**（model-configuration.test.js の既存 fixture スタイルで）

```
test('dshSettingsSections yields the volatile provider and default namespaces from the plan')
  — publish 済み central fixture（river + chatgpt 2 provider, dsh default openai/sol）で
    sections.providers のキーが [river, openai] で双方の models を含む。
    sections.default が { provider: 'openai', model: 'sol' }。

test('dshSettingsSections replaces the whole providers namespace')
  — fixture の dsh プロファイル行に `ghost` provider を手で残した状態（バイト上 raw prepare は失敗しない最小fixture:
    ghost を registry に含めず dsh.yml 側のみに書く）で sections.providers に ghost が含まれない。

test('hasNonVolatileDshDrift is false after a pure settings-seam write and true on row-level drift')
  — (a) before/after が providers/default の意味差のみ → false
  — (b) オーナーがアダプタ行の disabled を true に変えた after → true
  — (c) bridge 行（insert）が消えた after → true
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/model-configuration.test.js`
Expected: FAIL（`dshSettingsSections is not defined` / import error）

- [ ] **Step 3: Implement `dshSettingsSections` and `hasNonVolatileDshDrift`**

`model-configuration.js` の `runtimeTargets` export の直後あたりに純関数として追加。データ源は `fresh.writes` から `targets.dsh` への write を取り、その `content`（投影後バイト）を `parseDocument` して `llm-pi-ai` 行>`config`>`providers` と `agent-default-model` 行>`config` を JavaScript 値化（`.toJS({ maxAliasCount: 0 })`）。before の比較は同じく `parseDocument(before)` から同名の行を取り出す。行が見つからない場合は `defect('native.dsh', ...)` ではなくその ns を `undefined` として扱う（後続タスクが拒否するため; ここでは執拗に throw しない—that は Task 2 のフォールバックに任せる）。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/model-configuration.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/model-configuration.js packages/pshermes-hermes-adapter/test/model-configuration.test.js
git commit -m "feat: split the dsh plan into volatile settings namespaces"
```

---

### Task 2: apply-engine の dsh ライブ適用分岐

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/apply-engine.js`（`requestApply` の dsh 部分; 現行は `stageDshActivation` 呼び出しのみ）
- Modify: `packages/pshermes-hermes-adapter/src/pending-holds.js`（変更の見込み: なし。`stageDshActivation`/`clearPending` はそのまま利用 — ここには載せるだけ）
- Test: `packages/pshermes-hermes-adapter/test/apply-engine.test.js`（既存 fixture を拡張）

**Interfaces:**
- Consumes: `dshSettingsSections(fresh)`, `hasNonVolatileDshDrift(fresh)` (Task 1)、`readPending`/`clearPending`/`stageDshActivation`（既存）、`publishedConfigurationIdentity`（既存）。
- Produces: `createApplyEngine` の `deps` に新しいオプション依存を 2 つ:
  - `liveDshApply: async (sections) => 'applied' | 'fallback'`（index.js が SettingsForms 呼び出しを担う; engine は結果だけ受け取る）
  - 未提供（`undefined`）の場合、engine はフォールバック相当（dsh は今までどおり raw + pending-host-restart）。
- Produces perRuntime の dsh 値の拡張（response / client は Task 5）: `'applied'` | `'failed'` | `'pending-host-restart'`（fallback 時。従来値を再利用し、新 short-circuit string は増やさない）。

- [ ] **Step 1: Write the failing tests**（apply-engine.test.js の fixture を拡張）

```
test('apply engine live-applies dsh through the settings seam and clears its hold')
  — deps.liveDshApply = async sections => { assert sections; calls.push('live-dsh'); return 'applied' }
  — remove a dsh 'credential' hold fixture → expects perRuntime dsh: 'applied',
    publish は呼ばれないこと（assert calls に 'publish' なし）← 説明: dsh の生バイト write は不要になったが
    pi/hermes の write は raw publish のままである笔记: 本テストでは deps.publish を使わない構成のため、
    engine は「live 適用可能」な場合 plan 公開から dsh write を 除いた targets に分割しない設計は複雑化するので、
    生の publishBook は dsh write を含んでいてもよい — 後述 Step 3 の実装方針(2) を参照。
  — timeout holds.dsh cleared in pending file

test('apply engine falls back to raw publication when the settings service is missing')
  — liveDshApply = async () => 'fallback': engine は stageDshActivation + raw publish（既存経路）を実行、
    perRuntime dsh: 'pending-host-restart'

test('apply engine surfaces a settings revision conflict as a refusal, not a crash')
  — liveDshApply = async () => { throw Object.assign(new Error('settings/conflict'), { code: 'settings/conflict' }) }
  — result { ok: false, error: <message> }; holds untouched; committed: false（publish 未了）

test('apply engine does not attempt a live apply when non-volatile dsh rows drifted')
  — hasNonVolatileDshDrift を mock して true → liveDshApply 呼ばれない、fallback 経路。
```

設計メモ（engine 内の構造 — テストが示す以上の詳細はここに置く）:
1. `requestApply` の現行 `await publish(fresh)` → `stageDshActivation(...)` の間に、dsh の分岐を挿入する。順序:
   - `hasNonVolatileDshDrift(fresh)` が true → 従来どおり（raw publish 全体 + stageDshActivation、dsh: 'pending-host-restart'）。
   - false で `deps.liveDshApply?.(dshSettingsSections(fresh))` が `'applied'` を返した場合: **raw publish から dsh write を除いた plan**（`{ ...fresh, writes: fresh.writes.filter(w => w.file !== fresh.targets.dsh) }`）を publish し（pi/hermes の write と ownership manifest は raw 出版が維持する）、`clearPending(directory, 'dsh', captured.generations.dsh)` し、dsh hold がなければ `snapshot.activate('dsh', fresh)`、perRuntime dsh: `'applied'`。stageDshActivation は呼ばない（dsh は再起動不要になったため）。
   - `'fallback'` or throw: 従来経路に（live の部分結果は原則 dsh 側が直列化済みで巻き戻し不能のため、throw 時は dsh: 'failed' を報告し hold を下げない。ただし設定 conflict（`settings/conflict` code）は `ok:false` の refused パスへ)。
2. `committed` フラグの意味は不変: dsh を除いた publish 実行後に失敗したら committed: true。
3. Hermes/Pi のパイプライン（restart, verify, generation bump）は一切変更しない。

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/apply-engine.test.js`
Expected: FAIL（liveDshApply deps 未対応 / dsh applied 値なし）

- [ ] **Step 3: Implement the dsh branch in `requestApply`**

上記設計メモ1-3に従って分岐を追加。`hasNonVolatileDshDrift`/`dshSettingsSections` は apply-engine から `model-configuration.js` を import。engine の deps は既存の destructuring に `liveDshApply` を追加するだけ。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/apply-engine.test.js`
Expected: PASS（既存テストは従来どおり: liveDshApply 未提供ならすべて旧経路のまま緑であること）

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/apply-engine.js packages/pshermes-hermes-adapter/test/apply-engine.test.js
git commit -m "feat: apply engine live-applies dsh via the settings seam with raw fallback"
```

---

### Task 3: readiness の意味フォールバック

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/readiness.js`（`readinessOf` 最終行の判定）
- Test: `packages/pshermes-hermes-adapter/test/readiness.test.js`

**Interfaces:**
- Consumes: `plan.writes`（`content`, `before`, `file`）、`plan.targets.dsh`（readiness の `prepare` 結果から）
- Produces: なし（readinessOf の戻り値の意味だけ拡張）

実装方針: `readinessOf` の最終 return を、`writes.every(...)` の失敗時に「失敗した write が `file === plan.targets.dsh` のもの だけで、かつその意味的比較（`parseDocument(content).toJS({maxAliasCount:0})` vs `parseDocument(before).toJS(...)` の `isDeepStrictEqual`）が等しい」場合に active とするよう書き換え。それ以外の content 不一致（pi/hermes 系、dsh の意味差含む）は従来どおり stale。

- [ ] **Step 1: Write the failing tests**

```
test('a dsh file whose bytes differ but semantics match is active, not stale')
  — fixture publish 後、dsh.yml の書式だけ変える（例: キー順を変えず、`providers: {}` を
    `providers:\n    {}: {}` に置換するなど YAML としては等価で直列化の異なる書き方）→ active
test('a dsh file with real semantic drift is still stale')
  — providers に手作業で 1 行足す（plan にない provider）→ stale
test('non-dsh drift keeps failing readiness even when dsh matches semantically')
  — pi 側 のみ 1 ファイルに意味差 → stale
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/readiness.test.js`
Expected: FAIL（1番目のテストが stale を返す）

- [ ] **Step 3: Implement the fallback in `readinessOf`**

`yaml` の `parseDocument` を import し、上記実装方針どおりに最終判定を拡張。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/readiness.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/readiness.js packages/pshermes-hermes-adapter/test/readiness.test.js
git commit -m "feat: readiness falls back to semantic comparison for the dsh profile bytes"
```

---

### Task 4: chatgptModelsForDsh の凍結解除 + admission gate の active スライス化

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/configuration-snapshot.js`（`createConfigurationSnapshot` の freeze 位置）
- Modify: `packages/pshermes-hermes-adapter/src/index.js`（mount 時の `const models = snapshot.current.chatgptModelsForDsh` → active スライス読み取り）
- Modify: `packages/pshermes-hermes-adapter/src/dsh-auth.js`（`installDshAuthentication` の `models` 引数仕様）
- Test: `packages/pshermes-hermes-adapter/test/configuration-snapshot.test.js`, `test/dsh-auth.test.js`

**Interfaces:**
- Consumes: 既存 `snapshot.current.chatgptModelsForDsh`（現フォ-ズ済み）。
- Produces: `installDshAuthentication(ctx, { ..., models })` の `models` 仕様を「string[] の定数」から「`() => string[]` の active ゲッター」へ拡張。後方互換のため: 引数が関数なら call し、配列ならそのまま使う（既存テスト配列そのまま通る）。
- Produces: `configuration-snapshot.js` の `build(prepared)` 内で `chatgptModelsForDsh` を毎回 `Object.freeze` して作る（swap 後に変わる）。`activeFor('dsh')` が activate 後に新リストを 返す。

- [ ] **Step 1: Write the failing tests**

configuration-snapshot.test.js:
```
test('chatgptModelsForDsh follows the swap instead of staying boot-frozen')
  — 既存 test（'configuration snapshot swaps the whole generation while retaining the Host-bound dsh models'）の
    最後の assert.equal(snapshot.current.chatgptModelsForDsh, previous.chatgptModelsForDsh) を更新:
    swap 後に deepEqual(['chat-model-B']) になること点名
```

dsh-auth.test.js:
```
test('the admission gate consults the live active slice at stream time')
  — models: () => ['fixture-model'] function getter で install し、stream 前に
    getter の戻りを ['fixture-model', 'late-model'] に変える → late-model の stream が admission-required で
    拒否されない（成功デリバリ or 配列参照の確認）——簡易には options.model='late-model' で stream を
    drain し、credentials.resolve が呼ばれたこと。
test('the admission gate still refuses a model outside the active slice')
  — getter が常に ['fixture-model'] → 'other-model' は admission-required で throw
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/configuration-snapshot.test.js test/dsh-auth.test.js`
Expected: FAIL（凍結されたまま/ゲートが定数配列前提）

- [ ] **Step 3: Implement freeze-move and getter support**

1. `build()` 内へ `chatgptModelsForDsh` 構築を移す（`Object.freeze` は残す; 生成ごとに新しいfrozen配列）。
2. `index.js` で `installDshAuthentication` に渡す `models` を `() => snapshot.activeFor('dsh').chatgptModelsForDsh` に。
3. `dsh-auth.js` の gate で `const models = typeof modelsParam === 'function' ? modelsParam() : modelsParam` を stream 開始時に解決し `includes` に使う。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/configuration-snapshot.test.js test/dsh-auth.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/configuration-snapshot.js packages/pshermes-hermes-adapter/src/index.js packages/pshermes-hermes-adapter/src/dsh-auth.js packages/pshermes-hermes-adapter/test/configuration-snapshot.test.js packages/pshermes-hermes-adapter/test/dsh-auth.test.js
git commit -m "feat: the dsh admission gate reads the live active model slice"
```

---

### Task 5: index.js の liveDshApply と settings inject

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/index.js`（inject 宣言、`createApplyEngine` deps に `liveDshApply`）
- Test: `packages/pshermes-hermes-adapter/test/guarded-startup.test.js` に 1 件追記（Host ctx の get 注入形式は既存テストパターン踏襲）

**Interfaces:**
- Consumes: `createApplyEngine` deps の `liveDshApply: async sections => 'applied'|'fallback'|throw`（Task 2 が定義）; dsh-host の `settings` サービス（`SettingsForms` — `replace(ns, section, expectedRevision)`）。
- Produces: dsh ns セクション名は固定文字列 `'llm-pi-ai'` と `'agent-default-model'`（model-configuration.js 内の行 id と同一の定数）。

- [ ] **Step 1: Write the failing test**

guarded-startup.test.js（または dsh-controller-contract.test.js のスタイルに合わせる）に:
```
test('liveDshApply writes both namespaces through the settings service and reports fallback when absent')
  — fake ctx.get('settings') の replace を呼び出し記録する stub で engine.liveDshApply(sections) を直呼し:
    (a) settings あり: 2 回の replace（ns 'llm-pi-ai'、'agent-default-model'）で sections 通り、'applied'
    (b) settings undefined: 'fallback'
  — 本テストは exported liveDshApply 関数を直接検査する（engine 経由ではなく）:
    index.js から `export const liveDshSettingsApply = (ctx, sections) => ...` を export する設計
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/guarded-startup.test.js`
Expected: FAIL（liveDshSettingsApply 未定義）

- [ ] **Step 3: Implement `liveDshSettingsApply` and wire into the engine deps**

1. `index.js` で `export const liveDshSettingsApply = (ctx, { providers, default }) => { ... }`:
   - `const settings = ctx.get('settings')` が undefined → `'fallback'`
   - `replace('llm-pi-ai', { providers }, undefined)` → 例外はそのまま throw（engine が refused/failed に分類）
   - `replace('agent-default-model', default, undefined)` → 同上
   - 戻り `'applied'`
   - ※ 読み戻し検証（spec §4.5）は settings.replace が返す redacted view と `ctx.get('llm').listProviders()` の列挙 seasoned 面は実装時の dsh 公開面に依存するため、Task 5 の最小検証は「replace が例外なく成功」に置き、列挙検証はオプションの `verifyLive` deps があれば呼ぶ形にする（デフォルト提供しない — spec のビルダー委譲事項）。
2. `export const inject` 配列に `'settings'` を追加（念のため存在チェックつき: `ctx.get('settings')` undefined でも mount が 係留しない — cordis の inject は必須依存として解決待ちするため、**必須にしない**方針: inject 配列には入れず `ctx.get('settings')` の呼び出し時解決にする**）。← ここが前回依存解決の落とし穴: dsh-base が settings を提供するのはプロファイル起動のみであり、テストや dsh 単体環境で解決待ちデッドロックを避けるため、inject には入れず `"settings"` を `ctx.get` で取る。
3. `createApplyEngine` deps に `liveDshApply: sections => liveDshSettingsApply(ctx, sections)` を追加。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/guarded-startup.test.js test/apply-engine.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/index.js packages/pshermes-hermes-adapter/test/guarded-startup.test.js
git commit -m "feat: apply dsh live through the host settings service"
```

---

### Task 6: dashboard UI の dsh 行表示

**Files:**
- Modify: `packages/pshermes-hermes-adapter/src/client.js`（`runtimeLines` 376-393）
- Test: `packages/pshermes-hermes-adapter/test/client.test.js`（既存 'dashboard apply distinguishes...' テストの近く）

**Interfaces:**
- Consumes: perRuntime dsh の新値 `'applied'`（Task 2）と fallback 時の既存 `'pending-host-restart'`。
- Produces: なし（表示のみ）。

- [ ] **Step 1: Write the failing test**

```
test('dashboard renders live-applied and failed dsh outcomes')
  — apply response perRuntime { hermes: 'applied', pi: 'applied-at-next-spawn', dsh: 'applied' } で
    dsh 行が /Active/ かつ 「次回Host再起動時に適用されます」を含まない
  — { ..., dsh: 'failed' } で dsh 行が /Failed/ かつ host-restart 文言を含まない
  — fallback: { ..., dsh: 'pending-host-restart' } は従来どおり「次回Host再起動時に適用されます」
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/pshermes-hermes-adapter && node --test test/client.test.js`
Expected: FAIL（dsh 行が常に Pending 文言）

- [ ] **Step 3: Implement the dsh line refinement**

`runtimeLines` 内 `harness === 'dsh' && ... && ' — 次回Host再起動時に適用されます'` の条件を `applied === 'pending-host-restart'` のみに絞り、`dsh: 'applied'` が既存 `'applied-at-next-spawn'` と同列に Active 表示されることを確認（hold === 'none' && applied === 'applied' → 'Active' — 既存 status 式に含まれるか確認し、必要なら `['applied', 'applied-at-next-spawn'].includes(applied)` の配列に 'applied' を追記）。

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/pshermes-hermes-adapter && node --test test/client.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```
git add packages/pshermes-hermes-adapter/src/client.js packages/pshermes-hermes-adapter/test/client.test.js
git commit -m "feat: the dashboard distinguishes live-applied dsh outcomes"
```

---

### Task 7: full suite + ドキュメント（ADR-0145 修正 + STATUS.md）

**Files:**
- Modify: `docs/adr/0145-dsh-web-only-startup.md`（dsh 例外の文言修正）
- Modify: `docs/STATUS.md`（本スライスのセクション追記）
- Test: 既存全テスト

**Interfaces:**
- Consumes: なし
- Produces: なし

- [ ] **Step 1: Run the full suite**

Run: `cd packages/pshermes-hermes-adapter && node --test test/`
Expected: baseline (1172/1013/0/159) + 本 plan の追加テストすべて PASS、0 fail。skip 数の増減は許容（新テスト追加時のみ）。

- [ ] **Step 2: Update ADR-0145's dsh exception wording**

ADR-0145 の "**Active still requires a Host restart for dsh**" bullet を: 「モデル/プロバイダの通常変更は Settings シームにより即時に適用される。Host 再起動が要るのは、(a) 初回 Setup publication、(b) non-volatile 行（アダプタ行、bridge、isolate）を含む変更、(c) settings サービス不在時のフォールバック」へ書き換え、spec 2026-11-19-pshermes-dsh-live-apply.md を参照として追記。

- [ ] **Step 3: Update STATUS.md**

docs/STATUS.md のスライス一覧に「dsh live apply（2026-11-19、spec docs/superpowers/specs/2026-11-19-pshermes-dsh-live-apply.md、ADR-0145 修正）」セクションを他のスライスの記述スタイルに倣って追記: 何ができるようになったか（再起動なし適用、admission gate のライブ化、意味的 readiness）、何が残るか（初回 Setup の再起動、non-volatile ドリフト時のフォールバック、実ブラウザでの実機検証）。

- [ ] **Step 4: Commit**

```
git add docs/adr/0145-dsh-web-only-startup.md docs/STATUS.md
git commit -m "docs: record the dsh live-apply slice and amend ADR-0145"
```

---

## Self-Review 結果

1. **Spec coverage**: §1 三分割→Task 1+2、§2 gate→Task 4、§3 readiness→Task 3、§4 フロー→Task 2+5、§5 Setup 不変→Task 2 の fallback が従来経路維持でカバー、§6 UI→Task 6。ギャップなし。
2. **Step scan**: 各 Step は 1 つの合理的実装に定まるようファイル・行・値を明記。Task 5 Step 3 の inject 除外判断は設計メモとして根拠を記載。
3. **Type consistency**: `dshSettingsSections` の戻りキー `providers`/`default` は Task 2・5 で同一。`liveDshApply` の戻り値 union `'applied'|'fallback'` は Task 2・5 で同一。perRuntime `dsh` 値は Task 2・6 で同一。
4. **Review Focus**: 5 行とも対応テストを Point で指定済み。
5. **Proportion**: spec 9.9KB に対し plan は同程度。コードブロックはテスト名と assertion 要点のみ。
