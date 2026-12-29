# 毎朝 05:30 に届けるための起動設定

## しくみ

```
cron-job.org（05:10 JST）
  └─ GitHub API で daily-news.yml を起動（source=routine）
       └─ GitHub Actions：記事集め → 分析 → 音声 → アプリの通知（未登録なら LINE 配信）（ふだん3〜6分・混雑時は最大10分）→ 05:30 までに届く

GitHub の schedule（05:47 / 06:17 JST 指定。実際は数時間遅れる）
  └─ 予備。当日分が配信済みなら何もしない。日付をまたいで 00:00〜05:29 に始まったときも何もしない
```

GitHub の `schedule` は時刻どおりに動きません。2026-12 の実測では 03:07 JST 指定のものが
16〜18時台に始まりました（GitHub は混雑時に schedule を遅らせたり飛ばしたりする）。
そのため、時刻どおりに動く外部サービスから「手動実行」を呼ぶ形にしています。
手動実行（workflow_dispatch）は数秒で始まります。

## 設定手順（一度だけ・約10分）

### 1. GitHub で起動専用の鍵（トークン）を作る

1. 次のリンクを開く（名前・期限なし・権限が入力済みの状態で、鍵を作る画面が開く）
   <https://github.com/settings/personal-access-tokens/new?name=morning-brief-cron&description=Start+the+Morning+Brief+workflow+from+cron-job.org&expires_in=none&actions=write>
   - リンクを使わない場合: GitHub 右上のアイコン → **Settings** → 左下 **Developer settings**
     → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**
2. 入力する内容（リンクから開いた場合は、Repository access だけ選べばよい。ほかは確認するだけ）
   - Token name: `morning-brief-cron`
   - Expiration: **No expiration**（期限なし）。期限を付けると、切れた日から定時の起動が止まり、作り直しが要る
   - Repository access: **Only select repositories** → `zeph94zeph/morning-brief` だけ
   - Permissions → Repository permissions → **Actions: Read and write**（ほかは触らない）
3. **Generate token** を押し、表示された `github_pat_...` をコピーする（この画面でしか見られない）

この鍵でできるのは、このリポジトリのワークフローを起動・閲覧することだけです。
コードの書き換えやシークレットの読み出しはできません。
できることが狭いので、期限なしにしています（GitHub は一般には期限を付けることを勧めています）。
期限なしでも、1年間まったく使われないと GitHub が自動で無効にしますが、毎朝使うので当てはまりません。

### 2. cron-job.org で毎朝の起動を作る

1. https://cron-job.org で無料アカウントを作り、ログイン
2. **CREATE CRONJOB**
   - Title: `Morning Brief`
   - URL: `https://api.github.com/repos/zeph94zeph/morning-brief/actions/workflows/daily-news.yml/dispatches`
   - Execution schedule: **Custom** → 毎日 `5` 時 `10` 分
   - Time zone: **Asia/Tokyo**（既定が UTC のことがあるので必ず確認）
3. **ADVANCED** タブ
   - Request method: **POST**
   - Headers（4つ）
     - `Authorization`: `Bearer github_pat_...`（手順1でコピーした鍵）
     - `Accept`: `application/vnd.github+json`
     - `X-GitHub-Api-Version`: `2022-11-28`
     - `Content-Type`: `application/json`
   - Request body:
     ```json
     {"ref":"main","inputs":{"source":"routine"}}
     ```
4. Notifications で「実行に失敗したとき」のメール通知をオンにする
5. 保存したら **TEST RUN** を押す
   - 結果が **204**（または 200）なら成功。GitHub の Actions タブに `workflow_dispatch` の実行が出る
   - その日がすでに配信済みなら、実行は「当日分は配信済み」でスキップされ LINE には送られない（テストしても二重配信にならない）
   - 401 → 鍵が違う／期限切れ。403 → 鍵の権限に Actions: Read and write が無い。404 → URL の綴りか、鍵の対象リポジトリが違う

## 時刻を変えたいとき

cron-job.org の時刻だけを変えます（例：06:00 に届けたい → 05:40 に起動）。
実行はふだん 3〜6分ですが、Gemini が混雑した朝は待ち直しで 9分近くかかった日があります（2026-12-19 は 05:22 起動で 05:30:34 着）。
届けたい時刻の 20分前に起動すると間に合います。
`daily-news.yml` の予備の schedule は、届けたい時刻より後にしておきます
（前にすると、予備が早く動いた日に早い時刻に届き、主役の起動は「配信済み」で空振りします）。

## 放っておいても止まらないようにしてあること

- **起動用の鍵**: 期限なしで作る（上の手順1）。期限つきで作った鍵だけは、期限が来たら作り直しが要る
- **GitHub による自動停止**: GitHub は、公開リポジトリが 60日間更新されないと、定時実行のあるワークフローを無効にする
  （無効になると cron-job.org からの起動も受け付けない）。`daily-news.yml` の `keepalive` ジョブが、
  動くたびにワークフローを「有効」にし直して、この期限を延ばしている
- 自動では防げないもの: Gemini のモデルの提供終了（`src/settings.ts` のモデル名を変える）、
  RSS フィードの URL 変更（`npm run check-feeds` で確認）、cron-job.org や LINE 側の仕様変更

## 異常に気づくための知らせ

何もしなくても、次の知らせが届きます（アプリの通知を登録していればアプリに、していなければ LINE に）。

| 届く文面 | 意味 | すること |
|---|---|---|
| 配信文の冒頭に「※ 今朝は定時の起動がなかったため、予備の起動で配信しました」 | cron-job.org からの起動が来なかった。**起動用の鍵の期限切れ**か、cron-job.org 側の停止 | cron-job.org の実行履歴を見る。401 なら下の「鍵を作り直す」へ |
| 「今朝のニュースはできましたが、アプリへの通知に失敗しました」 | 通知の処理が途中で落ちた | アプリを開いて読む。続くなら Actions の notify-app のログを見る |
| 配信文の冒頭に「※ 今朝は定時の配信に失敗したため、予備の起動で配信しました」 | 定時の起動は来たが、配信の途中で失敗した | 1回だけなら様子見。続くなら Actions のログを見る |
| 「【モーニングブリーフ】今朝の配信に失敗しました」 | 配信できずに終わった。予備の起動が自動でやり直す（数時間かかることがある） | 文面にある実行の記録を開き、失敗した段を見る（`docs/troubleshooting.md`） |

LINE の鍵（`LINE_CHANNEL_ACCESS_TOKEN`）そのものが無効なときは、この知らせも送れません。
その場合は cron-job.org や GitHub からのメールで気づくことになります。

### 鍵を作り直す（期限が切れたとき・期限なしに変えたいとき）

鍵を期限つきで作っていた場合、期限が来ると定時の起動が止まり、上の「定時の起動がなかった」が毎日届くようになります
（切れる約1週間前に GitHub からメールも届きます）。鍵の更新は GitHub にログインした本人にしかできず、自動ではできません。
期限なし（No expiration）で作り直せば、以後この作業は要りません。

1. 「設定手順 1」と同じ手順で新しい鍵を作る（古い鍵は GitHub の同じ画面で **Regenerate token** を押してもよい。Expiration は **No expiration** を選ぶ）
2. cron-job.org のジョブを開き、Headers の `Authorization` を `Bearer 新しい鍵` に書き換えて保存する
3. **TEST RUN** で 204 が返ることを確かめる

## 届かなかった日の確認

1. GitHub の Actions タブで、その日の朝 05:10 ごろに `workflow_dispatch` の実行があるか
   - 無い → cron-job.org の実行履歴を見る（401/403 なら鍵の期限切れや権限）
   - ある → その実行のログで失敗した段を見る（`docs/troubleshooting.md`）
2. 予備の schedule が昼〜夕方に届けているはず。急ぐときは Actions タブの **Run workflow** で手動実行する（source は `manual` のままでよい）
