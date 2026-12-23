import { GoogleGenAI } from "@google/genai";
import {
  AnalysisSchema,
  analysisResponseSchema,
  type Analysis,
} from "./schema.js";
import { TREND_ANALYSIS_PROMPT } from "./prompts.js";
import type { Config } from "../config.js";
import type { Settings, ToolAdvisorSettings } from "../settings.js";
import type { EnrichedTweet } from "../types.js";
import { UserFacingError } from "../utils/errors.js";
import { cleanText } from "../utils/post-optimizer.js";
import { detailRule } from "./claude-analyze.js";

export async function analyzeTrends(
  tweets: EnrichedTweet[],
  config: Config,
  settings: Settings,
): Promise<Analysis> {
  console.info("[3b/4] タイムライン全体を Gemini Pro で分析中...");
  const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });

  const tweetsForPrompt = Object.entries(groupByAuthor(tweets)).map(
    ([author, items]) => ({
      author,
      posts: items.map((t) => ({
        text: cleanText(t.enrichedText),
        url: t.url,
      })),
    }),
  );

  const toolAdvisorContext = buildToolAdvisorContext(settings.toolAdvisor);
  const prompt = TREND_ANALYSIS_PROMPT
    .replace("{json_data}", JSON.stringify(tweetsForPrompt, null, 2))
    .replace("{tool_advisor_context}", toolAdvisorContext)
    .replace("{detail_rule}", detailRule(settings));

  const res = await retryOnTransient(
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: settings.analysis.temperature,
          responseMimeType: "application/json",
          responseSchema: analysisResponseSchema as Record<string, unknown>,
        },
      }),
    settings.analysis,
  );

  const candidate = (res as { candidates?: Array<{ finishReason?: string }> })
    .candidates?.[0];

  if (candidate?.finishReason === "SAFETY") {
    throw new UserFacingError(
      "Geminiのセーフティフィルタで分析結果がブロックされました。ツイート内容を減らして再実行してください。",
    );
  }

  const text = res.text;
  if (!text) {
    throw new UserFacingError("Geminiから空の応答が返りました。");
  }

  try {
    const analysis = AnalysisSchema.parse(JSON.parse(text));
    // 件数の上限はプロンプトでも伝えているが、守られないことがあるのでここでも切る
    analysis.tool_recommendations = analysis.tool_recommendations.slice(
      0,
      settings.toolAdvisor.maxRecommendations,
    );
    return analysis;
  } catch (cause) {
    throw new UserFacingError(
      "Geminiの応答をパースできませんでした。再実行してみてください。",
      { cause },
    );
  }
}

/**
 * 503 / 429 など一時的エラーは maxGeminiAttempts 回まで試す。
 * 混雑（503）はモデルごとに起きるので、本命が switchToFallbackAfter 回続けて失敗したら
 * 待たずに予備モデル（fallbackModel）を試し、以降は本命と予備を交互に使う。
 * 予備モデルが一時的エラー以外で失敗したら（モデル名が無効など）、予備は使うのをやめて本命だけで続ける。
 */
export async function retryOnTransient<T>(
  fn: (model: string) => Promise<T>,
  opts: Settings["analysis"],
): Promise<T> {
  const retryableStatuses = new Set([429, 503]);
  const { maxGeminiAttempts: maxAttempts, geminiRetryDelayMs: retryDelayMs } = opts;
  let fallback = opts.fallbackModel || undefined;
  let primaryFailures = 0;
  let lastWasFallback = false;
  let waits = 0;
  // 本命が続けて失敗していて、直前が予備でなければ、次は予備の番
  const fallbackIsNext = (): boolean =>
    fallback !== undefined &&
    primaryFailures >= opts.switchToFallbackAfter &&
    !lastWasFallback;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const useFallback: boolean = fallbackIsNext();
    const model: string = useFallback && fallback ? fallback : opts.trendAnalysisModel;
    try {
      return await fn(model);
    } catch (err) {
      const status = (err as { status?: number }).status;
      const transient = retryableStatuses.has(status ?? 0);
      if (useFallback && !transient) {
        console.warn(
          `[Gemini] 予備モデル ${model} が使えません（${status ?? "エラー"}）。以降は ${opts.trendAnalysisModel} だけで続けます。`,
        );
        fallback = undefined;
      } else if (!transient) {
        throw err;
      }
      if (attempt >= maxAttempts) throw err;

      lastWasFallback = useFallback;
      if (!useFallback) primaryFailures++;

      // 次に予備モデルを試せるなら待たない（別モデルなので混雑の影響を受けにくい）
      if (fallbackIsNext()) {
        console.warn(
          `[Gemini] ${model} が ${status} エラー。予備モデル ${fallback} に切り替えます (${attempt}/${maxAttempts})...`,
        );
        continue;
      }
      const waitMs = ++waits * retryDelayMs;
      console.warn(
        `[Gemini] ${model} が ${status ?? "エラー"}。${waitMs / 1000}秒後にリトライ (${attempt}/${maxAttempts})...`,
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw new Error("unreachable");
}

export function buildToolAdvisorContext(advisor: ToolAdvisorSettings): string {
  if (!advisor.enabled) {
    return "AIツール判断は無効。tool_recommendations は空配列 [] にすること。";
  }
  return [
    `固定ウォッチ対象: ${advisor.watchedTools.join(", ")}`,
    `発見枠: ${advisor.discovery.enabled ? advisor.discovery.description : "無効"}`,
    `最大件数: ${advisor.maxRecommendations}件`,
    `ユーザー用途: ${advisor.userProfile.primaryUseCases.join(", ")}`,
    `制約: ${advisor.userProfile.constraints.join(", ")}`,
  ].join("\n");
}

function groupByAuthor(
  tweets: EnrichedTweet[],
): Record<string, EnrichedTweet[]> {
  const groups: Record<string, EnrichedTweet[]> = {};
  for (const tweet of tweets) {
    const key = tweet.authorId || "unknown";
    (groups[key] ??= []).push(tweet);
  }
  return groups;
}
