# 検証記録 — dsh-web-only startup（2026-11-18）

CLI を削除し、`dsh web` 直接起動とダッシュボードだけで初回構成から再起動まで辿れるかを、すべて使い捨て環境（temp の `DSH_HOME`・使い捨て設定ディレクトリ・API キー 1 件の `models.yml`）で確認した。ChatGPT 実サインインだけは実 OAuth を伴うため本記録の対象外とし、その経路はスイートのピン済みテストに委ねる。リポジトリのフルスイートは `HERMES_GATEWAY_LOCK_DIR` 空 temp で **1169 tests / 1010 pass / 0 fail / 159 skipped**（本スライス Task 5 完了時点）。

## 検証環境

- Windows、インストール済み dsh `0.2.2-rc.3`（`@deepseek-ai/dsh/lib/bin.js`）
- プラグインは `npm pack` した `pshermes-session-0.0.1.tgz` / `pshermes-hermes-adapter-0.0.1.tgz` を使い捨てプロファイル `node_modules` に展開し、`dsh.profile.bundles` と `cordis.patch.yml` に行を置いたもの。オーナーホーム（`~/.dsh`）とオーナー設定（`%LOCALAPPDATA%\pshermes\config`）には触れていない。
- 利用上の注意（本検証で確認されたもの）: `dsh web` は `--profile web` の別名で、常に `$DSH_HOME/profiles/web` を起動する。使い捨てプロファイルは名前を `web` にするか、`dsh --profile <name>` 起動を使う必要がある。

## シナリオと結果

すべて `dsh web --no-open --port 390x`（=P serpent 起動、ランチャーなし）をバックグラウンドで起動し、ブラウザの代わりにトークン付き HTTP プローブで確認した。

1. **未初期化マウント（レジストリなし）**: 設定ディレクトリに `models.yml` がない状態で起動。
   - `GET /api/pshermes/dashboard/overview` → **200** `ready.state = "uninitialized"`、auth は signed-out/登録 0。
   - `POST /api/pshermes/dashboard/setup/publish` → **409** `cannot read regular configuration file`（サニタイズ済み defect 文言）。
   - `GET .../registry` → **500** サニタイズ済みエラー。推論面は存在しない。
2. **Stale（未公開 + ネイティブ書き込みとの差分）**: `models.yml` を用意し、Pi 側 native ファイルを人為的に改変して起動。
   - overview → **200** `ready.state = "stale"`、`pending = {pi,hermes,dsh: "startup-drift"}`（ドリフトホールドが全ランタイムで立ち上がり、アドミッションを拒否する設計どおり）。
   - `POST /setup/publish`（Hermes home の同一性チェックに合格するよう `HERMES_HOME` を使い捨て側に向けて起動）→ **200** `{ok:true, perRuntime:{hermes:"applied", pi:"applied-at-next-spawn", dsh:"pending-host-restart"}, hostRestartRequired:true}`。公開後、Pi のファイルが変わったため `pi: "model"` ホールドに置き換わり、Hermes（内容不変）はドリフトホールドを据え置く。
3. **Host 再起動 = dsh の世代採用**: 同じ設定で再起動。
   - overview → **200** `ready.state = "active"`、`pending = {pi:"model", hermes:"startup-drift", dsh:"none"}`。dsh の保留が採用マーカー（公開時フィンガープリント）照合で消える=「再起動して初めて採用」契約の実機確認。`setup/publish` は active マウントでは未登録 (**404**)。Setup 面は消える。
4. **Active マウントでの Apply**: `POST /api/pshermes/dashboard/apply` → **200** `{hermes:"failed", pi:"applied-at-next-spawn", dsh:"pending-host-restart"}`。Hermes は使い捨て環境に実バイナリがないため“失敗”をそのまま報告（誤って成功を返さない、誠実な応答）。Pi は次 spawn 時適用の応答どおり。
5. **初回公開のフルサイクル（2 台目の使い捨て）**: 未初期化（レジストリなし）→ 初回 `GET overview 200` → `models.yml` 追加 → publish → **200**（hostRestartRequired:true、per-runtime 3 種の応答どおり）→ 再起動 → `active`・`setup/publish 404`・`dsh hold none`。CLI なしで「起動 → Setup → 公開 → 再起動」が完結する動線が通っている。

## 実施しなかったことと理由

- **ChatGPT 実サインイン（実 OAuth）**: 実ブラウザ認証が必要で、保存先がオーナーの `.pshermes-auth` になり得るためオーナー判断を要する。単体ピン（login で登録 1 件・同サブ ject再利用・pending 登録の再利用・identity-mismatch 拒否）がスイートで green。
- **実際の推論 1 ターン**: 上記利用の `baseUrl` は到達不能ポートを指すFixture値で、資格解決（`credentials.resolve` 上書き）の実機 E2E は `guarded-startup` opt-in テスト（外部バイナリ指定時にのみ走る）とスイートの seam テストに委ねる。今回の実機確認で「ACTIVE マウントに上書きが 1 本だけ入る」系の統合ピンは index-dsh-startup で green。
- スキーマ検証（`PSHERMES_DSH_ENTRY` 依存の opt-in）も同様に実機では走らせていない。

## 副次確認（検証中に見つかった運用上の事実）

- `dsh web`（=`--profile web`）の仕様上、使い捨て検証には `DSH_HOME` を使い捨てパスに向けるだけでなく、プロファイル名を `web` にする必要がある。
- 公開前の `foreignHermesHome` 検査は env `HERMES_HOME` → 既定 `%LOCALAPPDATA%\hermes` の順で「このマシンの Hermes ho家」と比較する。使い捨て検証では `HERMES_HOME` を使い捨て側に向ければ通る（検査自体は本番で正しく機能していることを 409 で確認済み）。

- **final-review addendum (P0 fix)**: stale マウントの Apply は「公開済み構成の修復」のみを担う。初回公開は Setup 専用（`requestApply` が ownership manifest の `before === undefined` を検出して拒否、400）。
