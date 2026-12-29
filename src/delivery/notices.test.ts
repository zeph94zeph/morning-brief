import { describe, it, expect, vi, afterEach } from "vitest";
import type { Config } from "../config.js";
import type { Analysis } from "../analysis/schema.js";
import { broadcastText, buildLineText, postToLine } from "./line.js";
import { appFailureNotice, failureNotice, lateDeliveryNotice } from "./notices.js";

const config: Config = {
  JINA_API_KEY: "test",
  GEMINI_API_KEY: "test",
  LINE_CHANNEL_ACCESS_TOKEN: "test-token",
  LINE_USER_ID: "U123",
  USE_SAMPLE_DATA: true,
  DRY_RUN: false,
  USE_RSS: false,
};

const analysis: Analysis = {
  political_economic_news: [],
  world_news: [{ title: "海外A", details: ["詳細"], sources: [], source_names: ["BBC"] }],
  ai_news: [],
  entertainment_news: [],
  sports_news: [],
  tool_recommendations: [],
};

afterEach(() => vi.unstubAllGlobals());

describe("lateDeliveryNotice", () => {
  it("定時の起動がなかった日は、cron-job.org と鍵の期限を確認するよう促す", () => {
    const notice = lateDeliveryNotice("no_main_run");
    expect(notice).toContain("定時の起動がなかった");
    expect(notice).toContain("cron-job.org");
    expect(notice).toContain("期限");
  });

  it("定時の配信が失敗した日は、そのことだけを伝える", () => {
    expect(lateDeliveryNotice("main_run_failed")).toContain("定時の配信に失敗した");
  });

  it("理由が無い・知らない値のときは何も載せない", () => {
    expect(lateDeliveryNotice(undefined)).toBe("");
    expect(lateDeliveryNotice("")).toBe("");
    expect(lateDeliveryNotice("something_else")).toBe("");
  });
});

describe("failureNotice", () => {
  it("定時の失敗では、予備がやり直すことと実行の記録を伝える", () => {
    const text = failureNotice("routine", "https://example.com/run/1");
    expect(text).toContain("今朝の配信に失敗しました");
    expect(text).toContain("予備の起動が自動でやり直します");
    expect(text).toContain("https://example.com/run/1");
  });

  it("予備・手動の失敗では、やり直しを約束しない", () => {
    expect(failureNotice("backup", "")).toBe("【モーニングブリーフ】\n予備の起動でも配信に失敗しました。");
    expect(failureNotice("manual", "")).not.toContain("やり直します");
  });
});

describe("アプリに通知できなかったとき", () => {
  it("LINE の冒頭で理由を伝える", () => {
    expect(appFailureNotice("1台目: HTTP 500")).toBe(
      "※ アプリに通知できなかったため、LINE で届けています。1台目: HTTP 500。",
    );
  });

  it("通知の処理が落ちたときは、ニュースはできていることを伝える", () => {
    const text = failureNotice("app", "");
    expect(text).toContain("アプリを開いて");
    expect(text).not.toContain("やり直します");
  });
});

describe("配信文へのお知らせ", () => {
  it("見出しのすぐ下、読み上げリンクの上に載せる", () => {
    const lines = buildLineText(analysis, "https://example.com/reader", "※ お知らせ").split("\n");
    expect(lines[0]).toMatch(/^本日のモーニングブリーフ。/);
    expect(lines[1]).toBe("※ お知らせ");
    expect(lines[2]).toBe("▶ 読み上げ：https://example.com/reader");
  });

  it("お知らせが無ければ、今までと同じ文面", () => {
    expect(buildLineText(analysis, "https://example.com/reader", "")).toBe(
      buildLineText(analysis, "https://example.com/reader"),
    );
  });

  it("postToLine もお知らせを載せて送る", async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);

    await postToLine(analysis, config, "", "※ お知らせ");

    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body.messages[0].text).toContain("\n※ お知らせ\n");
  });
});

describe("broadcastText", () => {
  it("文面をそのまま LINE の一斉配信に送る", async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);

    await broadcastText("失敗しました", "the-token");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.line.me/v2/bot/message/broadcast");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer the-token");
    expect(JSON.parse(init!.body as string)).toEqual({
      messages: [{ type: "text", text: "失敗しました" }],
    });
  });

  it("LINE が拒否したら UserFacingError にする", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("bad", { status: 401 }))));
    await expect(broadcastText("x", "bad-token")).rejects.toThrow("LINE への投稿に失敗しました (HTTP 401)");
  });
});
