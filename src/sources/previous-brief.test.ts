import { describe, it, expect, vi, afterEach } from "vitest";
import { settings as baseSettings, type Settings } from "../settings.js";
import { loadPreviousBrief, normalizeUrl } from "./previous-brief.js";

const settings: Settings = {
  ...baseSettings,
  reader: { ...baseSettings.reader, url: "https://example.github.io/brief/?openExternalBrowser=1" },
  previousBrief: { enabled: true, minAgeHours: 6, maxAgeHours: 48, timeoutMs: 1000 },
};
const now = new Date("2026-12-24T05:10:00+09:00");

const briefFile = (generatedAt: string) => ({
  generatedAt,
  audio: "brief.mp3",
  analysis: {
    world_news: [
      { title: "世界A", details: ["詳細A", "詳細A2"], sources: ["https://example.com/a?x=1&amp;y=2"], source_names: ["NHK"] },
    ],
    political_economic_news: [{ title: "日本B", details: [], sources: ["https://example.com/b"] }],
    ai_news: [],
    entertainment_news: [],
    // sports_news が無い古い形式でも読める
    tool_recommendations: [{ tool: "X", verdict: "推奨", reason: "r", sources: ["https://example.com/tool"], category: "watched" }],
  },
});

function stubBrief(body: unknown, status = 200) {
  const fetchMock = vi.fn((_url: URL | string, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("loadPreviousBrief", () => {
  it("読み上げページの brief.json から、前回のニュースと出典 URL を読む", async () => {
    const fetchMock = stubBrief(briefFile("2026-12-23T05:27:00+09:00"));

    const previous = await loadPreviousBrief(settings, now);

    expect(String(fetchMock.mock.calls[0]![0])).toBe("https://example.github.io/brief/brief.json");
    expect(previous?.items).toEqual([
      { title: "日本B", detail: "" },
      { title: "世界A", detail: "詳細A" },
    ]);
    // ニュースの出典だけ（AIツールの出典は入れない）。&amp; は & に直して比べる
    expect([...(previous?.urls ?? [])].sort()).toEqual([
      "https://example.com/a?x=1&y=2",
      "https://example.com/b",
    ]);
  });

  it("数日前に配信した AIニュースも覚えておき、古くなったら忘れる", async () => {
    const recent = (title: string, deliveredAt: string) => ({
      deliveredAt, title, detail: "d", sources: [`https://example.com/${title}`],
    });
    const file = briefFile("2026-12-23T05:12:00+09:00");
    stubBrief({
      ...file,
      analysis: { ...file.analysis, ai_news: [{ title: "昨日", details: ["d"], sources: ["https://example.com/y"] }] },
      recentAi: [
        recent("two", "2026-12-22T05:12:00+09:00"),
        recent("old", "2026-12-20T05:12:00+09:00"),
      ],
    });

    const previous = await loadPreviousBrief(settings, now);

    expect(previous?.recentAi.map((i) => i.title)).toEqual(["昨日", "two"]);
    expect(previous?.items.map((i) => i.title)).toContain("two");
    expect(previous?.urls.has("https://example.com/two")).toBe(true);
    expect(previous?.urls.has("https://example.com/old")).toBe(false);
  });

  it("同じ朝にやり直したとき（minAgeHours より新しい）は使わない", async () => {
    stubBrief(briefFile("2026-12-24T05:00:00+09:00"));
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();
  });

  it("何日も前の配信（maxAgeHours より古い）は使わない", async () => {
    stubBrief(briefFile("2026-12-21T05:27:00+09:00"));
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();
  });

  it("読めない・形が違う・日付が壊れているときは undefined を返し、例外にしない", async () => {
    stubBrief({}, 404);
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();

    stubBrief({ hello: "world" });
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();

    stubBrief(briefFile("not a date"));
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();

    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network down"))));
    expect(await loadPreviousBrief(settings, now)).toBeUndefined();
  });

  it("無効にしているとき・ページの URL が無いときは取りに行かない", async () => {
    const fetchMock = stubBrief(briefFile("2026-12-23T05:27:00+09:00"));

    const off = { ...settings, previousBrief: { ...settings.previousBrief, enabled: false } };
    expect(await loadPreviousBrief(off, now)).toBeUndefined();
    const noUrl = { ...settings, reader: { ...settings.reader, url: "" } };
    expect(await loadPreviousBrief(noUrl, now)).toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("normalizeUrl", () => {
  it("&amp; を & に直す", () => {
    expect(normalizeUrl(" https://example.com/a?x=1&amp;y=2 ")).toBe("https://example.com/a?x=1&y=2");
  });
});
