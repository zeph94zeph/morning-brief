// LINE に載せる「お知らせ」の文面。
// 配信が遅れた理由（予備の起動で届いたとき）と、配信できなかったときの知らせ。

/** 予備の起動で配信したときに、配信文の冒頭へ載せる一言。reason はワークフローの確認段が決める */
export function lateDeliveryNotice(reason: string | undefined): string {
  switch (reason) {
    case "no_main_run":
      return (
        "※ 今朝は定時の起動がなかったため、予備の起動で配信しました。" +
        "続くときは cron-job.org の実行履歴と、起動用の GitHub の鍵（トークン）の期限を確認してください。"
      );
    case "main_run_failed":
      return "※ 今朝は定時の配信に失敗したため、予備の起動で配信しました。";
    default:
      return "";
  }
}

/** アプリに通知できず、代わりに LINE で届けたときの一言 */
export function appFailureNotice(problem: string): string {
  return `※ アプリに通知できなかったため、LINE で届けています。${problem}。`;
}

export type FailedTrigger = "app" | "routine" | "backup" | "manual";

/** 配信できなかったときに LINE へ送る知らせ */
export function failureNotice(trigger: FailedTrigger, runUrl: string): string {
  const lines = ["【モーニングブリーフ】"];
  if (trigger === "app") {
    lines.push("今朝のニュースはできましたが、アプリへの通知に失敗しました。");
    lines.push("アプリを開いて読んでください。");
  } else if (trigger === "routine") {
    lines.push("今朝の配信に失敗しました。");
    lines.push("このあと予備の起動が自動でやり直します（届くまで数時間かかることがあります）。");
  } else if (trigger === "backup") {
    lines.push("予備の起動でも配信に失敗しました。");
  } else {
    lines.push("手動で実行した配信に失敗しました。");
  }
  if (runUrl) lines.push(`失敗した実行の記録：${runUrl}`);
  return lines.join("\n");
}
