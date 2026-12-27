import type { Analysis } from "./schema.js";
import type { EnrichedTweet } from "../types.js";
import { settings } from "../settings.js";

const AI_SOURCE_PATTERNS = [
  /ai/i,
  /techcrunch/i,
  /decoder/i,
  /publickey/i,
  /mit/i,
  /openai/i,
  /google/i,
  /hugging\s*face/i,
  / IT$/,
];

const WORLD_SOURCE_PATTERNS = [/bbc/i, /cnn/i, /jiji/i, /国際/];

const ENTERTAINMENT_SOURCE_PATTERNS = [/エンタメ/, /芸能/];

// 「日刊スポーツ 芸能」はエンタメに入れたいので、エンタメより後に判定する
const SPORTS_SOURCE_PATTERNS = [/スポーツ/, /sports/i];

const DEFAULT_NOTICE =
  "AI分析に失敗したため、RSS記事を新着順で簡易配信しています。";

/** AI 分析が使えないときの簡易版。notice は先頭の項目に入れる「なぜ簡易版か」の説明 */
export function buildFallbackAnalysis(
  tweets: EnrichedTweet[],
  notice: string = DEFAULT_NOTICE,
): Analysis {
  const analysis: Analysis = {
    political_economic_news: [],
    world_news: [],
    ai_news: [],
    entertainment_news: [],
    sports_news: [],
    tool_recommendations: [],
  };

  for (const tweet of tweets) {
    const bucket = selectBucket(tweet.authorId);
    if (analysis[bucket].length >= settings.brief.itemsPerCategory[bucket]) continue;

    const { title, detail } = splitTitleAndDetail(tweet.enrichedText);
    analysis[bucket].push({
      title,
      details: [detail],
      sources: [tweet.url],
      source_names: [tweet.authorId],
    });
  }

  addFallbackNotice(analysis, notice);
  return analysis;
}

function selectBucket(
  sourceName: string,
): keyof Pick<
  Analysis,
  "political_economic_news" | "world_news" | "ai_news" | "entertainment_news" | "sports_news"
> {
  if (ENTERTAINMENT_SOURCE_PATTERNS.some((pattern) => pattern.test(sourceName))) {
    return "entertainment_news";
  }
  if (SPORTS_SOURCE_PATTERNS.some((pattern) => pattern.test(sourceName))) {
    return "sports_news";
  }
  if (AI_SOURCE_PATTERNS.some((pattern) => pattern.test(sourceName))) {
    return "ai_news";
  }
  if (WORLD_SOURCE_PATTERNS.some((pattern) => pattern.test(sourceName))) {
    return "world_news";
  }
  return "political_economic_news";
}

function splitTitleAndDetail(text: string): { title: string; detail: string } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const title = lines[0] ?? "RSSニュース";
  const detail = lines.slice(1).join(" ").slice(0, 180);

  return {
    title: title.slice(0, 120),
    detail: detail || DEFAULT_NOTICE,
  };
}

function addFallbackNotice(analysis: Analysis, notice: string): void {
  const buckets = [
    analysis.political_economic_news,
    analysis.world_news,
    analysis.ai_news,
    analysis.entertainment_news,
    analysis.sports_news,
  ];
  const firstBucket = buckets.find((bucket) => bucket.length > 0);
  const firstItem = firstBucket?.[0];
  if (!firstItem) {
    analysis.ai_news.push({
      title: "AI分析に失敗したため簡易版を配信できませんでした",
      details: [notice],
      sources: [],
      source_names: [],
    });
    return;
  }

  firstItem.details = [notice, ...firstItem.details].slice(0, 2);
}
