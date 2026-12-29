// アプリに朝の通知を送る（npm run notify-app）。
// ページの公開が終わったあとに、ワークフローから呼ばれる（先に送ると、開いても前日の内容が出てしまう）。
// 1台にも送れなかったとき・ページを公開できなかったときは、代わりに LINE で全文を届ける。

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Analysis } from "./analysis/schema.js";
import { loadNotifyConfig } from "./config.js";
import { postToLine } from "./delivery/line.js";
import { appFailureNotice } from "./delivery/notices.js";
import { briefMessage, deliversByApp, parsePushTargets, sendPush } from "./delivery/push.js";
import { settings } from "./settings.js";
import { UserFacingError } from "./utils/errors.js";

async function main() {
  const config = loadNotifyConfig();
  const targets = parsePushTargets(config.PUSH_TARGETS);

  if (config.PUSH_TEST) {
    const { sent, failures } = await sendPush(
      targets,
      { title: "モーニングブリーフ", body: "通知のテストです。届いていれば設定は完了です。", url: settings.reader.url },
      settings,
    );
    console.info(`テスト通知: ${sent}/${targets.length}台 に送りました`);
    if (sent < targets.length || targets.length === 0) {
      throw new UserFacingError(
        targets.length === 0
          ? "通知を受け取る端末が登録されていません（GitHub Secrets の PUSH_TARGETS）。"
          : `通知を送れない端末がありました。${failures.join(" / ")}`,
      );
    }
    return;
  }

  if (targets.length === 0) {
    console.info("通知を受け取る端末が登録されていないため、何もしません（LINE で配信済みです）。");
    return;
  }

  const brief = JSON.parse(
    await readFile(join(settings.reader.outputDir, "brief.json"), "utf8"),
  ) as { analysis: Analysis; notice?: string };
  const notice = brief.notice ?? "";

  let problem = "";
  if (config.PUBLISHED) {
    const { sent, failures } = await sendPush(
      targets,
      briefMessage(brief.analysis, notice, settings.reader.url),
      settings,
    );
    console.info(`アプリの通知: ${sent}/${targets.length}台 に送りました`);
    for (const failure of failures) console.warn(`[通知] ${failure}`);
    if (sent === 0) problem = failures.join(" / ");
  } else {
    problem = "アプリのページを更新できませんでした";
  }
  if (!problem || !deliversByApp(targets, settings)) return;

  if (!config.LINE_CHANNEL_ACCESS_TOKEN) {
    throw new UserFacingError("アプリに通知できず、LINE_CHANNEL_ACCESS_TOKEN も未設定のため配信できません。");
  }
  await postToLine(
    brief.analysis,
    { LINE_CHANNEL_ACCESS_TOKEN: config.LINE_CHANNEL_ACCESS_TOKEN },
    settings.reader.url,
    [appFailureNotice(problem), notice].filter(Boolean).join("\n"),
  );
}

main().catch((error: unknown) => {
  if (error instanceof UserFacingError) {
    console.error(`\n[USER-FACING] ${error.message}`);
    if (error.cause) console.error("[DETAIL]", error.cause);
  } else {
    console.error("\n[INTERNAL] Unexpected error:", error);
  }
  process.exit(1);
});
