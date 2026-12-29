import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Analysis } from "../analysis/schema.js";
import { settings } from "../settings.js";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("web-push", () => ({ default: { sendNotification: send } }));
const { briefMessage, deliversByApp, parsePushTargets, sendPush } = await import("./push.js");

const target = (n: number) => ({
  endpoint: `https://push.example.com/secret${n}`,
  keys: { p256dh: "p", auth: "a" },
  vapid: { publicKey: "pub", privateKey: "priv" },
});
const message = { title: "t", body: "b", url: "https://example.com" };

beforeEach(() => send.mockReset());

describe("parsePushTargets", () => {
  it("1行に1台。空行（未設定のシークレット）は飛ばす", () => {
    const raw = `${JSON.stringify(target(1))}\n\n${JSON.stringify(target(2))}\n`;
    expect(parsePushTargets(raw)).toEqual([target(1), target(2)]);
    expect(parsePushTargets("\n\n")).toEqual([]);
    expect(parsePushTargets(undefined)).toEqual([]);
  });

  it("読めない行は、中身をログに出さずに飛ばす", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = `{"endpoint":"https://push.example.com/secret9"`;
    expect(parsePushTargets(`${broken}\n${JSON.stringify(target(1))}`)).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret9");
    warn.mockRestore();
  });
});

describe("deliversByApp", () => {
  const line = (value: "fallback" | "always") => ({
    ...settings, delivery: { ...settings.delivery, line: value },
  });
  it("端末が登録されていて、LINE が予備のときだけアプリで届ける", () => {
    expect(deliversByApp([target(1)], line("fallback"))).toBe(true);
    expect(deliversByApp([], line("fallback"))).toBe(false);
    expect(deliversByApp([target(1)], line("always"))).toBe(false);
  });
});

describe("sendPush", () => {
  it("1台が失敗しても残りに送り、失敗の理由に宛先を含めない", async () => {
    send
      .mockRejectedValueOnce(Object.assign(new Error("x"), { statusCode: 410, endpoint: "secret1" }))
      .mockResolvedValueOnce({});
    const result = await sendPush([target(1), target(2)], message, settings);
    expect(result.sent).toBe(1);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("登録し直して");
    expect(result.failures[0]).not.toContain("secret1");
    const [subscription, payload, options] = send.mock.calls[1]!;
    expect(subscription).toEqual({ endpoint: target(2).endpoint, keys: target(2).keys });
    expect(JSON.parse(payload)).toEqual(message);
    expect(options.vapidDetails).toMatchObject({ publicKey: "pub", privateKey: "priv" });
  });
});

describe("briefMessage", () => {
  it("各分野の1件目を並べ、お知らせがあれば先頭に載せる", () => {
    const item = (title: string) => ({ title, details: [], sources: [], source_names: [] });
    const analysis: Analysis = {
      world_news: [item("世界1"), item("世界2")],
      political_economic_news: [],
      ai_news: [item("AI1")],
      entertainment_news: [item("芸能1")],
      sports_news: [],
      tool_recommendations: [],
    };
    const now = new Date("2026-12-29T20:14:00Z");
    const m = briefMessage(analysis, "※ 遅れました", "https://example.com", now);
    expect(m.title).toContain("12/30");
    expect(m.body).toBe("※ 遅れました\n・世界1\n・AI1");
  });
});
