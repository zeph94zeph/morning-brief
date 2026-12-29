import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Analysis } from "../analysis/schema.js";
import { settings as base } from "../settings.js";
import { writeArchive } from "./archive.js";

const analysis: Analysis = {
  world_news: [], political_economic_news: [], ai_news: [],
  entertainment_news: [], sports_news: [], tool_recommendations: [],
};
const now = new Date("2026-12-29T20:14:00Z"); // 日本時間 12/30 05:14
const day = (generatedAt: string) => ({ generatedAt, analysis });

async function run(responses: Record<string, () => Response>) {
  const outputDir = await mkdtemp(join(tmpdir(), "archive-"));
  const fetchMock = vi.fn(async (url: URL) => responses[url.pathname.split("/").pop()!]!());
  vi.stubGlobal("fetch", fetchMock);
  await writeArchive(
    analysis,
    { ...base, reader: { ...base.reader, outputDir, archiveDays: 30, archiveAttempts: 3, archiveRetryDelayMs: 0 } },
    now,
  );
  const { days } = JSON.parse(await readFile(join(outputDir, "archive.json"), "utf8"));
  return { dates: days.map((d: { generatedAt: string }) => d.generatedAt), fetchMock };
}
const json = (body: unknown) => () => new Response(JSON.stringify(body));
const status = (code: number) => () => new Response("", { status: code });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("writeArchive", () => {
  it("今日の分を足し、同じ日の古いものと30日より前を落とす", async () => {
    const { dates } = await run({
      "archive.json": json({
        days: [
          day("2026-12-29T15:30:00.000Z"), // 日本時間では同じ 12/30
          day("2026-12-28T20:14:00.000Z"),
          day("2026-11-01T20:14:00.000Z"),
        ],
      }),
    });
    expect(dates).toEqual(["2026-12-29T20:14:00.000Z", "2026-12-28T20:14:00.000Z"]);
  });

  it("まだ archive.json が無ければ、公開中の brief.json から始める", async () => {
    const { dates } = await run({
      "archive.json": status(404),
      "brief.json": json({ ...day("2026-12-28T20:14:00.000Z"), audio: "brief.mp3" }),
    });
    expect(dates).toHaveLength(2);
  });

  it("一時的な失敗ならやり直し、過去分を失わない", async () => {
    let calls = 0;
    const { dates } = await run({
      "archive.json": () => (++calls < 3 ? status(503)() : json({ days: [day("2026-12-28T20:14:00.000Z")] })()),
    });
    expect(dates).toHaveLength(2);
  });

  it("読めないままなら今日の分だけにして、配信は止めない", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { dates, fetchMock } = await run({ "archive.json": status(500) });
    expect(dates).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
