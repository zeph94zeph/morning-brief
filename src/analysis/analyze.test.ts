import { describe, it, expect, vi } from "vitest";
import { UserFacingError } from "../utils/errors.js";
import type { Settings } from "../settings.js";
import type { Config } from "../config.js";
import type { EnrichedTweet } from "../types.js";

const { mockGenerateContent } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: mockGenerateContent };
  },
}));

const { analyzeTrends } = await import("./analyze.js");

const mockConfig: Config = {
  JINA_API_KEY: "test",
  GEMINI_API_KEY: "test",
  LINE_CHANNEL_ACCESS_TOKEN: "test-token",
  LINE_USER_ID: "U123",
  USE_SAMPLE_DATA: true,
  DRY_RUN: false,
  USE_RSS: false,
};

const mockSettings: Settings = {
  schedule: { lookbackHours: 24, aiLookbackHours: 72, maxTweets: 100 },
  urlContent: {
    enabled: false,
    maxUrls: 50,
    maxSelectedBodies: 36,
    bodiesPerStory: 2,
    maxBodyChars: 4000,
    timeoutMs: 5000,
    parallelism: 5,
    maxSummaryChars: 200,
    inputCharsMultiplier: 20,
  },
  claude: {
    enabled: false,
    model: "claude-opus-5-5",
    effort: "high",
    formatEffort: "medium",
    maxArticleChars: 8000,
    maxWebSearches: 0,
    pricing: {
      inputPerMTok: 4,
      cacheWritePerMTok: 5,
      cacheReadPerMTok: 0.2,
      outputPerMTok: 20,
      perWebSearch: 0.01,
    },
  },
  analysis: {
    urlSummaryModel: "gemini-2.5-flash",
    trendAnalysisModel: "gemini-2.5-pro",
    twoStage: false,
    sourcesPerItem: 2,
    fallbackModel: "",
    switchToFallbackAfter: 2,
    switchToFallbackAfterWhenSelecting: 3,
    temperature: 0,
    maxGeminiAttempts: 6,
    geminiRetryDelayMs: 30_000,
  },
  rss: { feeds: [] },
  brief: { itemsPerCategory: { world_news: 3, political_economic_news: 3, ai_news: 3, entertainment_news: 2, sports_news: 2 }, detailsPerItem: 1, charsPerDetail: 100 },
  previousBrief: { enabled: false, minAgeHours: 6, maxAgeHours: 48, timeoutMs: 1000 },
  delivery: { line: "fallback", push: { ttlHours: 12, timeoutMs: 1000, contact: "https://example.com" } },
  reader: {
    links: [], repoUrl: "", archiveDays: 30, archiveAttempts: 1, archiveTimeoutMs: 1000, archiveRetryDelayMs: 0,
    url: "",
    outputDir: "site",
    tts: { enabled: false, model: "tts", voice: "Kore", maxCharsPerRequest: 1500 },
  },
  toolAdvisor: {
    enabled: false,
    maxRecommendations: 5,
    watchedTools: [],
    discovery: { enabled: false, description: "" },
    userProfile: { primaryUseCases: [], constraints: [] },
  },
};

const sampleTweets: EnrichedTweet[] = [
  {
    authorId: "test",
    text: "AI news",
    createdAt: "2026-04-16T10:00:00.000Z",
    url: "https://x.com/test/status/1",
    enrichedText: "AI news",
  },
];

const validResponse = {
  political_economic_news: [
    {
      title: "Test News",
      details: ["Detail"],
      sources: ["https://x.com/test/status/1"],
    },
  ],
  world_news: [],
  ai_news: [{ title: "GPT新モデル発表", details: ["性能大幅向上"], sources: [] }],
  tool_recommendations: [],
};

describe("analyzeTrends", () => {
  it("正常な JSON を返すと Analysis を返す", async () => {
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify(validResponse),
      candidates: [{ finishReason: "STOP" }],
    });

    const result = await analyzeTrends(sampleTweets, mockConfig, mockSettings);
    expect(result.political_economic_news).toHaveLength(1);
    expect(result.political_economic_news[0]!.title).toBe("Test News");
    expect(result.ai_news).toHaveLength(1);
    expect(result.ai_news[0]!.title).toBe("GPT新モデル発表");
  });

  it("SAFETY finishReason で UserFacingError をスローする", async () => {
    mockGenerateContent.mockResolvedValue({
      text: undefined,
      candidates: [{ finishReason: "SAFETY" }],
    });

    await expect(
      analyzeTrends(sampleTweets, mockConfig, mockSettings),
    ).rejects.toThrow(UserFacingError);
  });

  it("retries 503 according to settings", async () => {
    vi.useFakeTimers();
    const retrySettings: Settings = {
      ...mockSettings,
      analysis: {
        ...mockSettings.analysis,
        maxGeminiAttempts: 3,
        geminiRetryDelayMs: 10,
      },
    };

    mockGenerateContent
      .mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }))
      .mockResolvedValueOnce({
        text: JSON.stringify(validResponse),
        candidates: [{ finishReason: "STOP" }],
      });

    const resultPromise = analyzeTrends(sampleTweets, mockConfig, retrySettings);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(20);

    await expect(resultPromise).resolves.toMatchObject(validResponse);
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  describe("予備モデル", () => {
    const busy = () => Object.assign(new Error("busy"), { status: 503 });
    const ok = {
      text: JSON.stringify(validResponse),
      candidates: [{ finishReason: "STOP" }],
    };
    const fallbackSettings: Settings = {
      ...mockSettings,
      analysis: {
        ...mockSettings.analysis,
        fallbackModel: "gemini-lite",
        switchToFallbackAfter: 2,
        maxGeminiAttempts: 6,
        geminiRetryDelayMs: 10,
      },
    };
    const models = () => mockGenerateContent.mock.calls.map((c) => c[0].model);

    it("本命が2回続けて 503 なら、待たずに予備モデルを試す", async () => {
      vi.useFakeTimers();
      mockGenerateContent.mockReset();
      mockGenerateContent
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockResolvedValueOnce(ok);

      const resultPromise = analyzeTrends(sampleTweets, mockConfig, fallbackSettings);
      // 待つのは1回目の失敗の後（10ms）だけ。2回目の失敗の後はすぐ予備へ
      await vi.advanceTimersByTimeAsync(10);

      await expect(resultPromise).resolves.toMatchObject(validResponse);
      expect(models()).toEqual(["gemini-2.5-pro", "gemini-2.5-pro", "gemini-lite"]);
      vi.useRealTimers();
    });

    it("予備も 503 なら、本命と予備を交互に試す", async () => {
      vi.useFakeTimers();
      mockGenerateContent.mockReset();
      mockGenerateContent
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockResolvedValueOnce(ok);

      const resultPromise = analyzeTrends(sampleTweets, mockConfig, fallbackSettings);
      await vi.advanceTimersByTimeAsync(10); // 本命1回目の後
      await vi.advanceTimersByTimeAsync(20); // 予備の後

      await expect(resultPromise).resolves.toMatchObject(validResponse);
      expect(models()).toEqual([
        "gemini-2.5-pro",
        "gemini-2.5-pro",
        "gemini-lite",
        "gemini-2.5-pro",
        "gemini-lite",
      ]);
      vi.useRealTimers();
    });

    it("予備モデルの名前が無効（404）でも止まらず、本命だけで続ける", async () => {
      vi.useFakeTimers();
      mockGenerateContent.mockReset();
      mockGenerateContent
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(Object.assign(new Error("not found"), { status: 404 }))
        .mockRejectedValueOnce(busy())
        .mockResolvedValueOnce(ok);

      const resultPromise = analyzeTrends(sampleTweets, mockConfig, fallbackSettings);
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(20);
      await vi.advanceTimersByTimeAsync(30);

      await expect(resultPromise).resolves.toMatchObject(validResponse);
      expect(models()).toEqual([
        "gemini-2.5-pro",
        "gemini-2.5-pro",
        "gemini-lite",
        "gemini-2.5-pro",
        "gemini-2.5-pro",
      ]);
      vi.useRealTimers();
    });

    it("本命が一時的でないエラー（400 など）なら、すぐ失敗にする", async () => {
      mockGenerateContent.mockReset();
      mockGenerateContent.mockRejectedValueOnce(
        Object.assign(new Error("bad request"), { status: 400 }),
      );

      await expect(
        analyzeTrends(sampleTweets, mockConfig, fallbackSettings),
      ).rejects.toThrow("bad request");
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });
  });

  it("AIツールは maxRecommendations 件までに切る", async () => {
    mockGenerateContent.mockReset();
    const tool = (name: string) => ({
      tool: name,
      verdict: "推奨",
      reason: "理由",
      sources: [],
      category: "watched",
    });
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify({
        ...validResponse,
        tool_recommendations: ["A", "B", "C", "D"].map(tool),
      }),
      candidates: [{ finishReason: "STOP" }],
    });

    const result = await analyzeTrends(sampleTweets, mockConfig, {
      ...mockSettings,
      toolAdvisor: { ...mockSettings.toolAdvisor, maxRecommendations: 3 },
    });
    expect(result.tool_recommendations.map((r) => r.tool)).toEqual(["A", "B", "C"]);
  });
});
