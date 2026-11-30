# pshermes dsh ライブ適用 — 設計

日付: 2026-11-19（同日、builder-check 反映の改訂あり）
状態: draft（オーナー承認待ち）
関連: ADR-0137（中央モデル構成投影）、ADR-0145（dsh-web-only startup、本設計はその dsh 例外を縮小する）、issue #58/#90

## 意図と背景（なぜ）

dashboard でモデルを追加・適用したとき、Hermes と Pi は再起動なしで新モデルを使えるが、**dsh だけ Host 再起動が必須**という非対称があり、「再起動しないでモデル追加できるやつはどこ行った」というオーナーの不満が出た。きっかけは ChatGPT モデルのライブ利用そのものである。

調査（2026-11-18/19、インストール済み dsh 0.2.2-rc.3 ソース読み）で判明した事実:

1. dsh の `llm-pi-ai` 設定は丸ごと volatile: `Config = z.object({ providers: z.dict(profile).volatile() })`。`agent-default-model` の provider/model/reasoningEffort も全フィールド volatile。
2. dsh 設定シーム（`SettingsForms`）は `mutate/update/replace` を提供し、書き込みは `ConfigEditor.edit` → プロファイル `cordis.patch.yml` 直列化（`yaml` パッケージの `String(document)`、js-yaml は読みのみ）→ loader が `loader/volatile-update` を emit → `llm-pi-ai` が `directory.replace` + `registration.replace` でライブ再登録する。直列化は HMR 排他（`hmr.runExclusive`）+ プロファイル `package.json` ファイルロックで守られる。
3. `ConfigEditor.documentPath === profileContext.patchPath` — 設定シームの永続化先は pshermes が今日生バイト公開しているのと同じファイル。volatility はdsh側で強制され、non-volatile フィールドの書き込みは拒否される。
4. cordis `ReflectService` はファイバーの親を辿るので、アダプタの inject に `'settings'` を足すだけで dsh-base プロファイルの当該サービスへ到達できる（`disabled: !profileContext` はプロファイル起動では無効にならない）。
5. ただし現在の実装の dsh 依存部分は boot 時冻结である: `configuration-snapshot.js` の `chatgptModelsForDsh` は `createConfigurationSnapshot(initial)` の外で一度だけ凍結され `swap` でも更新されない。`index.js` はマウント時に `models` を一度捕捉し、admission gate（`dsh-auth.js`）はその定数で ChatGPT モデルのストリームを弾く。

つまり「dsh は物理的に再起動が必須」という ADR-0145 の記述は不正確で、正しくは「生バイト公開方式を採っているため」。同時に、settings seam に乗せ換えるだけでは(*)現在の admission gate が古いリストのまま止まるため、この部分も能動的な設計対象になる。

## 目標

- Apply で、dsh の新モデル・プロバイダが **Host 再起動なしで選択・使用可能** になる。使用には ChatGPT モデルのストリームを含む（本件の発端）。
- 中央権威（models.yml）を崩さない。dsh の Models 設定ページで直接編集した場合は従来どおりドリフト扱い。
- Apply 後も Boot 時の readiness 分類が壊れない（意図しない stale 化を招かない）。

## 非目標・アンチ目標

- 非目標: dsh ネイティブの Models 設定ページを管理面に昇格（③案は棄却済み）。ドリフト規律は維持する。
- 非目標: Hermes/Pi の適用経路変更（ライブ適用済み）。
- アンチ目標: 二重書き込み（pshermes生バイト + settings 書き込み）。②案棄却の理由。
- アンチ目標: Boot 時の初期化・復旧の fail-closed 挙動（uninitialized/stale の.Setup/Apply 分離、firstPublication gate）を変えること。
- 非目標: Host 再起動そのものの廃止。初回の Setup publish は原則再起動採用（2026-11-19 改定:ドリフトなし・ChatGPT 参照なしの場合に限りライブ適用、詳細は下記 §5。その wiring は未接続で、現行動作は再起動採用のまま）。

## 制約

- ADR-0137: 中央レジストリが単一権威。
- Failed Application Admission Hold: ライブ適用が失敗したら `failed` を報告し hold を下げない。
- ADR-0145 の mount 状態別 fail-closed はそのまま。

## アプローチ（検討した3案）

### ① dsh設定シーム経由（採用）

```text
中央レジストリ（models.yml）
        │ prepareModelConfiguration（plan）…不变
        ▼
plan の dsh 投影を settings ns 分割
  （ns = 'llm-pi-ai' の providers、ns = 'agent-default-model' の default）
        │  ctx.get('settings').replace(ns, section, expectedRevision)
        ▼
① 即時: dshが volatile-update を emit → llm-pi-ai が directory/registration.replace
② 永続: dsh自身が cordis.patch.yml に直列化（pshermesはプロファイル生バイトを書かない）
        ▼
検証: providers/models の読み戻し + admission gate が新しいリストを参照していること
        ▼
hold: 成功で clearPending('dsh') + snapshot.activate('dsh', fresh) + ゲート反映
      失敗は hermes と同じ failed セマンティクス（hold維持）
```

採用理由: 二重書き込みゼロ。volatile 強制・HMR 排他・直列化は dsh 側がすでに保有。シーム到達は inject 一行で解決（事実4）。

### ② バイト公開 + 追いかけ mutate（棄却）

pshermes の直列化と dsh の直列化のバイト差が published-identity 指紋を台無しにし、apply 中の割り込み安全性を pshermes 側で再実装することになる。

### ③ dsh 管理を dsh ネイティブ UI に委譲（棄却）

中央権威の崩壊。「モデル駆動」の設計根幹に反する（オーナー決定済み）。

## 設計詳細

### 1. 書き込みの分担（builder-check 指摘3への回答）

Apply の dsh 部は書き込み対象を3種に分ける:

| 対象 | 経路 | 理由 |
|---|---|---|
| `llm-pi-ai` の providers、`agent-default-model` の default | **settings シーム** | volatile。モデル/プロバイダ/既定変更の全通常ケース |
| `targets.dshEnv`（`<config>/generated/dsh.env`） | **従来どおり plan 書き込み** | コンフィグ dir 側の pshermes 所有ファイルで、dsh プロファイル領域ではない |
| アダプタ行・`pshermes-managed-default(-bridge)` 行・isolate など non-volatile 行 | **raw バイト公開（Setup/publish 専用）** | settings シームは volatile しか書けない。初回構成・ディレクトリ変更時のみ変化する |

運用規則: Apply は **volatile 差分のみ** のときライブ適用する。non-volatile 行に意味的差分がある場合（オーナーがプロファイルを手でいじった等）はライブ適用を拒否し、従来の「raw 公開 + 次回再起動」にフォールバック、UI でその旨を報告する。二重書き込みはこの分割で排他的に防がれる。

### 2. admission gate のライブ化（指摘1への回答 — 目標の中核）

`chatgptModelsForDsh` の凍結位置を `createConfigurationSnapshot` の外から `build()` の中へ移す。これで `swap(fresh)` と `activate('dsh', fresh)` が新しいリストを持つスナップショットを作る。`index.js` はマウント時の `const models` をやめ、ストリーム開始時に `snapshot.activeFor('dsh').chatgptModelsForDsh` を読む。`dsh-auth` の既存検証（`models.includes(options.model)`）はそのリストに対して行われるので、ライブ適用で追加された ChatGPT モデルは hold 解除直後から使える。boot 時の意味論は不変（active スライスは boot 時の published bytes 相当）。

### 3. readiness の dsh 比較に意味的フォールバック（指摘2への回答）

settings シーム書き込み後のファイルは dsh の直列化であり、pshermes の再投影とはバイトが一致しない可能性がある。`readinessOf` の `content === before` 判定はそのまま残すが、**targets.dsh のバイト不一致時は意味的比較（両 YAML の toJS デープイコール）にフォールバック**する: 等しければ active、実差分があれば stale（正規のドリフト検知）。semantics が等しいのにバイトが違うだけの状態はドリフトではない。

### 4. 適用フロー（apply-engine）

`requestApply` の dsh 分岐:

1. `fresh = prepareModelConfiguration`（不変）
2. dsh plan を ns 分割（純関数、model-configuration.js）
3. non-volatile 行に意味的差分 → fallback（raw + hostRestartRequired 報告）
4. `settings.replace('llm-pi-ai', …)` / `settings.replace('agent-default-model', …)`（SettingsConflictError は refused）
5. 検証: 登録 providers の列挙、対象 provider の models 列挙、active スライスの chatgptModelsForDsh に新モデルが乗っていること
6. 成功: `clearPending('dsh')`、`snapshot.activate('dsh', fresh)`、perRuntime `dsh: 'applied'`。失敗: `dsh: 'failed'`、hold 維持。

### 5. Setup/publish は再起動採用 — 2026-11-19 改定:ドリフトなしならライブ適用

（初版: 初回の Setup publish は non-volatile 行から書くため settings シームでは到達できず、Setup/publish → Host 再起動採用を維持し、ライブ適用は2回目以降の Apply に限るとしていた。）

**改定（2026-11-19、spec docs/superpowers/specs/2026-11-19-first-publication-live-apply.md による）**: プロファイルが既存で non-volatile 行に意味的差分がない（`hasNonVolatileDshDrift === false`）かつ ChatGPT provider を参照しない場合、初回 Setup publish も volatile をシームでライブ適用し、dsh 行を除いた残りを生公開、マーカーなしで `dsh: 'applied'` を返す。non-volatile ドリフトがある場合と ChatGPT 参照を含む場合は初版どおり raw + marker + 再起動採用。プロファイル不在は `prepareModelConfiguration` の 409 拒否として上流で強制される。

**注記（実装時の限定）**: 実装は `firstPublishLiveApply` dep として存在するが、本番マウントへの wiring は中央 .env のみにキーがあるホストで検証が中途半端に失敗するリスクのため意図的に未接続（テストからのみ到達可能）。wiring は別のポリシータスク comps（並行 Setup の排他化、事前キー検証または早期 installDshManagedKeys または拒否）で決定するまで、実運動作は初版どおり raw + marker + 再起動。`stageDshActivation` は Setup/publish の raw 経路で現行どおり機能する。

### 6. UI

Runtimes タブの dsh 行: 「次回Host再起動時に適用」の置き先として `applied` / `failed` / `fallback → 次回再起動`（non-volatile 差分時）を表示。SettingsConflictError の文言は既存の refused-banner にそのまま載せる（日本語文言の仕上げは実装レビューで確定 — 指摘5）。

### 7. 影響範囲

- `apply-engine.js`: dsh 分岐のライブ化、verify、fallback
- `index.js`: inject に `'settings'` 追加、models の捕捉を active スライス読み取りに変更、liveDshApply
- `configuration-snapshot.js`: chatgptModelsForDsh を build() 内へ
- `model-configuration.js`: dsh plan の ns 分割（純関数）
- `readiness.js`: targets.dsh の意味的フォールバック
- `client.js`: Runtimes タブの dsh 行表示
- テスト: apply-engine / configuration-snapshot / readiness / model-configuration / dashboard-service / client / dsh-auth の各群

## builder-check で指摘された未解決と対応

1. admission gate が boot-frozen で ChatGPT 新モデルを弾く → §2 で解決（本設計の必須部分）。
2. dsh 直列化と pshermes 再投影のバイト不一致で boot が stale 化する → §3 の意味的フォールバックで解決。
3. volatile 以外の行の raw 書き込み境域 → §1 の3分割で解決。
4. Setup/publish の扱い → §5 で「再起動採用のまま」と決定。
5. 競合 UX の文言 → §6 で refused-banner 転載+文言は実装レビュー据え置き。

## ビルダーに残す判断

- `settings.replace` と `mutate` の選択: 初手は replace を推奨（決定的で nostalgic 比較しやすい）。
- ns 分割関数の名前・置き場: model-configuration.js 内の純関数を推奨。
- 検証の呼び出し面（`ctx.llm` 直接 vs `ctx.get('llm')`）: 実装時に dsh の公開面を確認して選ぶ。
- 意味的比較の実装（toJS + deep-equal）: `isDeepStrictEqual` か YAML 両ノードの比較かは実装時に。

---

**承認後に superpowers:writing-plans スキルで実装計画化する。**