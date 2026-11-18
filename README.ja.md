<div align="center">

# <img src=".github/assets/pshermes-header.svg" alt="pshermes" width="520">

**dsh、Pi、HermesをいつものWebUIで**

ハーネスを切り替えても、同じ入力欄とセッション一覧を使えます。

[English](README.md) · 日本語

[インストール](#インストール) · [設定と起動](#設定と起動) · [できることと制限](#できることと制限)

</div>

pshermesはdsh WebUIからHermesやPiも使えるようにするプラグインです。
サイドバーでハーネスを選び、モデルを決めれば、そのままチャットを始められます。

会話の処理と履歴の保存は、それぞれのハーネスが受け持ちます。
モデルやプロバイダの設定はひとまとめにでき、ChatGPTも一度のログインで3つのハーネスから使えます。

## インストール

すでに使っているdsh WebUIに、2つのプラグインを追加します。
先に次の環境を用意してください。

- Node.js：22.x系の22.19以降、または24以降。
- dsh WebUI：インストール済みのプロファイル。
- Hermes：セットアップ済みで、`hermes serve`を実行できること。
- Pi：インストーラーがバージョンを管理する構成で、1.4.0以降。
  設定形式とRPCの互換性も起動前や接続時に確認するため、バージョン番号だけで動作が決まるわけではありません。

[Windowsでの導入記録（英語）](docs/verification/2026-11-12-ordinary-install.md)では、npmでインストールしたdsh `0.2.2-rc.1`を使っています。

このリポジトリのルートで、まず配布用のパッケージを作ります。

```sh
npm pack ./packages/pshermes-session ./packages/pshermes-hermes-adapter
```

続いて、できあがった2つのファイルをdshのプロファイルにインストールします。
以下はPowerShellで`web`プロファイルを使う例です。

```powershell
$pshermesDshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pshermesProfile = Join-Path $pshermesDshHome "profiles/web"
npm install --prefix "$pshermesProfile" ./pshermes-session-0.0.1.tgz ./pshermes-hermes-adapter-0.0.1.tgz
```

プロファイルの`package.json`を開き、`dsh.profile.bundles`の末尾に`@pshermes/session`、`@pshermes/hermes-adapter`の順で追加してください。
もともとある項目は残します。
`session`を先に読み込む必要があり、アダプタだけでは起動できません。
初回の公開には、対象プロファイルの`cordis.patch.yml`に有効な`pshermes-hermes-adapter`行が必要です
（[プラグイン行の取り付け](docs/install.md#2-mount-the-plugin-rows)を参照。
bundleへの追加だけではこの行は作られません）。

## 設定と起動

使うモデルとログイン情報は、Gitの管理対象外に置く専用のフォルダにまとめます。
保存先の既定値はWindowsでは`%LOCALAPPDATA%\pshermes\config`です。
アダプタの設定で`modelRegistryDir`を指定すれば、別の場所にもできます。

```powershell
$env:PSHERMES_MODEL_CONFIG_DIR = Join-Path $env:LOCALAPPDATA "pshermes/config"
```

あとは普段どおりdshを起動します。この例は`web`プロファイルです。

```powershell
dsh web --profile web
```

WebUIのサイドバーの`pshermes`パネルは、まだ何も公開されていないとき**Setup**タブを表示します。
設定もログインも、以後はダッシュボード上で行います。

1. **使うモデルを登録します。**
   上で指定したフォルダに、[テンプレート](docs/examples/central-models.yml)を参考に`models.yml`を用意してください。
   プロバイダのURL、モデルID、対応機能、各ハーネスの設定先を実際の環境に合わせて記入します。
   `defaults.dsh`、`defaults.pi`、`defaults.hermes`には、それぞれで使える既定モデルを指定します。
   APIキーは同じフォルダの`.env`に保存し、`models.yml`からキーの名前で参照します。
   テンプレートの例示用URLはそのまま使えないので、忘れずに置き換えてください。
   （ダッシュボードのProvidersタブやModelsタブで、プロバイダ・モデル・既定値を編集することもできます。）
2. **ChatGPTを使う場合は、一度ログインします。**
   `models.yml`のプロバイダ`openai`に`auth: chatgpt`、`api: openai-responses`、`baseUrl: https://api.openai.com/v1`を設定してください。
   このプロバイダには`apiKeyEnv`を指定しません。
   Setupタブ（またはOverview）の**Sign in**からブラウザ認証を済ませます。
   初回サインインで、pshermesはちょうど1つのregistrationを作成します。
   APIキーだけを使う場合は、この手順を飛ばせます。
3. **設定を生成して公開します。**
   Setupタブの**「設定を生成して適用」**を押してください。
   pshermesはネイティブのスキーマに対して計画を検証し、各ハーネスのファイルを書き込み、ハーネスごとの保留ホールドを発行します。
4. **Hostを再起動して、各ランタイムを適用します。**
   dshは起動時に限って公開された Generation を採用するため、公開後は`dsh web`を再起動してください。
   再起動後はSetupタブは消え、通常のOverview・Providers・Models・Runtimesタブになります。
   PiとHermesは、それぞれのランタイムが設定を取り込むまで保留ホールドが残ります。
   **Runtimes**タブで**Apply**を押すと、Hermesは再起動し、Piは次の起動で適用されます。
   各ホールドは、該当ランタイムへの反映が確認できた時点で消えます。
   その後の設定変更も、同じRuntimesタブのApplyで反映します。
5. **会話を始めます。**
   dshが表示したアドレスを開き、サイドバーのメニューから「Hermes」「Pi」「DeepSeek Harness」を選んでください。
   あとは入力欄でモデルを選び、メッセージを送れます。

使うハーネスはこのメニューで決まります。
両方で使えるモデルでも、Hermesを選べばHermes、Piを選べばPiで会話します。
通常の「New session」から作るのはdshの会話です。

## 会話中の操作

応答が流れてくる様子や思考過程、ツールの出力は、いつものチャット画面で確認できます。
途中で止めたくなったら「Stop」を使います。
ハーネスのコマンドを実行しているときも停止できます。

HermesとPiでは、設定したモデルと、そのモデルが対応する推論強度を選べます。
別のモデルを選ぶと新しい会話になり、推論強度だけを変えるなら今の会話を続けられます。
dshのモデル選択はdsh標準の動作です。

履歴を開き直すと、元のハーネスで同じ会話に戻ります。
入力欄からスキルや各ハーネスのコマンドも呼び出せます。
Piの対応する質問には同じ入力欄で回答でき、直接のファイル書き込みや編集については、記録された変更を確認できます。

## 設定の保存先

普段編集するのは、使うモデルを書く`models.yml`と、APIキーを保存する`.env`です。
ログイン情報はダッシュボードのサインインで保存されます。

| ファイルや設定 | 役割 |
| --- | --- |
| `PSHERMES_MODEL_CONFIG_DIR` | プラグインが使う設定フォルダ。アダプタの`modelRegistryDir`でも指定できます。 |
| `models.yml` | プロバイダ、モデル、推論強度、各ハーネスの既定モデル。使わせないハーネスはモデルの`exclude`で指定します。 |
| `.env` | `apiKeyEnv`で参照するAPIキー。Gitの管理対象外に置きます。 |
| `.pshermes-auth/` | ダッシュボードのサインインで保存したChatGPTのログイン情報。 |

アカウントの状態はOverviewで確認できます。トークンそのものは表示されません。
ローカルのログイン情報を削除する場合も、Overviewからログアウトします。

設定を変えたときは、対象のハーネスを停止してから**RuntimesタブのApply**で反映してください。
確認や反映だけをする専用CLIはもうありません。
`models.yml`で参照する管理APIキーは、dshが起動時に採用した世代からプラグイン自身が解決するため、起動時のシェル環境に設定する必要はありません
（中央に追加した新しいキーは、次回の公開とHost再起動後から有効になります。dsh自身の資格情報設定に保存した値は、その間優先されます）。
同じ設定フォルダを使って、複数のpshermesを同時に起動することはできません。

<details>
<summary>Hermesの設定との関係</summary>

Hermesはもともとのホームディレクトリを使います。
ChatGPTのトークンは、Hermes標準の`key_cmd`を通じて取得します。

pshermesの既定モデルにChatGPTを選んでも、Hermes本来の既定モデルは変わりません。
APIキーを使うモデルを選んだ場合は、Hermesの設定にも既定モデルを反映します。
pshermesから始めた各会話では、その会話で選んだモデルを使います。

</details>

## できることと制限

現在はローカル環境向けのプレビューです。
Windowsでは導入から実際の応答まで確認した記録がありますが、他のOSでは同じ一連の動作を確認していません。

- コンテキスト、使用量、添付ファイル、ツールの詳細表示は、ハーネスによって対応範囲が異なります。
  権限管理も各ハーネスの設定に従います。Piのターミナル専用UIは再現していません。
- ハーネス間での履歴移行と、HermesからPiやdshへのタスク委譲はまだ使えません。
  結果が分からなくなった処理を、自動で再送することもありません。
- 別途導入する[会話削除プラグイン](packages/pshermes-session-deletion/README.md)には、Piの会話を完全に削除する機能があります。
  削除条件を満たすpshermesのPiの会話では、アーカイブすると履歴と記録された変更も削除されます。
  このプラグインは、上の2パッケージには含まれません。

以前の設計文書や検証記録には、当時の仕様も残っています。
現在はハーネスを直接選ぶ方式で、`pshermes`モードや`modelRoutes`は使いません。
経緯は[ハーネス選択についての設計メモ（英語）](docs/adr/0142-the-harness-is-chosen-explicitly.md)を参照してください。

## ライセンス

[MIT](LICENSE)
