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

このリポジトリのルートで、Local Providerと2つのプラグインをパッケージにします。

```sh
npm pack ./packages/pshermes ./packages/pshermes-session ./packages/pshermes-hermes-adapter
```

続いて、できあがった3つのファイルをdshのプロファイルにインストールします。
以下はPowerShellで`web`プロファイルを使う例です。

```powershell
$pshermesDshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pshermesProfile = Join-Path $pshermesDshHome "profiles/web"
npm install --prefix "$pshermesProfile" ./pshermes-provider-0.0.1.tgz ./pshermes-session-0.0.1.tgz ./pshermes-hermes-adapter-0.0.1.tgz
```

プロファイルの`package.json`を開き、`dsh.profile.bundles`の末尾に`@pshermes/session`、`@pshermes/hermes-adapter`の順で追加してください。
もともとある項目は残します。
`session`を先に読み込む必要があり、アダプタだけでは起動できません。
初回の公開には、対象プロファイルの`cordis.patch.yml`に有効な`pshermes-hermes-adapter`行が必要です
（[プラグイン行の取り付け](docs/install.md#2-mount-the-plugin-rows)を参照。
bundleへの追加だけではこの行は作られません）。

## 設定と起動

1. [導入ガイド（英語）](docs/install.md#3-configure-the-local-provider)に沿ってLocal Providerを設定し、起動します。Local Providerは接続先からモデル一覧を取得します。各ハーネスの既定モデルを指定すれば、ローカル接続の設定では `models: {}` のまま使えます。
2. 作業したいフォルダでdshを起動します。以下は `web` プロファイルの例です。

   ```powershell
   dsh web --profile web
   ```

3. dshが表示したアドレスを開き、サイドバーで「pshermes」を選びます。ChatGPTを使う場合は「Sign in」からブラウザでログインしてください。初回はSetupで「設定を生成して適用」を押し、画面の案内に従って `dsh web` を再起動します。後から設定ファイルを変更した場合は、実行中の応答が終わってから、Overviewに表示される「適用」を押してください。
4. サイドバーで「Pi」「Hermes」「DeepSeek Harness」のいずれかを選び、入力欄でモデルを選んでメッセージを送ります。「New session」からはdshの会話を始められます。

## 会話中の操作

応答やツールの出力はチャット画面に順次表示されます。「Stop」を押すと、応答や実行中のコマンドを止められます。履歴を開き直すと、元のハーネスで同じ会話を続けられます。

PiとHermesでは、応答が終わった後にモデルを選び直して、そのまま同じ履歴で会話を続けられます。前の処理の結果が不明な場合は、先にその状態を解消してください。Hermesで高額なモデルを選ぶと確認を求められることがあります。推論強度は、選んだモデルで利用できるものから選べます。

入力欄からスキルや各ハーネスのコマンドを呼び出せます。Gitの作業ツリー内では、Piが変更したファイルもdshの差分表示で確認できます。

## 設定の保存先

設定はGitの管理対象外のフォルダにまとめます。保存先はアダプタの `modelRegistryDir` または環境変数 `PSHERMES_MODEL_CONFIG_DIR` で指定できます。同じ設定フォルダを使えるのは、同時に1つのpshermesだけです。

| ファイル | 内容 |
| --- | --- |
| `models.yml` | Local ProviderのURL、各ハーネスの既定モデルと設定先。必要に応じてモデルの対応機能も指定できます。 |
| `provider.yml` | Local Providerが使うポートと上流プロバイダへの接続設定。 |
| `.env` | ローカル接続用のキーなど、`models.yml` から参照するキー。 |
| `.pshermes-auth/` | ChatGPTのログイン情報。アカウントの状態確認とログアウトはダッシュボードから行えます。 |

各ハーネスは共通のキーでLocal Providerに接続します。上流プロバイダの認証とChatGPTのトークン更新はLocal Providerが担当します。

## できることと制限

現在はローカル環境向けのプレビューです。
Windowsでは導入から実際の応答まで確認した記録がありますが、他のOSでは同じ一連の動作を確認していません。

- コンテキスト、使用量、添付ファイル、ツールの詳細表示は、ハーネスによって対応範囲が異なります。
  権限管理も各ハーネスの設定に従います。Piのターミナル専用UIは再現していません。
- ハーネス間での履歴移行と、HermesからPiやdshへのタスク委譲はまだ使えません。
  結果が分からなくなった処理を、自動で再送することもありません。
- アーカイブはdsh本来の動作で、一覧から外れるだけで成果物はディスクに残ります。
  製品の中に「完全削除」はありません。Piの履歴を消す場合は手動で削除してください。

動作を確認した環境やハーネスごとの制限は[検証記録（英語）](docs/STATUS.md)にまとめています。

## ライセンス

[MIT](LICENSE)
