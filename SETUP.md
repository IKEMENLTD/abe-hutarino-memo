# ふたりの メモ — セットアップ手順

お母さんと息子さんで共有する、TODOリスト＋予定カレンダーアプリです。
予定を入れると Google カレンダーにも自動で入り、相手にメール招待が届きます。

**構成**
- フロント (`index.html`) : Cloudflare Pages などの静的ホスティング、Google Sign-In で本人確認
- バックエンド (`Code.gs`) : Google Apps Script Web App、データは Google スプレッドシート
- 通知 : Gmail 送信 + Google カレンダー招待

所要時間: 約 20 分（Google アカウント / Cloudflare または Netlify アカウントが必要）

---

## ファイル構成

```
あべさん紹介/
├── Code.gs           GAS バックエンド
├── index.html        画面（静的ホスティングに置く）
├── appsscript.json   GAS マニフェスト（OAuth スコープ宣言）
├── favicon.svg       ファビコン
├── _headers          Cloudflare Pages 用 COOP/COEP ヘッダ
└── SETUP.md          この手順書
```

---

## 機能一覧

| タブ / 場面 | できること |
|---|---|
| よてい (予定) | 日時つきでイベント登録、Google カレンダーへ自動追加、相手へメール招待 |
| リスト (タスク) | TODO/買い物メモ、チェック、取り消し(3秒以内)、「みたよ」バッジ、完了分一括削除 |
| せってい | PIN 変更、オーナー変更、パートナーメール変更 |
| オンボーディング | 初回のみ PIN 設定 → 息子さんメール入力 → 完了 |

データは同じスプレッドシート内の 3 シートに分かれて入ります: `tasks` / `events` / `settings`

---

## セットアップ

### 1. スプレッドシート作成

1. ブラウザで <https://sheets.new> を開く
2. 左上のファイル名を「ふたりのメモ」に変更

### 2. Apps Script を開く

1. メニュー「拡張機能」→「Apps Script」
2. 新しいタブでエディタが開く
3. プロジェクト名を「ふたりのメモ」に変更

### 3. コードを貼り付け

**Code.gs**
1. 既存 `Code.gs` を全削除
2. このフォルダの `Code.gs` を全コピー＆ペースト
3. `OWNER_EMAIL_FALLBACK` の値をお母さんの Gmail アドレスに差し替える
4. 保存（Ctrl+S）

> `OWNER_EMAIL_FALLBACK` は公開 Web App で `Session.getEffectiveUser()` が空文字を返す場合の緊急用オーナー識別です。UI の「せってい」から後で変更できます。

**appsscript.json**
1. 左メニュー「プロジェクトの設定」（歯車）
2. 「エディタで『appsscript.json』マニフェスト ファイルを表示する」にチェック
3. 左のファイル一覧に `appsscript.json` が現れる
4. 中身を全削除してこのフォルダの `appsscript.json` を全コピー＆ペースト
5. 保存

> `oauthScopes` に `calendar` / `script.send_mail` / `userinfo.email` / `spreadsheets.currentonly` / `script.scriptapp` が入っていることを確認してください。

### 4. GAS Web App をデプロイ

1. 右上「デプロイ」→「新しいデプロイ」
2. 左上の歯車→「ウェブアプリ」
3. 設定:
   - 説明: `v1`
   - 次のユーザーとして実行: **自分**（= お母さん）
   - アクセスできるユーザー: **全員**
4. 「デプロイ」→ 初回は権限承認
   - 「詳細」→「（プロジェクト名）に移動（安全ではないページ）」→「許可」
5. **ウェブアプリの URL** をコピー（後で `index.html` に貼る）

### 5. Google Sign-In クライアント ID の準備

`index.html` の 609 行目あたりにある `data-client_id="..."` は Google Cloud Console で発行された OAuth 2.0 クライアント ID です。**現状はサンプル値が入っている**ので、本番運用する前に自分の Google Cloud プロジェクトで発行した ID に差し替えてください。

1. <https://console.cloud.google.com/apis/credentials> を開く
2. 「認証情報を作成」→「OAuth クライアント ID」→「ウェブアプリケーション」
3. 承認済み JavaScript 生成元に、次項で用意する静的ホスティングの URL（例: `https://abe-memo.pages.dev`）を登録
4. 発行された Client ID を `index.html` の `data-client_id` に貼る

### 6. フロント (`index.html`) のデプロイ

フロントは GAS Web App から直接配信するのではなく、静的ホスティングに置きます（COOP/COEP ヘッダ設定が必要なため）。

**`index.html` の API エンドポイント設定**
- `index.html` の中で GAS Web App URL を参照している箇所を、手順 4 でコピーした URL に置き換えます（`api(...)` の fetch 先）

**A. Cloudflare Pages を使う場合（推奨）**
1. このフォルダ（`Code.gs` / `appsscript.json` / `SETUP.md` を除いた `index.html` / `favicon.svg` / `_headers`）を GitHub に push
2. Cloudflare Pages の「Create a project」→ GitHub 連携 → このリポジトリを選択
3. Build command: なし / Build output directory: `/` で OK
4. デプロイ完了後、発行された URL（例: `https://abe-hutarino-memo.pages.dev`）を手順 5 の OAuth に登録

**B. Netlify を使う場合**
1. `_headers` ファイルはそのまま Netlify でも有効
2. 「Sites」→「Add new site」→「Deploy manually」で `index.html` / `favicon.svg` / `_headers` をドラッグ
3. 発行された URL を手順 5 の OAuth に登録

### 7. お母さんと息子さんに URL を送る

- **お母さん** : 手順 6 で発行された静的ホスティングの URL を LINE などで送る
- **息子さん** : 同じ URL を送る（モード分岐はなし。ログインした Google アカウントで判別）
- ブラウザで「ホーム画面に追加」推奨

### 8. 初回オンボーディング（お母さん側）

1. URL を開いて Google アカウントでサインイン
2. オンボーディング 4 ステップ:
   - ようこそ画面
   - **PIN（4桁）** を決める
   - 息子さんの **Gmail アドレス** を入力
   - じゅんび OK
3. 以降、「せってい」から PIN / オーナー / パートナーメールを変更可能（PIN 認証あり）

### 9. 息子さん側

- 同じ URL にアクセス → Google サインイン
- お母さんが手順 8 で入力した Gmail と一致していれば自動で許可
- 一致していなければ「unauthorized」エラー → お母さん側の「せってい」で正しいメールに直す

---

## 使い方

| やること | やり方 |
|---|---|
| **予定**を入れる | 「よてい」タブ → なに／いつ（きょう/あした/あさって/べつのひ）／なんじ を選ぶ → 登録 |
| 予定の確認 | お母さん・息子さんの両方の Google カレンダーに自動でイベント追加、Gmail にも招待メール |
| 予定の編集 / 削除 | 一覧からタップ → 編集 or 削除。相手にも変更 / キャンセルメールが飛ぶ |
| 予定の完了 | チェックで完了扱い（カレンダーは残る） |
| **タスク**を追加 | 「リスト」タブ → 入力欄に書いて Enter |
| チェック | 左の○をタップ。3 秒以内にもう一度タップで取り消し |
| 「みたよ」 | お母さんが右下「みたよ！を おくる」をタップ → 息子さんに「みたよ」バッジ＋通知メール |
| 完了分を消す | 「おわったぶんを けす」で一括削除 |
| 最新に更新 | 15 秒ごとに自動更新、画面再読込でも即時反映 |

---

## コードを修正したいとき

**バックエンド（Code.gs）**
1. GAS エディタで編集 → 保存
2. 右上「デプロイ」→「デプロイを管理」
3. 鉛筆アイコン→「バージョン」を「新しいバージョン」→「デプロイ」
4. **URL は変わりません**（既存ブックマーク・ピン留めがそのまま使える）

> 「新しいデプロイ」を作り直すと URL が変わります。必ず既存デプロイの更新で。

**フロント（index.html）**
- GitHub に push すれば Cloudflare Pages / Netlify が自動再デプロイ

---

## データの場所

| シート名 | 列 | 用途 |
|---|---|---|
| `tasks` | id / text / done / seen / createdAt | TODO・買い物リスト |
| `events` | id / text / scheduledAt / createdBy / seen / done / createdAt / updatedAt / deletedAt / notifyStatus / calendarEventId | 予定 |
| `settings` | key / value | `ownerEmail` / `partnerEmail` / `pinHash` |

アプリが壊れても、スプレッドシートを直接編集して復旧できます。

---

## 制限と注意

- **認証は Google Sign-In + オーナー/パートナーメール照合**。設定されたメール以外はアクセス不可
- **PIN** は「せってい」変更時のガード。SHA-256 ハッシュでスプレッドシートに保存（ソルト: `kyou-no-list`）
- **Google Apps Script の無料枠**: 1日あたり実行時間 90 分・メール送信 100 通 → 家族 2 人の利用では余裕
- **カレンダー招待**はオーナーの Google カレンダーで作成され、パートナーにゲストとして招待
- 個人情報（病歴・住所等）は書き込まない

---

## トラブル

**「unauthorized」と出る**
- ログインした Google アカウントが、`settings` シートの `ownerEmail` / `partnerEmail` と一致していない
- お母さん側で「せってい」→ 正しいメールに修正

**Google サインインボタンが出ない**
- `index.html` の `data-client_id` がサンプルのまま → 手順 5 で自分の Client ID を発行して差し替え
- OAuth の「承認済み JavaScript 生成元」に今の URL が登録されているか確認
- `_headers` の COOP 設定が効いているか（Cloudflare Pages / Netlify のヘッダで確認）

**予定登録しても Google カレンダーに入らない**
- `appsscript.json` の `oauthScopes` に `https://www.googleapis.com/auth/calendar` があるか確認
- GAS エディタで `debugCreateTestCalendarEvent()` を手動実行 → ログにエラーが出るか確認
- 足りない権限があるとデプロイしなおしで再承認が必要

**招待メールが届かない**
- `appsscript.json` に `script.send_mail` スコープがあるか
- GAS エディタで `debugScopes()` 実行 → `MailApp OK` が出るか
- Gmail の迷惑メールフォルダも確認

**URL が変わってしまった**
- 「デプロイを管理」から以前のデプロイを確認。新しいデプロイではなく**既存デプロイのバージョン新規作成**で更新するのが正解

---

## デバッグ用関数（Code.gs 末尾）

GAS エディタから直接実行できる診断関数:

- `debugScopes()` — Calendar / Mail / Session 各 API が実行可能か確認
- `debugSendTestEmail()` — `settings.partnerEmail` 宛に実際に 1 通テストメールを送信（bcc: owner）。**メールが届かないときはまずこれを実行**
- `debugCreateTestCalendarEvent()` — カレンダーにテストイベント作成 → 即削除（招待は送らない）

ログは GAS エディタの「実行数」→ 該当行→「ログを表示」で確認。

---

## 通知ステータス（notifyStatus）の見方

予定の各行には通知結果バッジが表示されます。形式は `cal:ok|ng mail:sent|skipped_no_partner|quota_exceeded|failed:*` の 2 次元。

| バッジ表示 | 意味 | 対処 |
|---|---|---|
| ✓ むすこさんに カレンダー と メール で とどきました | 両方 OK | なし |
| カレンダー のみ。むすこさんの メール が みせってい です | partnerEmail 未設定 | せってい から登録 |
| カレンダー OK。メールは きょうの 上限 で 送れません | 100通/日クォータ | 翌日再送 or 「もう いちど おくる」 |
| カレンダー OK。メール しっぱい | MailApp 例外 | GAS の承認ダイアログ確認。`debugScopes()` 実行 |
| メール のみ とどきました (カレンダー しっぱい) | Calendar 例外 | `debugCreateTestCalendarEvent()` 確認 |
| おしらせ できませんでした | 両方失敗 | `debugSendTestEmail()` + `debugScopes()` 両方実行 |

オーナー（お母さん）のみ、警告バッジの下に「もう いちど おくる」ボタンが出ます。
