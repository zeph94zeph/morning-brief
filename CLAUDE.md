# AIニュース（Morning Brief）

RSSフィード（既定）またはXのホームタイムラインから24時間以内のニュースを収集し、
Claude が記事本文を読みウェブ検索で裏付けを取って分析し、スマホのアプリ（ホーム画面に追加するウェブページ）に届ける自動配信ツール。
通知を受け取る端末（シークレット `PUSH_TARGETS`）が登録されていればアプリに通知し、LINE には送らない。
登録が無い・1台にも送れない・ページを公開できない日だけ LINE で全文を届ける（`delivery.line`。詳しくは `docs/app.md`）。
分析は Claude だけで行い、失敗した日は記事ベースの簡易版を配信する（Gemini には自動で切り替えない）。
Gemini は代替案で、`src/settings.ts` の `claude.enabled` を `false` にしたときだけ使う。
**2026-11-20 に Claude の無料クレジットが切れるため、現在は `claude.enabled=false`（Gemini で運用中）。**
毎朝 05:10 JST に外部の時刻サービス（cron-job.org）が GitHub Actions（`.github/workflows/daily-news.yml`）を
手動実行（`source=routine`）で起動し、05:30 までに届く（設定手順は `docs/schedule.md`）。
GitHub の schedule は 2〜18時間遅れるため 05:30 より後の時刻で予備として残し、日本時間の当日分が配信済みなら何もしない
（日付をまたいで 00:00〜05:29 に始まった予備も何もしない）。
Gemini が混雑（503）で2回続けて失敗したら、待たずに予備モデル（`analysis.fallbackModel`）に切り替える。
Gemini の分析は2段階（`analysis.twoStage`）。全記事の見出しから配信するニュースを選び、選んだ記事だけ本文を読んで書く。
複数の媒体が報じた話題を優先し、出典は別々の媒体から2つまで付ける（媒体名は `rss.feeds` の `outlet`）。
ニュースを選ぶ段階だけは、予備モデルだと質が落ちるので本命を3回まで待つ。
件数は `brief.itemsPerCategory`（世界・日本・AI は3件、エンタメ・スポーツは2件）。
AI 専門の媒体（`rss.feeds` の `ai: true`）だけ `schedule.aiLookbackHours`（72時間）前までの記事を集め、
AIニュースが件数に届かない日は、その媒体の記事だけからもう一度選び足す（週末・年末は新着が少ないため）。
さかのぼる分、配信済みの AIニュースは `brief.json` の `recentAi` で数日分引き継いで、繰り返さないようにする。
前回の配信（公開中の読み上げページの `brief.json`）と同じ話題は繰り返さない。前回出典にした記事は候補から外し、
同じ話題は新しい展開があるときだけ選ばせる（設定は `previousBrief`）。
配信できずに終わったら、ワークフローの `notify-failure` ジョブが失敗の知らせを送る（アプリに。送れなければ LINE に）。
予備の起動で配信したときは、配信文の冒頭に理由（定時の起動がなかった／失敗した）を一言載せる。
GitHub は公開リポジトリが60日間更新されないと定時実行つきのワークフローを無効にするので、
`keepalive` ジョブが動くたびに「有効」にし直している（消さないこと）。
Claude の定時タスクからの起動は、起動の操作が権限チェックで拒否され 2026-12-01 から動かなくなったのでやめた。

## プロジェクト構造

```
src/
├── main.ts              # エントリポイント（最初にここを読む）
├── check-feeds.ts       # RSS フィードの健康診断（配信しない）
├── app-config.ts        # アプリの設定 config.json だけを書き出す（Publish App ワークフロー用）
├── notify-app.ts        # ページの公開後にアプリへ通知する。送れなければ LINE で届ける（ワークフローが呼ぶ）
├── notify-failure.ts    # 配信できなかったことを知らせる（ワークフローが失敗時に呼ぶ）
├── settings.ts          # 受講生が触る全設定（TS定数）
├── config.ts            # 環境変数の zod 検証
├── types.ts             # 共通型定義
├── sources/
│   ├── rss-feeds.ts     # RSS/Atom 並列取得（USE_RSS=true のとき使う既定ルート）
│   ├── x-timeline.ts    # X API タイムライン取得 + モックルート分岐
│   ├── article-body.ts  # 選んだ記事の本文を取る（サイトから直接 → だめなら Jina Reader）。Gemini 2段階用
│   ├── previous-brief.ts # 前回の配信を読む（同じ話題を繰り返さないため）。Gemini 2段階用
│   └── url-content.ts   # 分析の前に決まった数の本文を Jina Reader で取る（Claude と、以前の方式の Gemini 用）
├── analysis/
│   ├── claude-analyze.ts # 本命。Claude が本文を読み検索で裏取り → JSON に整形（2段階）
│   ├── two-stage.ts     # Gemini（claude.enabled=false）: 見出しで選ぶ → 本文を読む → 書く。いま動いているのはこれ
│   ├── url-summarizer.ts # 以前の方式の Gemini（analysis.twoStage=false か、2段階が失敗したとき）: 各URL要約
│   ├── analyze.ts       # 同上: 全記事を一度に渡してトレンド分析 + ツールアドバイザー。リトライ処理もここ
│   ├── fallback.ts      # AI 分析が失敗したときの記事ベース簡易分析
│   ├── schema.ts        # zod スキーマ（SSoT）
│   └── prompts.ts       # プロンプト（Gemini 2段階用2つ + 以前の方式用2つ + Claude 用2つ）
├── delivery/
│   ├── push.ts          # アプリの通知（Web Push）。端末の登録 PUSH_TARGETS の読み取りと送信
│   ├── archive.ts       # アプリの「過去」用 archive.json（公開中のものに今日の分を足す）
│   ├── line.ts          # LINE Messaging API broadcast（端末の登録が無い日・通知に失敗した日の届け先）
│   ├── notices.ts       # お知らせの文面（予備で配信した理由・失敗の知らせ）
│   ├── audio-marks.ts   # 各ニュースが音声の何秒から始まるかを求める（ニュースを押すとそこから再生するため）
│   ├── reader.ts        # アプリ用の site/brief.json と brief.mp3（Gemini 音声合成）を書き出す
│   └── slack.ts         # 旧Slack配信。現在どこからも呼ばれていない
└── utils/
    ├── chunk.ts         # 配列チャンク分割
    ├── errors.ts        # UserFacingError + assertSlackOk
    └── post-optimizer.ts # URL抽出・t.co展開・テキスト整形
```

アプリの画面（`web/`。`index.html`・`app.js`・`app.css`・通知と圏外表示の `sw.js`）は、ワークフローが `site/` の
`brief.json`・`archive.json` と一緒に GitHub Pages（https://zeph94zeph.github.io/morning-brief/）へ公開する。
アプリの「今日」の右上に出すリンクは `src/settings.ts` の `reader.links`（`config.json` にして渡す）。
`web/` や `src/settings.ts` を変えたときは `Publish App` ワークフローが、公開中のニュースを引き継いですぐ公開する（通知は送らない）。
保存した記事と通知の登録内容は、端末の中だけに置く。要約は Gemini の音声合成で `brief.mp3` にし、
ページは普通の音声として再生する（画面を消しても止まらない・ロック画面で操作できる）。
ニュースを押すと、`brief.json` の `marks`（各ニュースの開始秒）を使ってそこから再生する。
音声づくりに失敗した日は、端末内蔵の読み上げ機能で代用する（こちらは画面を消すと止まる）。
配信文の長さは `src/settings.ts` の `brief`、使うモデルは `claude.model` で変える。

## 実行方法

```bash
USE_RSS=true npm start         # 通常実行（GitHub Actions と同じルート）
DRY_RUN=true USE_RSS=true npm start # 試運転（LINE に送らず音声も作らず、配信文をログに出す）
USE_SAMPLE_DATA=true npm start # モックルート（X API / RSS 不要）
npm start                      # X API ルート（X_* のシークレットが要る）
npm run check-feeds            # RSS フィードの健康診断（LINE 配信なし・APIキー不要）
npm run notify-app             # アプリに通知（ワークフロー用。PUSH_TEST=true でテスト通知だけ送る）
DRY_RUN=true npm run notify-failure # 失敗の知らせの文面を確認（LINE に送らない）
npm test                       # vitest
npm run typecheck              # tsc --noEmit
```

分析まわり（`src/analysis/`・`src/sources/`・`src/settings.ts`）を変えて `claude/**` ブランチに push すると、
`Preview Brief` ワークフロー（`.github/workflows/preview.yml`）が試運転を走らせる。配信文は実行ログで確認できる。
Actions の画面から手動でも実行できる。本番のワークフローを手動で走らせると LINE に二重に届くので、確認は試運転で行う。

## 読む順番

1. `src/main.ts` — 4ステップの全体像
2. `src/sources/rss-feeds.ts` — ソース元（X ルートを見たいときは `x-timeline.ts`）
3. `src/analysis/two-stage.ts` — 処理（いま動いている Gemini の2段階分析。Claude は `claude-analyze.ts`）
4. `src/notify-app.ts` と `src/delivery/push.ts` — 届ける先（予備は `src/delivery/line.ts`）
5. `src/settings.ts` — 設定を変えたいとき

## GitHub Secrets

ワークフローは `USE_RSS=true` で走るため、X 系のシークレットは現在使っていない。

| シークレット名 | 用途 |
|---|---|
| `JINA_API_KEY` | Jina Reader。**401（失効）・402（無料枠切れ）のときは鍵なしで引き直すので、本文取得は止まらない**。2段階分析では本文の大半を媒体のサイトから直接取るので、出番は少ない |
| `ANTHROPIC_API_KEY` | Claude（分析）。**未設定・失敗時はその日だけ記事の見出しだけの簡易版になる** |
| `GEMINI_API_KEY` | Gemini（代替案。`claude.enabled=false` のときだけ使う。それ以外は未設定でもよい） |
| `PUSH_TARGETS` | アプリの通知を受け取る端末。アプリの「設定」でコピーした登録コード（1行に1台。2台目は `PUSH_TARGETS_2` でもよい）。**未設定なら LINE で届ける** |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Messaging API のチャネルアクセストークン |
| `LINE_USER_ID` | 配信先ユーザーID（`LINE_USER_ID_2` は任意） |

X API ルート（`USE_RSS=false` かつ `USE_SAMPLE_DATA=false`）に戻す場合のみ、
`X_CONSUMER_KEY` / `X_CONSUMER_SECRET` / `X_ACCESS_TOKEN` / `X_ACCESS_TOKEN_SECRET` が追加で要る。

## 禁止事項

- 端末の登録コード（`PUSH_TARGETS` の中身）をログ・リポジトリ・チャットに出さない
- curl で直接 LINE API / X API を叩かない
- `src/settings.ts` 以外のファイルで設定値をハードコードしない
- 受講生に見せたいエラー文言は `UserFacingError` の `message` に入れる（`main.ts` が `[USER-FACING]` プレフィックス付きで出力する）。`throw new Error(...)` だけだと `[INTERNAL]` 扱いになり、受講生が混乱する
