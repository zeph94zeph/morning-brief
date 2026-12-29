import webpush from "web-push";
import { z } from "zod";
import type { Analysis } from "../analysis/schema.js";
import type { Settings } from "../settings.js";

/**
 * 通知を受け取る端末1台分。アプリの「設定」画面が作り、GitHub Secrets の PUSH_TARGETS に入れる。
 * 送信に使う鍵（vapid）も端末側で作るので、登録はこの1行を貼り付けるだけで済む。
 */
const PushTargetSchema = z.object({
  endpoint: z.string().url().startsWith("https://"),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
  vapid: z.object({ publicKey: z.string().min(1), privateKey: z.string().min(1) }),
});
export type PushTarget = z.infer<typeof PushTargetSchema>;

export interface PushMessage {
  title: string;
  body: string;
  url: string;
}

export interface PushResult {
  sent: number;
  /** 送れなかった理由（端末ごと）。登録内容は秘密なので入れない */
  failures: string[];
}

/** PUSH_TARGETS（1行に1台）を読む。読めない行は、中身を出さずに警告して飛ばす */
export function parsePushTargets(raw: string | undefined): PushTarget[] {
  const targets: PushTarget[] = [];
  for (const [i, line] of (raw ?? "").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      targets.push(PushTargetSchema.parse(JSON.parse(line)));
    } catch {
      console.warn(
        `[通知] PUSH_TARGETS の ${i + 1}行目を読めません。アプリの「設定」でコピーし直して貼り付けてください。`,
      );
    }
  }
  return targets;
}

/**
 * LINE への通常の配信をやめて、アプリの通知で届けるか。
 * 端末が1台も登録されていなければ、今までどおり LINE で届ける。
 */
export function deliversByApp(targets: PushTarget[], settings: Settings): boolean {
  return targets.length > 0 && settings.delivery.line === "fallback";
}

export async function sendPush(
  targets: PushTarget[],
  message: PushMessage,
  settings: Settings,
): Promise<PushResult> {
  const { ttlHours, timeoutMs, contact } = settings.delivery.push;
  const failures: string[] = [];
  await Promise.all(
    targets.map(async ({ vapid, ...subscription }, i) => {
      try {
        await webpush.sendNotification(subscription, JSON.stringify(message), {
          vapidDetails: { subject: contact, ...vapid },
          TTL: ttlHours * 3600,
          urgency: "high",
          timeout: timeoutMs,
        });
      } catch (error) {
        // エラーの中には端末の宛先が入っているので、そのままログに出さない
        const status = (error as { statusCode?: number }).statusCode;
        failures.push(`${i + 1}台目: ${describeFailure(status)}`);
      }
    }),
  );
  return { sent: targets.length - failures.length, failures };
}

function describeFailure(status: number | undefined): string {
  if (status === 404 || status === 410) {
    return `端末の登録が切れています（HTTP ${status}）。アプリの「設定」で登録し直してください`;
  }
  return status ? `HTTP ${status}` : "通信エラー";
}

/** 朝の通知の文面。開かなくても主な話題が分かるように、各分野の1件目を並べる */
export function briefMessage(
  analysis: Analysis,
  notice: string,
  url: string,
  now = new Date(),
): PushMessage {
  const date = now.toLocaleDateString("ja-JP", {
    month: "numeric", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo",
  });
  const heads = [analysis.world_news, analysis.political_economic_news, analysis.ai_news]
    .flatMap((items) => (items[0] ? [`・${items[0].title}`] : []));
  return {
    title: `モーニングブリーフ ${date}`,
    body: [...(notice ? [notice] : []), ...heads].join("\n"),
    url,
  };
}
