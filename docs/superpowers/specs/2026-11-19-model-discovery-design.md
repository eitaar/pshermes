# pshermes モデル自動検出 — 設計

日付: 2026-11-19
状態: draft（オーナー承認待ち）
関連: issue #92、ADR-0137（中央モデル構成投影）、ADR-0144（オンラインアカウント操作）
公式資料: developers.openai.com/siwc/token-sharing-open-source/models-and-inference

## 意図と背景（なぜ）

Models タブは現在すべて手動登録（ADR-0137 のとおり models.yml が単一権威）。オーナーは「OpenAI completions API みたいに自動でモデル検出できないのか」と要求。調査の結果、両方の資格種別で候補取得が可能:

1. **API キープロバイダ**: OpenAI 互換ゲートウェイは一般に `GET {baseUrl}/models` を備える（baseUrl は既に provider 行にある）。
2. **ChatGPT プロバイダ (`auth: chatgpt`)**: SIWC アクセストークンを Bearer にして `GET https://api.openai.com/v1/models`。応答は `{ models: [{slug, display_name, visibility}] }`。`visibility == "list"` のものがピック可能で、UI 表示は `display_name`、モデル ID は `slug`（§公式資料どおり）。

## 目標

- Models タブにプロバイダ単位の「候補を取得 → 全候補を一括登録」アクションを追加する。**1クリックで候補全部が models.yml に入る**（オーナー決定: 取得即全登録・全候補表示）。
- ChatGPT は visibility=="list" の全候補を登録。API キーは `/models` が応答した全モデルを登録。
- 登録は既存の `addModel` 経路（holds/Apply 文言そのまま）なので、ADR-0137 権威とドリフト規律は不変。

## 非目標・アンチ目標

- 非目標: models.yml 以外への自動保存・projection の自動書き換え。候補取得は登録の入力を楽にするだけ。
- 非目標: reasoning/contextWindow の自動推定。取得できない値は既定値（下記）を入り、編集は手動のまま。
- アンチ目標: ネットワーク不達・資格なしで Models タブが壊れること。取得は独立した明示操作で、失敗は文言で返す。
- アンチ目標: シークレットの露出。`.env` 値もアクセストークンも応答に含めない。生のネットワークエラーは出さない。

## 制約

- dsh Fetch シームは正確パス・GET/POST のみ（既存どおり ID は JSON で運ぶ）。
- ChatGPT トークンは既存 `authority.admit()`（access token を一時的に得る既存の面）から。新たな資格保管は作らない。
- API キーは `readDashboardState` がすでに読んでいる adjacent `.env` から直接使う（保存不要・応答不可）。

## アプローチ（検討した2案）

### ① サーバ側候補取得ルート + 既存 models 登録の連結（採用）

```text
「候補を取得」ボタン（プロバイダ選択）
  → POST /api/pshermes/dashboard/models/discover  {providerId}
  → サーバが GET {baseUrl}/models（APIキー / SIWCトークン）
  → candidates: [{id, model, name}]（サニタイズ済み・シークレット不含）
  → 確認なしで即 全候補を addModel で一括登録（オーナー決定: 取得即全登録）
  → 既存の pending hold / Apply フローがそのまま走る
```

採用理由: UI新規画面ゼロ・クライアントは1ボタン+結果文言、サーバ側は既存 `routes` 配列に1ルート追加するだけ。【棄却】② 先に候補リストだけ返して UI で選ばせる案 — オーナーが「取得即全登録」を選んだため不要。

### 実装詳細（builder に残す判断のみ記す）

1. **ルート**: `dashboard-service.js` の `routes` の配列に `['models/discover', 'POST', …, handle]` を追加。入力は `{providerId}` のみ。応答は `{ok: true, added: [<modelId>…], skipped: [<modelId>…（重複/invalid）>], failed: [] }`。
2. **取得（APIキー）**: `readDashboardState` の `.env` 読み取りを再利用し `fetch(new URL('models', provider.baseUrl))` に `Authorization: Bearer <key>`。相対パス結合は `baseUrl` がスラッシュ終端の互いに対応した `new URL('models', …)`。応答は `data[]`（OpenAI 互換）を `{id, …}` として扱う。
3. **取得（ChatGPT）**: provider行が `auth: 'chatgpt'` のときだけ `createAuth` から `authority.admit()`（既存の access token 面の取得方法）でトークンを得て `https://api.openai.com/v1/models`。応答の `models[]` を `visibility === 'list'` でフィルタ、`slug`/`display_name` を使う。未サインインは「ログインしてください」の 400 で文言だけ返す。
4. **登録**: 取得した各候補に対して既存 `addModel` を in-process で呼ぶ。ID は `{providerId}/{slug or id}`。既定 `capabilities` は `input:['text'], contextWindow: 128000, maxTokens: 16384, reasoning: []`（実データが取れないための安全既定。手動編集はそのまま）。重複 (`duplicate model ID`) は skipped に入れ、失敗で止めない。`native` マッピングは自動付与しない（検証要件を満たす最小構成は既存 validate が要求する形に合わせる。builder 判断）。
5. **サニタイズ**: 取得の try/catch は全て「候補の取得に失敗しました」など固定文言。ネットワークエラー・HTML応答・`/models` が404のときのエラーメッセージは全て汎用文言（エンドポイントの応答を含めない）。
6. **UI (client.js)**: Models タブのプロバイダ行に「候補を取得して全登録」ボタンを追加。応答文言は「N 件を登録しました（スキップ M 件）」。失敗時は alert に固定文言。

## 影響範囲

- `src/dashboard-service.js`: 1ルート追加
- 新規 `src/model-discovery.js`（取得ロジックの分離・テスト容易化。ファイル分割の要否は builder が判断）
- `src/client.js`: Models タブ 1ボタン + 文言
- テスト: dashboard-service.test.js、client.test.js に「両取得経路・未サインイン拒否・未到達・シークレット非露出」の4系統

---

**承認後に superpowers:writing-plans スキルで実装計画化する。**
