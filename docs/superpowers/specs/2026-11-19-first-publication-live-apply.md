# 2026-11-19 — pshermes: first-publication dsh live apply (no restart when non-volatile rows are already exact)

## 背景

- dsh live-apply スライス（PR #91）により、2回目以降の Apply は settings seam 経由で再起動なし適用が可能。
- しかし初回 Setup 公開は常に「raw バイト公開 + `dshActivation` marker → Host 再起動で採用」の経路（spec §5 の意図的設計）。
- 実機観察（issue #95）: プロファイルがすでにアダプタ行を持つ環境（`dsh plugin add` 後）では、初回 Setup plan の non-volatile 行は before == content（意味的 no-op）で、変更は volatile（providers/default）のみ → seam で到達可能なのに raw 経路を強制され、オーナーは1回不要な再起動を強いられる。
- オーナー裁定: 「初回再起動も不要にできないか」→ ドリフトなしなら seam 直接適用へ（spec §5 を修正する設計変更として承認済み）。

## アンチ目標（変わらないもの）

- Boot 時 fail-closed（uninitialized/stale 分類、設定がexactでない限り Active を主張しない）。
- non-volatile 行に意味的差分がある初回（プロファイル不在、行構成の不一致）は従来どおり raw + marker + 再起動。
- `dshEnv`（`<config>/generated/dsh.env`）は plan 書き込みのまま（コンフィグ dir 側の所有ファイル）。
- ownership manifest の初回作成（`isFirstPublication` の存在意義）はそのまま。

## 設計

### Setup/publishSequence の dsh 分岐（dashboard-service.js `publishSequence`）

現行:

```text
holds staging → publishModelConfiguration(plan) 全書き込み → dshActivation marker
```

改修後:

```text
plan = prepareModelConfiguration(directory)
nonVolatile = hasNonVolatileDshDriftForSetup(plan)   // 新しい純関数: 初回向け判定
if (!nonVolatile && seamAvailable()):
    seam で volatile を書く（llm-pi-ai providers / agent-default-model default）
    dsh 書き込みを除いた残り（manifest, dshEnv, pi, hermes）を生公開
    marker なし → perRuntime dsh: 'applied'
else:
    従来どおり全書き込み + marker → dsh: 'pending-host-restart', hostRestartRequired: true
```

判定関数 `hasNonVolatileDshDriftForSetup(plan)`（model-configuration.js）:

- `write.before === undefined`（dsh プロファイル不在）→ true（ドリフト扱い、raw 経路）。
- 既存 `hasNonVolatileDshDrift(fresh)` と同じ比較（volatile ns 除外の YAML semantic equal）だが、
  初回は ownership manifest がまだないため `prepareModelConfiguration` の `previous` が空でも動くこと。
- 既存関数の再利用を优先: `hasNonVolatileDshDrift` は `write.before === undefined` を true として
  すでに返す（model-configuration.js:336-337）ので、そのまま初回にも使える。確認はタスク1で検証。

### seam 可用性（seamAvailable()）

- `ctx.get('settings')` が存在する（プロファイルブート）。
- `liveDshSettingsApply` の foreign-profile 検査と同じ configFile 一致。
- admission hook 必要性: 初回から ChatGPT モデルを乗せる場合、boot 時に `referencedChatgptProviders` が空でも
  mount 時に installDshAuthentication が必要。現行の mount 条件は `referencedChatgptProviders(central).length`
  （index.js:155）で、初回 Setup 前は registry に ChatGPT provider があっても *published bytes* に存在しないため
  hook が入らない。つまり **初回 plan が ChatGPT モデルを含む場合、seam 適用で dsh は key を解決できない**。
  → 初回の seam 適用は「ChatGPT provider を含まない plan」に限る。含む場合は raw 経路を維持
  （初回インストール時に ChatGPT を使うオーナーは1回再起動）。条件: `referencedChatgptProviders(plan).length === 0`。

### Apply 側との整合

- `captured.dshActivation !== undefined` のとき Apply は live を拒否（現行維持）: raw 経路で公開された
  未採用バイトは今 Host が生きている間、seam に上書きさせない。
- 初回 seam 適用が成功した後は marker が存在しないため、2回目以降の Apply は従来どおり live で動く。

### 失敗時の意味論

- seam replace 失敗（conflict 等）: Setup は初回なので **hold staging 前なら refused**、staging 後なら
  現行の `setupCopies.publication` と同じ 500「Configuration publication did not complete」。
- 生公開は seam 成功後に残りを書く順序（apply-engine と同じ seamOwnsDsh パターン）。
- seam 失敗時は何も公開せず refused（初回は plan に所有権がないため部分公開の意味がない）。

### 検証仕様

1. ユニット: `hasNonVolatileDshDrift` が初回（before あり、volatile 差分のみ）で false を返す。
2. ユニット: dsh プロファイル不在（before === undefined）で true。
3. ルート: seam 適用成功 → `dsh: 'applied'`, hostRestartRequired なし、marker なし、cordis.patch.yml に
   seam 書き込み、残り生公開（manifest 存在、dshEnv 存在）。
4. ルート: ChatGPT provider を含む初回 plan → raw 経路（hostRestartRequired: true）。
5. ルート: 手でいじられた non-volatile 行（ドリフト）→ raw 経路。
6. ルート: seam 失敗 → refused / publication copy、マーカーも公開もなし。
7. 実機: 再構築したプレビューで、初回 Setup → `dsh: 'applied'` → モデルピッカー即時反映（再起動ゼロ）。

### UI 表示

- Setup 成功時の perRuntime dsh 表示は既存の `applied` 表記（「Active」）を流用。
- raw 経路に入ったときのみ既存の `pending-host-restart` + hostRestartRequired。

## タスク

1. **model-configuration.js**: `hasNonVolatileDshDrift` の初回パターン検証（before あり volatile 差分のみで false、
   before なしで true）を RED テストで固定。必要なら純関数を1本足すだけに留める。コミット: `test:`
2. **dashboard-service.js Setup ルート**: seam 適用分岐（ChatGPT provider なし + ドリフトなし + seam 可用）を
   実装。失敗時 refused/publication copy。コミット: `feat:`
3. **client.js**: 初回 seam 適用時の hostRestartRequired 表示の変化（無印 Active）の確認、必要なら現行で動く
   ことをテスト固定のみ。コミット: `test:`
4. **full suite + STATUS.md + spec §5 修正**（docs/superpowers/specs/2026-11-19-pshermes-dsh-live-apply.md の
   該当節を本文ごと書き換え）。issue #95 に本スライスで解消する旨を記載。コミット: `docs:`
5. **実機プレビュー再構築で手動確認**（オーケストレーター作業、コミットなし）: 初回 Setup → dsh applied、再起動なし。

## 実行方式

- 仕様・計画ともに本ドキュメントで承認済み（オーナー会話で go）。
- SDD: worker = mistral-vibe/deepseek-v4-1-flash-1017:max、reviewer = openai-codex/gpt-6.2-astra:high。
- 1 タスク 1 コミット、RED→GREEN、レビュー BLOCK なら修正ラウンド。
- Task 5 はオーケストレーターが隔離プレビュー（既存 `preview91-setup.mjs` 流用、PSHERMES_PREVIEW_HEAD 更新）で確認。
