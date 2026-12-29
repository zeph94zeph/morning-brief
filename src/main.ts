// ┌──────────────────────────────────────────────────────┐
// │  読み順ガイド                                        │
// │  この main() の4ステップを上から読めば全体が分かる。  │
// │  詳しく見たくなったら各 import 先にジャンプ。          │
// │  設定を変えたい場合は src/settings.ts を開く。        │
// └──────────────────────────────────────────────────────┘

import { loadConfig, type Config } from "./config.js";
import { settings } from "./settings.js";
import { fetchHomeTimeline } from "./sources/x-timeline.js";
import { fetchRssFeeds } from "./sources/rss-feeds.js";
import { fetchUrlContents } from "./sources/url-content.js";
import { loadPreviousBrief, type PreviousBrief } from "./sources/previous-brief.js";
import { summarizeUrls } from "./analysis/url-summarizer.js";
import { analyzeWithClaude } from "./analysis/claude-analyze.js";
import { analyzeTrends } from "./analysis/analyze.js";
import { analyzeInTwoStages } from "./analysis/two-stage.js";
import { buildFallbackAnalysis } from "./analysis/fallback.js";
import { buildLineText, postToLine } from "./delivery/line.js";
import { writeArchive } from "./delivery/archive.js";
import { deliversByApp, parsePushTargets } from "./delivery/push.js";
import { lateDeliveryNotice } from "./delivery/notices.js";
import { writeReaderData } from "./delivery/reader.js";
import { UserFacingError } from "./utils/errors.js";
import type { Analysis } from "./analysis/schema.js";
import type { RawTweet } from "./types.js";

async function main() {
  const config = loadConfig();

  let tweets;
  if (config.USE_RSS) {
    console.info("[1/4] RSS フィードから記事を取得中...");
    tweets = await fetchRssFeeds(settings);
  } else {
    console.info("[1/4] X のホームタイムラインを取得中...");
    tweets = await fetchHomeTimeline(config, settings);
    console.info(`→ ツイート ${tweets.length}件 を取得`);
  }

  // 分析は Claude だけで行い、失敗したら記事ベースの簡易版を届ける（Gemini には自動で切り替えない）。
  // Gemini は代替案。src/settings.ts の claude.enabled を false にしたときだけ使う。
  // 2段階分析では、前回の配信と同じ話題を繰り返さないよう、公開中の読み上げページから前回の内容を読む。
  const previous =
    !settings.claude.enabled && settings.analysis.twoStage
      ? await loadPreviousBrief(settings)
      : undefined;
  const analysis = settings.claude.enabled
    ? await analyzeWithClaudeOrSimple(tweets, await fetchBodiesUpFront(tweets, config), config)
    : await analyzeWithGemini(tweets, config, previous);

  if (config.DRY_RUN) {
    console.info("[4/4] DRY_RUN=true のため、LINE には送らず音声も作りません。配信文は次のとおりです。");
    console.info("―".repeat(30));
    console.info(buildLineText(analysis, settings.reader.url, lateDeliveryNotice(config.LATE_REASON)));
    console.info("―".repeat(30));
    console.info("出典URL:");
    console.info(JSON.stringify(sourcesByTitle(analysis), null, 1));
    return;
  }

  const notice = lateDeliveryNotice(config.LATE_REASON);
  await writeReaderData(analysis, settings, config.GEMINI_API_KEY, previous?.recentAi, notice);
  await writeArchive(analysis, settings);

  // アプリの通知は、ページの公開が終わってから送る（src/notify-app.ts。ワークフローが呼ぶ）
  if (deliversByApp(parsePushTargets(config.PUSH_TARGETS), settings)) {
    console.info("[4/4] アプリの通知で届けるため、LINE には送りません。");
  } else {
    console.info("[4/4] LINE へ投稿中...");
    await postToLine(analysis, config, settings.reader.url, notice);
  }

  console.info("すべての処理が完了しました");
}

/** 分析の前に、決まった数の記事の本文を取っておく（Claude と、以前の方式の Gemini 用） */
async function fetchBodiesUpFront(
  tweets: RawTweet[],
  config: Config,
): Promise<Map<string, string>> {
  console.info("[2/4] URL本文を Jina Reader で取得中...");
  const urlContents = await fetchUrlContents(tweets, config, settings);
  console.info(`→ 本文取得済みURL: ${urlContents.size}件`);
  return urlContents;
}

function sourcesByTitle(analysis: Analysis): Record<string, string[]> {
  const items = [
    ...analysis.world_news,
    ...analysis.political_economic_news,
    ...analysis.ai_news,
    ...analysis.entertainment_news,
    ...analysis.sports_news,
  ];
  return Object.fromEntries(items.map((item) => [item.title, item.sources]));
}

async function analyzeWithClaudeOrSimple(
  tweets: RawTweet[],
  urlContents: Map<string, string>,
  config: Config,
): Promise<Analysis> {
  try {
    if (!config.ANTHROPIC_API_KEY) {
      throw new UserFacingError(
        "ANTHROPIC_API_KEY が未設定です。GitHub Secrets に登録するか、" +
          "Gemini で分析する場合は src/settings.ts の claude.enabled を false にしてください。",
      );
    }
    return await analyzeWithClaude(
      tweets,
      urlContents,
      config.ANTHROPIC_API_KEY,
      settings,
    );
  } catch (error: unknown) {
    console.warn("[Claude] 分析に失敗したため、RSS記事ベースの簡易版を配信します。");
    console.warn("[Claude] fallback reason:", error);
    return buildFallbackAnalysis(
      tweets.map((t) => ({
        ...t,
        enrichedText: t.quotedText ? `${t.text}\n${t.quotedText}` : t.text,
      })),
      "本日は Claude の分析に失敗したため、記事の見出しだけの簡易版です。" +
        "続く場合は Anthropic のクレジット残高を確認してください。",
    );
  }
}

/** 代替案。settings.claude.enabled=false のときだけ使う */
async function analyzeWithGemini(
  tweets: RawTweet[],
  config: Config,
  previous?: PreviousBrief,
): Promise<Analysis> {
  console.info("[3/4] settings.claude.enabled=false のため Gemini（代替案）で分析します");
  if (!config.GEMINI_API_KEY) {
    throw new UserFacingError(
      "Gemini で分析する設定（claude.enabled=false）ですが、GEMINI_API_KEY が未設定です。",
    );
  }

  if (settings.analysis.twoStage) {
    try {
      return await analyzeInTwoStages(tweets, config, settings, previous);
    } catch (error: unknown) {
      console.warn("[Gemini] 2段階の分析に失敗しました:", error);
      // 混雑（503 / 429）で力尽きたときは、同じ Gemini でやり直しても時間を使うだけなので簡易版にする。
      // それ以外（応答の形が崩れたなど）は、以前の方式でもう一度だけ試す。
      const status = (error as { status?: number }).status;
      if (status === 503 || status === 429) {
        return buildFallbackAnalysis(
          tweets.map((t) => ({
            ...t,
            enrichedText: t.quotedText ? `${t.text}\n${t.quotedText}` : t.text,
          })),
          "本日は Gemini が混雑していて分析できなかったため、記事の見出しだけの簡易版です。",
        );
      }
      console.warn("[Gemini] 以前の方式（全記事を一度に渡す）で分析し直します。");
    }
  }

  const urlContents = await fetchBodiesUpFront(tweets, config);
  const enrichedTweets = await summarizeUrls(
    tweets,
    urlContents,
    config,
    settings,
  );
  return analyzeTrends(enrichedTweets, config, settings).catch(
    (error: unknown) => {
      console.warn(
        "[Gemini] 分析に失敗したため、RSS記事ベースの簡易版を配信します。",
      );
      console.warn("[Gemini] fallback reason:", error);
      return buildFallbackAnalysis(
        enrichedTweets,
        "本日は Gemini の分析に失敗したため、記事の見出しだけの簡易版です。",
      );
    },
  );
}

main().catch((error: unknown) => {
  if (error instanceof UserFacingError) {
    console.error(`\n[USER-FACING] ${error.message}`);
    console.error("対処法の詳細は docs/troubleshooting.md を参照してください。");
    if (error.cause) {
      console.error("[DETAIL]", error.cause);
    }
  } else {
    console.error("\n[INTERNAL] Unexpected error:", error);
  }
  process.exit(1);
});
