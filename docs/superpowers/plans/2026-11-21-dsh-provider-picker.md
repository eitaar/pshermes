# dsh local-provider picker implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 既存の dsh 会話で、標準ピッカーを開き直すだけで上流に追加された B を選んで使えるようにする。

**Architecture:** 開く操作だけが Host に更新を要求する。Host のローカル接続用アダプターは、列挙・モデル解決・次の推論で同じメモリ上の一覧を使う。差分の通知以降は、表示も選択も dsh 標準経路を使う。

**Tech Stack:** Node.js ESM、Cordis、dsh 0.2.2-rc.3 の pi-ai アダプターと標準 WebUI、`node:test`、ダミー Responses 上流。

**Spec:** [承認済み設計](../specs/2026-11-21-dsh-provider-picker-design.md)。この計画は `develop` の**未コミットの provider 試作**（`packages/pshermes/`、`src/local-provider-host.js` など）の上に載る。クリーンな HEAD 単独で実行できると仮定しない。別 worktree を使う場合は対象差分を先に確認し、無関係な作業や資格情報は移さない。

## Global Constraints

- 同じ会話・同じ接続先。設定コピー・Apply・ページ再読み込み・プロセス再起動はゼロ。開いただけで選択を変更しない。
- 実行環境は隔離する。上流資格情報は provider 内、ローカル推論キーは Host 内。管理キーで推論しない。dsh 本体・通常プロファイル・Pi・Hermes・旧 Apply は変更しない。
- 第一段階のブラウザ合格対象はダミー Responses 接続。別プロトコルのモデルを Responses として表示・送信しない。実 SIWC の証明にはしない。

## Review Focus

1. 旧 `llm-pi-ai` が同じ provider 名を所有する場合の二重登録・別名への暗黙の切替。
2. 一覧から消えた ID や別接続の同名モデルへの誤送信。
3. 複数の open、通知による再取得ループ、古い非同期結果の上書き。
4. ローカル推論キーのブラウザへの露出、管理キーの流用、クライアント指定 URL への転送。
5. ローカル接続が無効・停止中でも、無関係な dsh provider や Pi/Hermes 所有ビューを壊さないこと。

---

### 1. Host に一つの実行可能な一覧を持たせる

**Files:** `packages/pshermes-hermes-adapter/src/{index,local-provider-host}.js`、新規 `src/dsh-local-models.js`（同パッケージ）。テスト: `packages/pshermes/test/host-control.test.js`、ネイティブ確認: `packages/pshermes/probes/dsh.mjs`。

**Interface:** `refreshLocalModels(signal): Promise<void>`。owner 限定 `GET /api/pshermes/provider/models` はこれを待ち、成功は `204`、ローカル provider に到達できない場合は固定メッセージの `503`。ブラウザ用の第2のモデル一覧は返さない。

- [ ] RED: Host ルートのテストに `assert.equal(ownerRefresh.status, 204)` を追加する。取得先は検証済みの `http://127.0.0.1:<port>/v1/models` のみ。ダミーの推論キーで一覧取得、管理キーでは拒否、リダイレクトは追わず、ブラウザにはいずれのキーも返さない。`cd packages/pshermes && node --test test/host-control.test.js` で新しいルートが未実装のため失敗すること。
- [ ] **先に確かめる接続点:** `probes/dsh.mjs` で実証した `providers.get()` の差し替えを、テストドライバーではなく Host 側の一つの pi-ai 登録が所有する形にする。同じ route が既に登録された実 Host で、二つ目の `pi.apply()` を呼ぶだけでは衝突する。既存 A の provider ID のまま `listModels` と `prepareCall` の両方に B が届くことを、既存の標準 provider を残して確認する。これが dsh 本体のパッチや既存 provider の乗っ取りなしに接続できなければ、ここで止めて具体的な制約を報告する。表示だけ先に実装しない。
- [ ] `localProviderDirectory` と、その接続に設定済みのローカル推論キー参照から取得する。既存の private rendezvous 検証を再利用し、URL・キーはブラウザ入力にしない。`/v1/models` が返す完全な ID と `supported_endpoints` を使う。既存 ID の能力情報は維持し、削除済み ID は選び直さず除く。失効・一覧タイムアウトの判断は provider に任せる。
- [ ] 一覧はリクエスト単位の不変スナップショットとして丸ごと差し替える。同時取得は共有し、有意な変更の**後**だけ `llm/models-updated` を emit。Host 破棄後は反映しない。`assert.deepEqual(await list(), [A, B])`、同一一覧で追加通知 0、削除後に B の送信 0、同名の別接続への送信 0、無関係な provider の一覧は不変、を検証する。準備済みの A 呼び出しを B に変えない。
- [ ] GREEN: 上の `node --test` と `cd packages/pshermes && node probes/run.mjs dsh`（隔離環境、`PSHERMES_DSH_ENTRY` を指定）。後者は実装した Host 接続点を通すこと。fixture が直接プロファイルを更新したり通知したりする従来の PASS を代用しない。Host 変更と対応テストだけをコミット。

### 2. 標準ピッカーの open に結び、実ブラウザで完結させる

**Files:** `packages/pshermes-hermes-adapter/src/client.js` の `models.directoryFor`、同パッケージの `test/client-browser.test.js`、新規 `packages/pshermes/probes/dsh-picker.mjs`。実測結果は `docs/research/local-provider-model-discovery.md` に追記。

**Interface:** Task 1 の same-origin GET。`ModelDirectory.load()` の前に更新を要求し、選択は元の `directory.select()` に任せる。`llm/models-updated` が更新する**共有カタログ**の `load()` にはフックしない。

- [ ] RED: 既存の隔離 Host 検証を再現可能なブラウザプローブにする。`fixtures/pi-change-web.mjs` の隔離起動手順と `probes/run.mjs` の実ツール検証を流用し、稼働プロファイル・上流・キーは毎回使い捨てにする。ブラウザ上の `fixture/probe-b` が選択可能であることを assert。修正前は A の応答と A のみのピッカーまで到達し、B の行がないことで失敗すること。起動タイムアウトはこの RED と区別する。
- [ ] `client.js` でネイティブ dsh 会話の directory だけ、open ごとに更新を要求して元の load に戻す。共有ストアの購読は dsh に任せる。取得・再描画で `selectModel` を呼ばない。更新ルートのない旧 Host は標準動作のまま、停止中は別 provider へ切り替えない。所有ビュー・非対象ビューは元の経路を保持し、scope 破棄時には追加したフックを外す。テストで同時 open の取得共有、通知→更新要求の再帰なし、開くだけでは選択 0、Pi/Hermes では更新要求 0 を確認。
- [ ] GREEN: `cd packages/pshermes && node probes/dsh-picker.mjs`（同じ `PSHERMES_DSH_ENTRY`、導入済みのブラウザを使用）。A の返答後、上流**だけ**に B を追加し、ピッカーを再度開く。追加の一覧取得を観測し、クリック前は A が選択中かつ追加推論 0、クリック後は B が選択中。実ツール `fixture_tick` は 1 回、上流 POST は厳密に `probe-a/probe-b/probe-b` の3回。3回目の同一 call ID の `function_call_output` にその実行の nonce があり、1ターン目の履歴を保持し、最終回答 `offline complete` が同じ会話に表示されること。
- [ ] Host・provider・ブラウザ文書・会話 ID および設定ファイルのハッシュが変わっていないことを確認する。匿名 Host 呼び出しは拒否。ブラウザへのキー露出なし。合成イベント・手動再取得・テスト側の選択 API 呼び出しは使わない。`cd packages/pshermes && npm test` とアダプターの隔離回帰を実行し、ブラウザ結果と分けて記録。実測と関連差分だけをコミット。
