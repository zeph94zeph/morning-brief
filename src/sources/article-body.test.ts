import { describe, it, expect, vi, afterEach } from "vitest";
import type { Config } from "../config.js";
import { settings as baseSettings, type Settings } from "../settings.js";
import { extractMainText, fetchArticleBodies } from "./article-body.js";

const config: Config = {
  JINA_API_KEY: "jina-key",
  GEMINI_API_KEY: "test",
  LINE_CHANNEL_ACCESS_TOKEN: "test-token",
  LINE_USER_ID: "U123",
  USE_SAMPLE_DATA: true,
  DRY_RUN: false,
  USE_RSS: false,
};
const settings: Settings = {
  ...baseSettings,
  urlContent: { ...baseSettings.urlContent, enabled: true, maxSelectedBodies: 10, parallelism: 2 },
};

const longText = "本文です。".repeat(60); // 300文字
const html = (body: string) =>
  new Response(`<html><body><article><p>${body}</p></article></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

afterEach(() => vi.unstubAllGlobals());

describe("extractMainText", () => {
  it("<article> の中の段落だけを集め、スクリプトやメニューは捨てる", () => {
    const text = extractMainText(`
      <html><head><script>var a = "<p>消える</p>";</script></head><body>
      <nav><p>メニュー</p></nav>
      <p>記事の外の段落</p>
      <article><h1>見出し</h1><p>1段落目 &amp; <a href="/x">リンク</a>&#12290;</p><p>  2段落目  </p></article>
      <footer><p>フッター</p></footer></body></html>`);
    expect(text).toBe("1段落目 & リンク。\n2段落目");
  });

  it("<article> が無ければページ全体の段落を集める", () => {
    expect(extractMainText("<div><p>あ</p><p>い</p></div>")).toBe("あ\nい");
  });

  it("壊れた文字参照でも例外にしない", () => {
    expect(extractMainText("<p>a&#99999999999;b</p>")).toBe("a&#99999999999;b");
  });
});

describe("fetchArticleBodies", () => {
  it("サイトから直接取れたら Jina Reader は呼ばない", async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(html(longText)),
    );
    vi.stubGlobal("fetch", fetchMock);

    const bodies = await fetchArticleBodies(["https://example.com/a"], config, settings);

    expect(bodies.get("https://example.com/a")).toBe(longText);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://example.com/a");
  });

  it("直接取れないとき（短すぎる・エラー）は Jina Reader に頼む", async () => {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url.startsWith("https://r.jina.ai/")) return Promise.resolve(new Response(longText));
      if (url.endsWith("/short")) return Promise.resolve(html("短い"));
      return Promise.resolve(new Response("forbidden", { status: 403 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const bodies = await fetchArticleBodies(
      ["https://example.com/short", "https://example.com/blocked"],
      config,
      settings,
    );

    expect(bodies.size).toBe(2);
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain(
      "https://r.jina.ai/https://example.com/blocked",
    );
  });

  it("Jina の鍵が無料枠切れ（402）なら、鍵なしで引き直し、以降は鍵を付けない", async () => {
    const jinaCalls: Array<string | undefined> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (!url.startsWith("https://r.jina.ai/")) {
        return Promise.resolve(new Response("x", { status: 500 }));
      }
      const auth = (init?.headers as Record<string, string>).Authorization;
      jinaCalls.push(auth);
      return Promise.resolve(auth ? new Response("", { status: 402 }) : new Response(longText));
    });
    vi.stubGlobal("fetch", fetchMock);

    const bodies = await fetchArticleBodies(
      ["https://example.com/1", "https://example.com/2", "https://example.com/3"],
      config,
      { ...settings, urlContent: { ...settings.urlContent, parallelism: 1 } },
    );

    expect(bodies.size).toBe(3);
    // 1件目だけ「鍵あり → 鍵なし」。2件目以降は最初から鍵なし
    expect(jinaCalls).toEqual(["Bearer jina-key", undefined, undefined, undefined]);
  });

  it("どちらでも取れなかった記事は結果に入れず、止まらない", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("network down"))));

    const bodies = await fetchArticleBodies(["https://example.com/a"], config, settings);
    expect(bodies.size).toBe(0);
  });

  it("maxSelectedBodies を超えた分は取りに行かない", async () => {
    const fetchMock = vi.fn((_url: string) => Promise.resolve(html(longText)));
    vi.stubGlobal("fetch", fetchMock);

    const urls = Array.from({ length: 5 }, (_, i) => `https://example.com/${i}`);
    const bodies = await fetchArticleBodies(urls, config, {
      ...settings,
      urlContent: { ...settings.urlContent, maxSelectedBodies: 3 },
    });
    expect(bodies.size).toBe(3);
  });
});
