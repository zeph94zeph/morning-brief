import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Config } from "../config.js";
import { settings as baseSettings, type Settings } from "../settings.js";
import type { RawTweet } from "../types.js";

const { mockGenerateContent, mockFetchBodies } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockFetchBodies: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: mockGenerateContent };
  },
}));
vi.mock("../sources/article-body.js", () => ({ fetchArticleBodies: mockFetchBodies }));

const {
  analyzeInTwoStages,
  assemble,
  bodyUrls,
  buildSelection,
  excludeDelivered,
  numberArticles,
  previousBriefRule,
} = await import("./two-stage.js");

const config: Config = {
  JINA_API_KEY: "test",
  GEMINI_API_KEY: "test",
  LINE_CHANNEL_ACCESS_TOKEN: "test-token",
  LINE_USER_ID: "U123",
  USE_SAMPLE_DATA: true,
  DRY_RUN: false,
  USE_RSS: false,
};

const settings: Settings = {
  ...baseSettings,
  rss: {
    feeds: [
      { name: "NHK 政治", url: "https://example.com/nhk1", outlet: "NHK" },
      { name: "NHK 国際", url: "https://example.com/nhk2", outlet: "NHK" },
      { name: "Yahoo!ニュース エンタメ", url: "https://example.com/y", outlet: "Yahoo!ニュース", editorPicks: true },
      { name: "日刊スポーツ 芸能", url: "https://example.com/n", outlet: "日刊スポーツ" },
      { name: "時事通信", url: "https://example.com/j" },
      { name: "AI専門A", url: "https://example.com/ai1", ai: true },
      { name: "AI専門B", url: "https://example.com/ai2", ai: true },
    ],
  },
  analysis: { ...baseSettings.analysis, maxGeminiAttempts: 1, sourcesPerItem: 2 },
  urlContent: { ...baseSettings.urlContent, bodiesPerStory: 2, maxBodyChars: 10 },
  brief: { itemsPerCategory: { world_news: 3, political_economic_news: 3, ai_news: 3, entertainment_news: 2, sports_news: 2 }, detailsPerItem: 1, charsPerDetail: 100 },
  toolAdvisor: { ...baseSettings.toolAdvisor, maxRecommendations: 2 },
};

const tweet = (authorId: string, n: number, hoursAgo = 1): RawTweet => ({
  authorId,
  text: `記事${n}の見出し\n記事${n}の冒頭`,
  createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  url: `https://example.com/a/${n}`,
});

// id は並び順どおり 1〜8
const tweets: RawTweet[] = [
  tweet("NHK 政治", 1),
  tweet("時事通信", 2),
  tweet("NHK 国際", 3),
  tweet("Yahoo!ニュース エンタメ", 4),
  tweet("日刊スポーツ 芸能", 5),
  tweet("Yahoo!ニュース エンタメ", 6),
  tweet("NHK 政治", 7),
  tweet("日刊スポーツ 芸能", 8),
];
const articles = numberArticles(tweets, settings);

const emptySelection = {
  political_economic_news: [],
  world_news: [],
  ai_news: [],
  entertainment_news: [],
  sports_news: [],
  tool_article_ids: [],
};

beforeEach(() => {
  mockGenerateContent.mockReset();
  mockFetchBodies.mockReset();
});

describe("numberArticles", () => {
  it("番号・媒体名・注目記事の印を付ける", () => {
    expect(articles[0]).toMatchObject({ id: 1, outlet: "NHK", pick: false });
    expect(articles[3]).toMatchObject({ id: 4, outlet: "Yahoo!ニュース", pick: true });
    // outlet を指定していないフィードは name がそのまま媒体名
    expect(articles[1]).toMatchObject({ id: 2, outlet: "時事通信" });
    expect(articles[0]!.text).toBe("記事1の見出し 記事1の冒頭");
  });
});

describe("前回の配信と重ならないようにする", () => {
  const previous = {
    generatedAt: "2026-12-22T20:27:00.000Z",
    items: [
      { title: "前回の話題A", detail: "前回の詳細A" },
      { title: "前回の話題B", detail: "" },
    ],
    // 記事3は前回出典にした（&amp; が残っていた頃の形でも同じ記事とみなす）
    urls: new Set(["https://example.com/a/3"]),
    recentAi: [],
  };

  it("前回出典にした記事を候補から外す", () => {
    expect(excludeDelivered(articles, previous).map((a) => a.id)).toEqual([1, 2, 4, 5, 6, 7, 8]);
    expect(excludeDelivered(articles, undefined)).toHaveLength(8);
  });

  it("前回のニュースを、選ぶ段階の決まりとして並べる", () => {
    const rule = previousBriefRule(previous);
    expect(rule).toContain("同じ出来事は選ばない");
    expect(rule).toContain("続報として選んでよい");
    expect(rule).toContain("  ・前回の話題A（前回の詳細A）\n  ・前回の話題B\n");
  });

  it("前回の配信が無ければ、決まりを足さない", () => {
    expect(previousBriefRule(undefined)).toBe("");
    expect(previousBriefRule({ ...previous, items: [] })).toBe("");
  });

  it("選ぶ段階に、前回のニュースを渡し、前回の記事は渡さない", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: JSON.stringify({
          ...emptySelection,
          // モデルが外したはずの記事3を返しても、候補に無いので使わない
          world_news: [{ headline: "選んだ", article_ids: [3, 2] }],
        }),
      })
      .mockResolvedValueOnce({ text: JSON.stringify({ items: [], tool_recommendations: [] }) });
    mockFetchBodies.mockResolvedValue(new Map());

    const analysis = await analyzeInTwoStages(tweets, config, settings, previous);

    const selectPrompt = mockGenerateContent.mock.calls[0]![0].contents as string;
    expect(selectPrompt).toContain("・前回の話題A（前回の詳細A）");
    expect(selectPrompt).not.toContain("記事3の見出し");
    expect(selectPrompt).not.toContain("{previous_brief}");
    expect(analysis.world_news[0]!.sources).toEqual(["https://example.com/a/2"]);
  });

  it("前回の配信が無いときは、プロンプトに置き場所の印を残さない", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: JSON.stringify({ ...emptySelection, world_news: [{ headline: "選んだ", article_ids: [3] }] }),
      })
      .mockResolvedValueOnce({ text: JSON.stringify({ items: [], tool_recommendations: [] }) });
    mockFetchBodies.mockResolvedValue(new Map());

    await analyzeInTwoStages(tweets, config, settings);

    for (const call of mockGenerateContent.mock.calls) {
      expect(call[0].contents).not.toMatch(/\{[a-z_]+\}\n/);
    }
    expect(mockGenerateContent.mock.calls[0]![0].contents).not.toContain("前回配信したニュース");
  });

  it("記事の文中の「$&」などが、プロンプトに入れるときに化けない", async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: JSON.stringify({ ...emptySelection, world_news: [{ headline: "選んだ", article_ids: [1] }] }),
      })
      .mockResolvedValueOnce({ text: JSON.stringify({ items: [], tool_recommendations: [] }) });
    mockFetchBodies.mockResolvedValue(new Map());
    const odd = [{ ...tweets[0]!, text: "A$$AP and $& and $' cost $1" }];

    await analyzeInTwoStages(odd, config, settings);

    expect(mockGenerateContent.mock.calls[0]![0].contents).toContain("A$$AP and $& and $' cost $1");
    expect(mockGenerateContent.mock.calls[1]![0].contents).toContain("A$$AP and $& and $' cost $1");
  });
});

describe("buildSelection", () => {
  it("存在しない番号は捨て、記事が1本も残らないニュースは外す", () => {
    const { stories } = buildSelection(
      {
        ...emptySelection,
        political_economic_news: [
          { headline: "実在", article_ids: [1, 999, 2] },
          { headline: "架空", article_ids: [500] },
        ],
      },
      articles,
      settings,
    );
    expect(stories.map((s) => s.headline)).toEqual(["実在"]);
    expect(stories[0]!.articles.map((a) => a.id)).toEqual([1, 2]);
    expect(stories[0]!.outlets).toBe(2);
  });

  it("同じ記事を2つのカテゴリで使わない（先に決まるのは エンタメ → スポーツ → AI → 世界 → 日本 の順）", () => {
    const { stories } = buildSelection(
      {
        ...emptySelection,
        political_economic_news: [{ headline: "日本側", article_ids: [3] }],
        world_news: [{ headline: "世界側", article_ids: [3, 4] }],
        entertainment_news: [{ headline: "エンタメ側", article_ids: [4] }],
      },
      articles,
      settings,
    );
    expect(stories.map((s) => [s.category, s.articles.map((a) => a.id)])).toEqual([
      ["entertainment_news", [4]],
      ["world_news", [3]],
    ]);
  });

  it("エンタメとスポーツは2件まで（件数は settings.brief.itemsPerCategory）", () => {
    const picks = [4, 5, 6].map((id) => ({ headline: `n${id}`, article_ids: [id] }));
    const { stories } = buildSelection(
      { ...emptySelection, entertainment_news: picks },
      articles,
      settings,
    );
    expect(stories).toHaveLength(2);
    const sports = buildSelection({ ...emptySelection, sports_news: picks }, articles, settings);
    expect(sports.stories).toHaveLength(2);
  });

  it("1日以上前の記事は、AIニュースにだけ使う", () => {
    const mixed = numberArticles([tweet("AI専門A", 1, 48), tweet("AI専門B", 2, 1)], settings);
    expect(mixed.map((a) => [a.ai, a.old])).toEqual([[true, true], [true, false]]);
    const pick = [{ headline: "x", article_ids: [1] }];
    expect(
      buildSelection({ ...emptySelection, ai_news: pick }, mixed, settings).stories,
    ).toHaveLength(1);
    const other = buildSelection(
      { ...emptySelection, world_news: pick, tool_article_ids: [1, 2] },
      mixed,
      settings,
    );
    expect(other.stories).toEqual([]);
    expect(other.toolArticles.map((a) => a.id)).toEqual([2]);
  });

  it("日本の政治・経済は3件まで", () => {
    const { stories } = buildSelection(
      {
        ...emptySelection,
        political_economic_news: [1, 2, 3, 7].map((id) => ({ headline: `n${id}`, article_ids: [id] })),
      },
      articles,
      settings,
    );
    expect(stories).toHaveLength(3);
  });

  it("エンタメは報じた媒体が多い順に並べ直す（同数ならモデルの順）", () => {
    const { stories } = buildSelection(
      {
        ...emptySelection,
        entertainment_news: [
          { headline: "1社だけA", article_ids: [6] },
          { headline: "2社", article_ids: [4, 5] },
        ],
      },
      articles,
      settings,
    );
    expect(stories.map((s) => s.headline)).toEqual(["2社", "1社だけA"]);
  });

  it("日本の政治・経済はモデルの順のまま（媒体数で並べ直さない）", () => {
    const { stories } = buildSelection(
      {
        ...emptySelection,
        political_economic_news: [
          { headline: "1社", article_ids: [7] },
          { headline: "2社", article_ids: [1, 2] },
        ],
      },
      articles,
      settings,
    );
    expect(stories.map((s) => s.headline)).toEqual(["1社", "2社"]);
  });

  it("同じ媒体の記事が続いても、別の媒体の記事を前に寄せる", () => {
    const { stories } = buildSelection(
      { ...emptySelection, political_economic_news: [{ headline: "x", article_ids: [1, 7, 2] }] },
      articles,
      settings,
    );
    // 1 と 7 はどちらも NHK。本文を読む2本・出典の2本が NHK と時事になるよう 2 を前に出す
    expect(stories[0]!.articles.map((a) => a.id)).toEqual([1, 2, 7]);
  });
});

describe("bodyUrls", () => {
  it("ニュース1件につき bodiesPerStory 本と、AIツールの材料を取りに行く", () => {
    const selection = buildSelection(
      {
        ...emptySelection,
        political_economic_news: [{ headline: "x", article_ids: [1, 7, 2] }],
        tool_article_ids: [3],
      },
      articles,
      settings,
    );
    expect(bodyUrls(selection, settings)).toEqual([
      "https://example.com/a/1",
      "https://example.com/a/2",
      "https://example.com/a/3",
    ]);
  });
});

describe("assemble", () => {
  const selection = buildSelection(
    {
      ...emptySelection,
      world_news: [
        { headline: "書かれる", article_ids: [1, 2, 3] },
        { headline: "書き漏らされる", article_ids: [7] },
      ],
      tool_article_ids: [4, 5],
    },
    articles,
    settings,
  );

  it("出典は選んだ記事から付け、別々の媒体を sourcesPerItem 件まで", () => {
    const analysis = assemble(
      selection,
      {
        items: [{ story_id: "world_news-1", title: "題", details: ["詳細1", "詳細2"] }],
        tool_recommendations: [],
      },
      settings,
    );
    expect(analysis.world_news[0]).toEqual({
      title: "題",
      details: ["詳細1"], // detailsPerItem=1 まで
      sources: ["https://example.com/a/1", "https://example.com/a/2"],
      source_names: ["NHK", "時事通信"],
    });
  });



  it("モデルが書き漏らしたニュースは、選んだときの見出しで載せる", () => {
    const analysis = assemble(selection, { items: [], tool_recommendations: [] }, settings);
    expect(analysis.world_news.map((n) => n.title)).toEqual(["書かれる", "書き漏らされる"]);
    expect(analysis.world_news[1]!.details).toEqual([]);
  });

  it("AIツールは maxRecommendations 件まで。出典は材料の記事の URL にする", () => {
    const rec = (tool: string, ids: number[]) => ({
      tool,
      verdict: "推奨" as const,
      reason: "理由",
      article_ids: ids,
      category: "watched" as const,
    });
    const analysis = assemble(
      selection,
      { items: [], tool_recommendations: [rec("A", [4, 999]), rec("B", [5]), rec("C", [4])] },
      settings,
    );
    expect(analysis.tool_recommendations).toEqual([
      { tool: "A", verdict: "推奨", reason: "理由", category: "watched", sources: ["https://example.com/a/4"] },
      { tool: "B", verdict: "推奨", reason: "理由", category: "watched", sources: ["https://example.com/a/5"] },
    ]);
  });

  it("根拠の記事を示せないAIツールの項目は載せない", () => {
    const analysis = assemble(
      selection,
      {
        items: [],
        tool_recommendations: [
          { tool: "X", verdict: "注視", reason: "関連する報道なし", article_ids: [], category: "watched" },
          { tool: "Y", verdict: "注視", reason: "存在しない記事", article_ids: [999], category: "watched" },
        ],
      },
      settings,
    );
    expect(analysis.tool_recommendations).toEqual([]);
  });
});

describe("analyzeInTwoStages", () => {
  const reply = (value: unknown) => ({
    text: JSON.stringify(value),
    candidates: [{ finishReason: "STOP" }],
  });

  it("選ぶ → 選んだ記事の本文を取る → 書く の順に進む", async () => {
    mockGenerateContent
      .mockResolvedValueOnce(
        reply({ ...emptySelection, world_news: [{ headline: "選んだ", article_ids: [3, 2] }] }),
      )
      .mockResolvedValueOnce(
        reply({
          items: [{ story_id: "world_news-1", title: "書いた題", details: ["書いた詳細"] }],
          tool_recommendations: [],
        }),
      );
    mockFetchBodies.mockResolvedValue(
      new Map([["https://example.com/a/3", "0123456789ABCDEF"]]),
    );

    const analysis = await analyzeInTwoStages(tweets, config, settings);

    // 本文を取りに行くのは選んだ記事だけ
    expect(mockFetchBodies.mock.calls[0]![0]).toEqual([
      "https://example.com/a/3",
      "https://example.com/a/2",
    ]);
    const [selectPrompt, writePrompt] = mockGenerateContent.mock.calls.map(
      (c) => c[0].contents as string,
    );
    // 選ぶ段階には全記事の見出しを渡す（URL は渡さない）
    expect(selectPrompt).toContain("記事8の見出し");
    expect(selectPrompt).not.toContain("https://example.com/a/8");
    // 書く段階には本文を maxBodyChars で切って渡す
    expect(writePrompt).toContain('"body": "0123456789"');
    expect(writePrompt).not.toContain("ABCDEF");
    expect(writePrompt).not.toContain("記事8の見出し");

    expect(analysis.world_news).toEqual([
      {
        title: "書いた題",
        details: ["書いた詳細"],
        sources: ["https://example.com/a/3", "https://example.com/a/2"],
        source_names: ["NHK", "時事通信"],
      },
    ]);
  });

  it("選ぶ段階は本命モデルを3回まで待ち、書く段階は2回で予備モデルに切り替える", async () => {
    const busy = Object.assign(new Error("overloaded"), { status: 503 });
    const fast: Settings = {
      ...settings,
      analysis: {
        ...settings.analysis,
        trendAnalysisModel: "main",
        fallbackModel: "spare",
        switchToFallbackAfter: 2,
        switchToFallbackAfterWhenSelecting: 3,
        maxGeminiAttempts: 6,
        geminiRetryDelayMs: 0,
      },
    };
    mockGenerateContent
      // 選ぶ: 本命が2回失敗しても、3回目も本命
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce(
        reply({ ...emptySelection, world_news: [{ headline: "選んだ", article_ids: [3] }] }),
      )
      // 書く: 本命が2回失敗したら予備
      .mockRejectedValueOnce(busy)
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce(reply({ items: [], tool_recommendations: [] }));
    mockFetchBodies.mockResolvedValue(new Map());

    await analyzeInTwoStages(tweets, config, fast);

    expect(mockGenerateContent.mock.calls.map((c) => c[0].model)).toEqual([
      "main",
      "main",
      "main",
      "main",
      "main",
      "spare",
    ]);
  });

  it("1件も選ばれなければ失敗にする（以前の方式に任せる）", async () => {
    mockGenerateContent.mockResolvedValueOnce(reply(emptySelection));
    await expect(analyzeInTwoStages(tweets, config, settings)).rejects.toThrow(
      "1件も選びませんでした",
    );
    expect(mockFetchBodies).not.toHaveBeenCalled();
  });

  it("応答が JSON でなければ失敗にする", async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: "not json", candidates: [] });
    await expect(analyzeInTwoStages(tweets, config, settings)).rejects.toThrow(
      "パースできませんでした",
    );
  });
});

describe("AIニュースの選び足し", () => {
  const aiTweets = [
    tweet("NHK 政治", 1),
    tweet("AI専門A", 2),
    tweet("AI専門B", 3, 30),
    tweet("AI専門A", 4, 50),
    tweet("AI専門B", 5, 60),
  ];
  const reply = (value: unknown) => ({ text: JSON.stringify(value) });
  const written = reply({ items: [], tool_recommendations: [] });
  const ai = (...ids: number[]) => ids.map((id) => ({ headline: `AI${id}`, article_ids: [id] }));

  beforeEach(() => mockFetchBodies.mockResolvedValue(new Map()));

  it("3件に届かなければ、AI 専門の媒体の残りの記事だけを見せて足りない分を選ぶ", async () => {
    mockGenerateContent
      .mockResolvedValueOnce(reply({ ...emptySelection, ai_news: ai(2) }))
      // 1件多い・すでに使った記事を返しても、足りない分だけ使う
      .mockResolvedValueOnce(reply({ ai_news: ai(2, 3, 4, 5) }))
      .mockResolvedValueOnce(written);

    const analysis = await analyzeInTwoStages(aiTweets, config, settings);

    expect(analysis.ai_news.map((n) => n.title)).toEqual(["AI2", "AI3", "AI4"]);
    const prompt = mockGenerateContent.mock.calls[1]![0].contents as string;
    expect(prompt).toContain("あと2件");
    expect(prompt).toContain("・AI2");
    expect(prompt).toContain("記事3の見出し");
    expect(prompt).not.toContain("記事1の見出し");
    expect(prompt).not.toContain("記事2の見出し");
    // 書く段階の story_id が重ならない
    const writePrompt = mockGenerateContent.mock.calls[2]![0].contents as string;
    expect(writePrompt.match(/ai_news-\d/g)).toEqual(["ai_news-1", "ai_news-2", "ai_news-3"]);
  });

  it("3件そろっていれば選び足さない", async () => {
    mockGenerateContent
      .mockResolvedValueOnce(reply({ ...emptySelection, ai_news: ai(2, 3, 4) }))
      .mockResolvedValueOnce(written);
    await analyzeInTwoStages(aiTweets, config, settings);
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
  });

  it("選び足しに失敗しても、選べた分で続ける", async () => {
    mockGenerateContent
      .mockResolvedValueOnce(reply({ ...emptySelection, ai_news: ai(2) }))
      .mockResolvedValueOnce({ text: "not json" })
      .mockResolvedValueOnce(written);
    const analysis = await analyzeInTwoStages(aiTweets, config, settings);
    expect(analysis.ai_news).toHaveLength(1);
  });
});
