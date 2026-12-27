import { z } from "zod";
import type { Settings } from "../settings.js";

/** 配信済みの AIニュース1件 */
export interface DeliveredAiItem {
  deliveredAt: string;
  title: string;
  detail: string;
  sources: string[];
}

/** 前回の配信で扱ったニュース。同じ話題を翌朝も繰り返さないために使う */
export interface PreviousBrief {
  /** 前回の配信を作った時刻（ISO 8601） */
  generatedAt: string;
  items: Array<{ title: string; detail: string }>;
  /** 前回の配信で出典にした記事の URL */
  urls: Set<string>;
  /**
   * ここ数日に配信した AIニュース（前回の分を含む）。AI の記事は aiLookbackHours 前までさかのぼって選ぶので、
   * 前回より前に配信したものも覚えておく。items と urls にも入っている
   */
  recentAi: DeliveredAiItem[];
}

// 読み上げページ用の brief.json（src/delivery/reader.ts が書き出す）のうち、ここで使う部分だけ
const ItemSchema = z.object({
  title: z.string(),
  details: z.array(z.string()).default([]),
  sources: z.array(z.string()).default([]),
});
const BriefFileSchema = z.object({
  generatedAt: z.string(),
  recentAi: z
    .array(
      z.object({
        deliveredAt: z.string(),
        title: z.string(),
        detail: z.string(),
        sources: z.array(z.string()),
      }),
    )
    .default([]),
  analysis: z.object({
    political_economic_news: z.array(ItemSchema).default([]),
    world_news: z.array(ItemSchema).default([]),
    ai_news: z.array(ItemSchema).default([]),
    entertainment_news: z.array(ItemSchema).default([]),
    sports_news: z.array(ItemSchema).default([]),
  }),
});

/** 記事 URL を比べるときの形。以前の配信には & が &amp; のまま残っているものがある */
export function normalizeUrl(url: string): string {
  return url.replace(/&amp;/g, "&").trim();
}

/**
 * 公開中の読み上げページから、前回の配信内容を読み込む。
 * 読めない・古すぎる・新しすぎる（同じ朝のやり直し）ときは undefined を返し、配信は止めない。
 */
export async function loadPreviousBrief(
  settings: Settings,
  now = new Date(),
): Promise<PreviousBrief | undefined> {
  const { enabled, minAgeHours, maxAgeHours, timeoutMs } = settings.previousBrief;
  if (!enabled || !settings.reader.url) return undefined;

  try {
    const res = await fetch(new URL("brief.json", settings.reader.url), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.warn(`[前回の配信] 読み込めませんでした（HTTP ${res.status}）。重複の確認はせずに続けます。`);
      return undefined;
    }
    const file = BriefFileSchema.parse(await res.json());

    const ageHours = (now.getTime() - new Date(file.generatedAt).getTime()) / 3_600_000;
    if (!(ageHours >= minAgeHours && ageHours <= maxAgeHours)) {
      console.info(
        `[前回の配信] ${file.generatedAt} のもの（${ageHours.toFixed(1)}時間前）は対象外です` +
          `（${minAgeHours}〜${maxAgeHours}時間前のものだけ使います）。`,
      );
      return undefined;
    }

    const all = Object.values(file.analysis).flat();
    // 配信した時点で最大 aiLookbackHours 前までの記事が残るので、その間は覚えておく
    const keepAfter = now.getTime() - settings.schedule.aiLookbackHours * 3_600_000;
    const olderAi = file.recentAi.filter((i) => new Date(i.deliveredAt).getTime() >= keepAfter);
    return {
      generatedAt: file.generatedAt,
      items: [
        ...all.map((item) => ({ title: item.title, detail: item.details[0] ?? "" })),
        ...olderAi.map(({ title, detail }) => ({ title, detail })),
      ],
      urls: new Set([...all, ...olderAi].flatMap((item) => item.sources.map(normalizeUrl))),
      recentAi: [
        ...file.analysis.ai_news.map((item) => ({
          deliveredAt: file.generatedAt,
          title: item.title,
          detail: item.details[0] ?? "",
          sources: item.sources,
        })),
        ...olderAi,
      ],
    };
  } catch (error) {
    console.warn("[前回の配信] 読み込めませんでした。重複の確認はせずに続けます。", error);
    return undefined;
  }
}
