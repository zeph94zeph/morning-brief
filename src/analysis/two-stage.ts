import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { Analysis } from "./schema.js";
import { AI_TOP_UP_PROMPT, SELECT_PROMPT, WRITE_PROMPT } from "./prompts.js";
import { buildToolAdvisorContext, retryOnTransient } from "./analyze.js";
import { detailRule } from "./claude-analyze.js";
import { fetchArticleBodies } from "../sources/article-body.js";
import { normalizeUrl, type PreviousBrief } from "../sources/previous-brief.js";
import type { Config } from "../config.js";
import type { Settings } from "../settings.js";
import type { RawTweet } from "../types.js";
import { UserFacingError } from "../utils/errors.js";
import { cleanText } from "../utils/post-optimizer.js";

/** 同じ記事が2つのカテゴリに入ったときに残す順（prompts.ts の SELECT_PROMPT のカテゴリの並びと同じ） */
const CATEGORIES = [
  "entertainment_news",
  "sports_news",
  "ai_news",
  "world_news",
  "political_economic_news",
] as const;
type Category = (typeof CATEGORIES)[number];

/** 「話題の大きい順」に並べるカテゴリ。報じた媒体の数が多いものを上にする */
const IMPACT_ORDERED: readonly Category[] = ["entertainment_news", "sports_news"];

const MAX_ARTICLES_PER_STORY = 4;
const MAX_TOOL_ARTICLES = 6;

// 件数の上限はスキーマに入れず、受け取った後に切る（1件多いだけで全体を失敗にしないため）
const PickSchema = z.object({
  headline: z.string(),
  article_ids: z.array(z.number()),
});
const SelectionSchema = z.object({
  political_economic_news: z.array(PickSchema),
  world_news: z.array(PickSchema),
  ai_news: z.array(PickSchema),
  entertainment_news: z.array(PickSchema),
  sports_news: z.array(PickSchema),
  tool_article_ids: z.array(z.number()),
});

const AiTopUpSchema = SelectionSchema.pick({ ai_news: true });

const DraftSchema = z.object({
  items: z.array(
    z.object({
      story_id: z.string(),
      title: z.string(),
      details: z.array(z.string()),
    }),
  ),
  tool_recommendations: z.array(
    z.object({
      tool: z.string(),
      verdict: z.enum(["推奨", "保留", "注視"]),
      reason: z.string(),
      article_ids: z.array(z.number()),
      category: z.enum(["watched", "discovered"]),
    }),
  ),
});

const toGeminiSchema = (schema: z.ZodTypeAny): Record<string, unknown> =>
  zodToJsonSchema(schema, { target: "openApi3", $refStrategy: "none" }) as Record<string, unknown>;
const selectionResponseSchema = toGeminiSchema(SelectionSchema);
const aiTopUpResponseSchema = toGeminiSchema(AiTopUpSchema);
const draftResponseSchema = toGeminiSchema(DraftSchema);

/** 記事一覧に番号を振ったもの。モデルには URL ではなくこの番号でやり取りさせる（URL の写し間違いを防ぐ） */
export interface Article {
  id: number;
  outlet: string;
  pick: boolean;
  /** AI 専門の媒体の記事 */
  ai: boolean;
  /** schedule.lookbackHours より前の記事。AIニュースにだけ使う */
  old: boolean;
  text: string;
  url: string;
}

/** 選ばれたニュース1件。articles は同じ出来事を報じた記事（媒体の違うものが先） */
export interface Story {
  id: string;
  category: Category;
  headline: string;
  articles: Article[];
  /** 報じた媒体の数 */
  outlets: number;
}

export interface Selection {
  stories: Story[];
  toolArticles: Article[];
}

/**
 * Gemini で2段階の分析をする。
 *   1. 選ぶ: 全記事の見出しと冒頭から、配信するニュースを選ぶ
 *   2. 読む: 選んだニュースの記事だけ、本文を取りに行く
 *   3. 書く: 本文を材料に、配信用の文章を書く
 * 先に本文を読む記事を決めていた以前の方式では、選ばれたニュースの本文をほとんど読めていなかった
 * （約300件中 4〜11件。2026-12 実測）。
 * previous（前回の配信）を渡すと、前回出典にした記事を候補から外し、同じ話題は続報だけを選ばせる。
 */
export async function analyzeInTwoStages(
  tweets: RawTweet[],
  config: Config,
  settings: Settings,
  previous?: PreviousBrief,
): Promise<Analysis> {
  const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  const numbered = numberArticles(tweets, settings);
  const articles = excludeDelivered(numbered, previous);
  if (previous) {
    console.info(
      `→ 前回の配信（${previous.generatedAt}）の ${previous.items.length}件 と重ならないように選びます` +
        `（前回出典にした記事 ${numbered.length - articles.length}件 は候補から外しました）`,
    );
  }
  const toolAdvisorContext = buildToolAdvisorContext(settings.toolAdvisor);

  console.info(`[3a/4] 記事 ${articles.length}件 の見出しから、配信するニュースを選んでいます...`);
  const selectionText = await generateJson(
    ai,
    fill(SELECT_PROMPT, {
      tool_advisor_context: toolAdvisorContext,
      previous_brief: previousBriefRule(previous),
      json_data: JSON.stringify(
        articles.map(({ id, outlet, pick, old, text }) => ({
          id,
          outlet,
          pick,
          ...(old ? { old } : {}),
          text,
        })),
        null,
        1,
      ),
    }),
    selectionResponseSchema,
    settings,
    // 選ぶ段階は予備モデルだと質が落ちるので、本命を長めに待つ
    {
      ...settings.analysis,
      switchToFallbackAfter: settings.analysis.switchToFallbackAfterWhenSelecting,
    },
  );
  const selection = await topUpAiNews(
    ai,
    buildSelection(parseJson(SelectionSchema, selectionText), articles, settings),
    articles,
    settings,
    previous,
  );
  if (selection.stories.length === 0) {
    throw new UserFacingError("Gemini が配信するニュースを1件も選びませんでした。");
  }
  console.info(
    `→ ${selection.stories.length}件 を選びました（複数の媒体が報じたもの ${
      selection.stories.filter((s) => s.outlets > 1).length
    }件）`,
  );

  console.info("[3b/4] 選んだニュースの本文を取得中...");
  const bodies = await fetchArticleBodies(bodyUrls(selection, settings), config, settings);

  console.info("[3c/4] 本文を読んで配信文を書いています...");
  const draftText = await generateJson(
    ai,
    fill(WRITE_PROMPT, {
      detail_rule: detailRule(settings),
      tool_advisor_context: toolAdvisorContext,
      json_data: JSON.stringify(writeMaterial(selection, bodies, settings), null, 1),
    }),
    draftResponseSchema,
    settings,
  );
  return assemble(selection, parseJson(DraftSchema, draftText), settings);
}

/**
 * AIニュースが決めた件数に届かないとき、AI 専門の媒体の記事だけを見せて選び足す。
 * 全記事から選ぶ段階では、ほかの分野の記事に埋もれて少なめに選ばれることがあるため。
 * 失敗しても、選べた分だけで配信を続ける。
 */
async function topUpAiNews(
  ai: GoogleGenAI,
  selection: Selection,
  articles: Article[],
  settings: Settings,
  previous?: PreviousBrief,
): Promise<Selection> {
  const target = settings.brief.itemsPerCategory.ai_news;
  const aiCount = selection.stories.filter((s) => s.category === "ai_news").length;
  const missing = target - aiCount;
  const used = new Set(selection.stories.flatMap((s) => s.articles.map((a) => a.id)));
  const candidates = articles.filter((a) => a.ai && !used.has(a.id));
  if (missing <= 0 || candidates.length === 0) return selection;

  console.info(
    `→ AIニュースが ${aiCount}件 なので、AI 専門の媒体の記事 ${candidates.length}件 からあと ${missing}件 選びます`,
  );
  try {
    const text = await generateJson(
      ai,
      fill(AI_TOP_UP_PROMPT, {
        count: String(missing),
        selected: selection.stories.map((s) => `  ・${s.headline}`).join("\n") || "  （なし）",
        previous_brief: previousBriefRule(previous),
        json_data: JSON.stringify(
          candidates.map(({ id, outlet, old, text }) => ({
            id,
            outlet,
            ...(old ? { old } : {}),
            text,
          })),
          null,
          1,
        ),
      }),
      aiTopUpResponseSchema,
      settings,
    );
    const added = pickStories(
      "ai_news",
      parseJson(AiTopUpSchema, text).ai_news,
      new Map(candidates.map((a) => [a.id, a])),
      used,
      missing,
      aiCount,
    );
    return { ...selection, stories: [...selection.stories, ...added] };
  } catch (error) {
    console.warn("[Gemini] AIニュースを選び足せませんでした。選べた分だけで続けます。", error);
    return selection;
  }
}

/**
 * プロンプトの {名前} を値で埋める。
 * 値に「$&」などが含まれていても、そのまま入るようにする（String.replace に文字列で渡すと特別扱いされる）。
 */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}

async function generateJson(
  ai: GoogleGenAI,
  prompt: string,
  responseSchema: Record<string, unknown>,
  settings: Settings,
  retry: Settings["analysis"] = settings.analysis,
): Promise<string> {
  const res = await retryOnTransient(
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: settings.analysis.temperature,
          responseMimeType: "application/json",
          responseSchema,
        },
      }),
    retry,
  );
  const finishReason = (res as { candidates?: Array<{ finishReason?: string }> })
    .candidates?.[0]?.finishReason;
  if (finishReason === "SAFETY") {
    throw new UserFacingError("Geminiのセーフティフィルタで応答がブロックされました。");
  }
  if (!res.text) {
    throw new UserFacingError("Geminiから空の応答が返りました。");
  }
  return res.text;
}

function parseJson<T extends z.ZodTypeAny>(schema: T, text: string): z.infer<T> {
  try {
    return schema.parse(JSON.parse(text)) as z.infer<T>;
  } catch (cause) {
    throw new UserFacingError("Geminiの応答をパースできませんでした。", { cause });
  }
}

/** 前回の配信で出典にした記事を、候補から外す */
export function excludeDelivered(articles: Article[], previous?: PreviousBrief): Article[] {
  if (!previous) return articles;
  return articles.filter((a) => !previous.urls.has(normalizeUrl(a.url)));
}

/** 選ぶ段階のプロンプトに入れる「前回配信したニュース」の決まり。前回の配信が無ければ何も足さない */
export function previousBriefRule(previous?: PreviousBrief): string {
  if (!previous || previous.items.length === 0) return "";
  const list = previous.items
    .map((item) => `  ・${item.title}${item.detail ? `（${item.detail}）` : ""}`)
    .join("\n");
  return (
    "- 下の「前回配信したニュース」と同じ出来事は選ばない。別の媒体の記事や言い換えた見出しでも、同じ出来事なら選ばない\n" +
    "- ただし、前回の配信より後に新しい展開（正式決定・採決・結果・新しい発表・被害の拡大など）があった場合は、続報として選んでよい。そのとき headline には新しい展開を書く\n" +
    "- 同じ会見・同じ発表・同じ試合を、別の切り口や追加の細部で伝えているだけの記事は、新しい展開ではない\n" +
    `前回配信したニュース:\n${list}\n`
  );
}

/** 記事に番号と媒体名を付ける */
export function numberArticles(tweets: RawTweet[], settings: Settings): Article[] {
  const oldBefore = Date.now() - settings.schedule.lookbackHours * 3_600_000;
  const feeds = new Map(settings.rss.feeds.map((f) => [f.name, f]));
  return tweets.map((t, i) => {
    const feed = feeds.get(t.authorId);
    return {
      id: i + 1,
      outlet: feed?.outlet ?? t.authorId,
      pick: feed?.editorPicks ?? false,
      ai: feed?.ai ?? false,
      old: new Date(t.createdAt).getTime() < oldBefore,
      text: cleanText(t.quotedText ? `${t.text}\n${t.quotedText}` : t.text),
      url: t.url,
    };
  });
}

/**
 * モデルが返した番号を記事に戻し、使えないもの（存在しない番号・すでに別のニュースで使った記事）を除く。
 * 1日以上前の記事（old）は、AIニュースにだけ使う。
 * エンタメとスポーツは、報じた媒体の数が多い順に並べ直す（同数ならモデルの順のまま）。
 */
export function buildSelection(
  raw: z.infer<typeof SelectionSchema>,
  articles: Article[],
  settings: Settings,
): Selection {
  const byId = new Map(articles.map((a) => [a.id, a]));
  const recentById = new Map(articles.filter((a) => !a.old).map((a) => [a.id, a]));
  const used = new Set<number>();
  const stories: Story[] = [];

  for (const category of CATEGORIES) {
    const picked = pickStories(
      category,
      raw[category],
      category === "ai_news" ? byId : recentById,
      used,
      settings.brief.itemsPerCategory[category],
    );
    if (IMPACT_ORDERED.includes(category)) {
      // Array.prototype.sort は安定ソートなので、媒体数が同じならモデルが付けた順が残る
      picked.sort((a, b) => b.outlets - a.outlets);
    }
    stories.push(...picked);
  }

  const toolArticles = [...new Set(raw.tool_article_ids)]
    .map((id) => recentById.get(id))
    .filter((a): a is Article => a !== undefined)
    .slice(0, MAX_TOOL_ARTICLES);

  return { stories, toolArticles };
}

/** 1カテゴリ分の選択を記事に戻す。使った記事は used に足す。offset はそのカテゴリですでに選んだ件数 */
function pickStories(
  category: Category,
  picks: Array<z.infer<typeof PickSchema>>,
  byId: Map<number, Article>,
  used: Set<number>,
  limit: number,
  offset = 0,
): Story[] {
  const picked: Story[] = [];
  for (const pick of picks) {
    if (picked.length >= limit) break;
    const found = [...new Set(pick.article_ids)]
      .map((id) => byId.get(id))
      .filter((a): a is Article => a !== undefined && !used.has(a.id))
      .slice(0, MAX_ARTICLES_PER_STORY);
    if (found.length === 0) continue;
    found.forEach((a) => used.add(a.id));
    picked.push({
      id: `${category}-${offset + picked.length + 1}`,
      category,
      headline: pick.headline,
      articles: differentOutletsFirst(found),
      outlets: new Set(found.map((a) => a.outlet)).size,
    });
  }
  return picked;
}

/** 媒体ごとに最初の1本を前に寄せる（本文を読む記事・出典に、別々の媒体が選ばれるようにする） */
function differentOutletsFirst(articles: Article[]): Article[] {
  const seen = new Set<string>();
  const first: Article[] = [];
  const rest: Article[] = [];
  for (const a of articles) {
    if (seen.has(a.outlet)) rest.push(a);
    else {
      seen.add(a.outlet);
      first.push(a);
    }
  }
  return [...first, ...rest];
}

/** 本文を取りに行く URL。ニュース1件につき bodiesPerStory 本と、AIツールの材料 */
export function bodyUrls(selection: Selection, settings: Settings): string[] {
  const perStory = settings.urlContent.bodiesPerStory;
  return [
    ...selection.stories.flatMap((s) => s.articles.slice(0, perStory).map((a) => a.url)),
    ...selection.toolArticles.map((a) => a.url),
  ];
}

function writeMaterial(
  selection: Selection,
  bodies: Map<string, string>,
  settings: Settings,
): unknown {
  const withBody = (a: Article) => {
    const body = bodies.get(a.url)?.slice(0, settings.urlContent.maxBodyChars);
    return { outlet: a.outlet, rss: a.text, ...(body ? { body } : {}) };
  };
  return {
    stories: selection.stories.map((s) => ({
      story_id: s.id,
      category: s.category,
      headline: s.headline,
      articles: s.articles.map(withBody),
    })),
    tool_articles: selection.toolArticles.map((a) => ({ id: a.id, ...withBody(a) })),
  };
}

/**
 * 書かれた文章と、選んだときの記事情報を合わせて配信用の形にする。
 * 出典（URL と媒体名）はモデルに書かせず、選んだ記事からここで付ける。
 */
export function assemble(
  selection: Selection,
  draft: z.infer<typeof DraftSchema>,
  settings: Settings,
): Analysis {
  const written = new Map(draft.items.map((item) => [item.story_id, item]));
  const analysis: Analysis = {
    political_economic_news: [],
    world_news: [],
    ai_news: [],
    entertainment_news: [],
    sports_news: [],
    tool_recommendations: [],
  };

  for (const story of selection.stories) {
    const item = written.get(story.id);
    // 出典は選ぶ段階でまとめた記事から付ける（媒体の違うものが先に並んでいる）。
    // 書き手に「どの記事を使ったか」を答えさせる方式は、同じ出来事の2社目まで外す回があり不安定だったのでやめた
    const cited = story.articles.slice(0, settings.analysis.sourcesPerItem);
    analysis[story.category].push({
      // 書き漏らしたニュースは、選んだときの見出しだけで載せる（件数を減らさない）
      title: item?.title || story.headline,
      details: (item?.details ?? []).slice(0, settings.brief.detailsPerItem),
      sources: cited.map((a) => a.url),
      source_names: [...new Set(cited.map((a) => a.outlet))],
    });
  }

  const toolUrls = new Map(selection.toolArticles.map((a) => [a.id, a.url]));
  analysis.tool_recommendations = draft.tool_recommendations
    .map(({ article_ids, ...rest }) => ({
      ...rest,
      sources: article_ids.flatMap((id) => toolUrls.get(id) ?? []),
    }))
    // 根拠の記事を示せない項目は載せない（「関連する報道なし」のような埋め草を防ぐ）
    .filter((r) => r.sources.length > 0)
    .slice(0, settings.toolAdvisor.maxRecommendations);

  return analysis;
}
