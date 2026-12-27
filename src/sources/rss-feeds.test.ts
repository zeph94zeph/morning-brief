import { describe, it, expect, vi } from "vitest";
import { settings } from "../settings.js";
import { checkFeed, fetchRssFeeds } from "./rss-feeds.js";

const feed = { name: "Test", url: "https://example.com/rss.xml" };
const cutoff = new Date("2026-10-26T00:00:00Z");

function stubBody(body: string, contentType = "application/rss+xml") {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(new Response(body, { headers: { "content-type": contentType } })),
    ),
  );
}

const item = (title: string, pubDate?: string) =>
  `<item><title>${title}</title><link>https://example.com/${title}</link>` +
  (pubDate ? `<pubDate>${pubDate}</pubDate>` : "") +
  `</item>`;

describe("checkFeed", () => {
  it("cutoff より古い記事は除き、最新日付を診断情報に残す", async () => {
    stubBody(
      `<rss><channel>${item("new", "Mon, 26 Oct 2026 09:00:00 +0900")}` +
        `${item("old", "Mon, 19 Oct 2026 09:00:00 +0900")}</channel></rss>`,
    );
    const { items, report } = await checkFeed(feed, cutoff);
    expect(items.map((i) => i.url)).toEqual(["https://example.com/new"]);
    expect(report.parsed).toBe(2);
    expect(report.newest).toBe("2026-10-26T00:00:00.000Z");
    expect(report.head).toBeUndefined();
  });

  it("リンクの &amp; を & に戻す（戻さないと別の URL になる）", async () => {
    stubBody(
      `<rss><channel><item><title>t</title><link>https://example.com/a?k=1&amp;g=pol&amp;m=rss</link>` +
        `<pubDate>Mon, 26 Oct 2026 09:00:00 +0900</pubDate></item></channel></rss>`,
    );
    const { items } = await checkFeed(feed, cutoff);
    expect(items.map((i) => i.url)).toEqual(["https://example.com/a?k=1&g=pol&m=rss"]);
  });

  it("RSS 1.0（RDF）の dc:date を日付として読む", async () => {
    stubBody(
      `<rdf:RDF><item><title>old</title><link>https://example.com/old</link>` +
        `<dc:date>2026-10-19T09:00:00+09:00</dc:date></item></rdf:RDF>`,
    );
    const { items, report } = await checkFeed(feed, cutoff);
    expect(items).toHaveLength(0);
    expect(report.newest).toBe("2026-10-19T00:00:00.000Z");
  });

  it("日付のない記事は残す（従来どおり）", async () => {
    stubBody(`<rss><channel>${item("undated")}</channel></rss>`);
    const { items, report } = await checkFeed(feed, cutoff);
    expect(items).toHaveLength(1);
    expect(report.newest).toBeUndefined();
  });

  it("記事が読み取れないときは本文の冒頭を返す（HTML が返った場合など）", async () => {
    stubBody("<!DOCTYPE html>\n<html><body>moved</body></html>", "text/html");
    const { items, report } = await checkFeed(feed, cutoff);
    expect(items).toHaveLength(0);
    expect(report.contentType).toBe("text/html");
    expect(report.head).toBe("<!DOCTYPE html> <html><body>moved</body></html>");
  });
});

describe("fetchRssFeeds", () => {
  it("AI 専門のフィードだけ、aiLookbackHours 前までの記事を集める", async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toUTCString();
    const body = `<rss><channel>${item("h1", hoursAgo(1))}${item("h48", hoursAgo(48))}${item("h100", hoursAgo(100))}</channel></rss>`;
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(body))));

    const tweets = await fetchRssFeeds({
      ...settings,
      schedule: { ...settings.schedule, lookbackHours: 24, aiLookbackHours: 72 },
      rss: { feeds: [{ ...feed, name: "一般" }, { ...feed, name: "AI", ai: true }] },
    });

    const of = (name: string) =>
      tweets.filter((t) => t.authorId === name).map((t) => t.url.split("/").pop());
    expect(of("一般")).toEqual(["h1"]);
    expect(of("AI")).toEqual(["h1", "h48"]);
  });
});
