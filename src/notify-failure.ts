// 配信できなかったことを知らせる（npm run notify-failure）。アプリに送れなければ LINE に送る。
// GitHub Actions の配信ジョブが失敗したときだけ、ワークフローから呼ばれる。

import { loadNotifyConfig } from "./config.js";
import { broadcastText } from "./delivery/line.js";
import { failureNotice } from "./delivery/notices.js";
import { parsePushTargets, sendPush } from "./delivery/push.js";
import { settings } from "./settings.js";
import { UserFacingError } from "./utils/errors.js";

async function main() {
  const config = loadNotifyConfig();
  const text = failureNotice(config.FAILED_TRIGGER, config.RUN_URL);

  if (config.DRY_RUN) {
    console.info("DRY_RUN=true のため、LINE には送りません。送る文面は次のとおりです。");
    console.info(text);
    return;
  }
  const { sent, failures } = await sendPush(
    parsePushTargets(config.PUSH_TARGETS),
    { title: "モーニングブリーフ", body: text.split("\n").slice(1).join("\n"), url: config.RUN_URL },
    settings,
  );
  for (const failure of failures) console.warn(`[通知] ${failure}`);
  if (sent > 0) {
    console.info(`失敗の知らせをアプリに送りました（${sent}台）`);
    return;
  }
  if (!config.LINE_CHANNEL_ACCESS_TOKEN) {
    throw new UserFacingError("LINE_CHANNEL_ACCESS_TOKEN が未設定のため、失敗を LINE に知らせられません。");
  }
  await broadcastText(text, config.LINE_CHANNEL_ACCESS_TOKEN);
  console.info("失敗の知らせを LINE に送りました");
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
