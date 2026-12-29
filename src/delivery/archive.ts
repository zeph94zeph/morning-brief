import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Analysis } from "../analysis/schema.js";
import type { Settings } from "../settings.js";

// 過去分は公開中のものを引き継ぐだけなので、1日分の中身（analysis）までは確かめない
const DaySchema = z.object({
  generatedAt: z.string().datetime(),
  analysis: z.record(z.array(z.unknown())),
});
const ArchiveSchema = z.object({ days: z.array(DaySchema) });
type Day = z.infer<typeof DaySchema>;

/**
 * アプリの「過去」で見る archive.json（新しい順）を書き出す。
 * ページは毎朝まるごと置き換わるので、公開中の archive.json を読み、今日の分を足して書き直す。
 * 読めなかったときは今日の分だけになるが、配信は止めない。
 */
export async function writeArchive(
  analysis: Analysis,
  settings: Settings,
  now = new Date(),
): Promise<void> {
  const past = await loadPublishedDays(settings);
  const days = mergeDays({ generatedAt: now.toISOString(), analysis }, past, settings, now);
  await mkdir(settings.reader.outputDir, { recursive: true });
  await writeFile(join(settings.reader.outputDir, "archive.json"), JSON.stringify({ days }));
  console.info(`→ アプリ用に過去の分も書き出しました（${days.length}日分）`);
}

/** 同じ日のものは新しいほうだけ残し、archiveDays 日より古いものを落とす */
export function mergeDays(today: Day, past: Day[], settings: Settings, now: Date): Day[] {
  const oldest = now.getTime() - settings.reader.archiveDays * 24 * 3_600_000;
  const byDate = new Map<string, Day>();
  for (const day of [today, ...past]) {
    if (new Date(day.generatedAt).getTime() < oldest) continue;
    const date = jstDate(day.generatedAt);
    if (!byDate.has(date)) byDate.set(date, day);
  }
  return [...byDate.values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
}

function jstDate(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

async function loadPublishedDays(settings: Settings): Promise<Day[]> {
  if (!settings.reader.url) return [];
  try {
    const archive = await fetchJson("archive.json", settings);
    if (archive !== undefined) return ArchiveSchema.parse(archive).days;
    // 初回だけ: archive.json がまだ無いので、公開中の brief.json（前回の配信）から始める
    const brief = await fetchJson("brief.json", settings);
    return brief === undefined ? [] : [DaySchema.parse(brief)];
  } catch (error) {
    console.warn("[過去の分] 読み込めなかったため、今日の分だけにします。", error);
    return [];
  }
}

/** 公開中のファイルを読む。無ければ undefined。失敗したら少し待ってやり直す（過去分が消えるのを防ぐ） */
async function fetchJson(file: string, settings: Settings): Promise<unknown> {
  const { archiveAttempts, archiveTimeoutMs, archiveRetryDelayMs } = settings.reader;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(new URL(file, settings.reader.url), {
        signal: AbortSignal.timeout(archiveTimeoutMs),
      });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`HTTP ${res.status}（${file}）`);
      return await res.json();
    } catch (error) {
      if (attempt >= archiveAttempts) throw error;
      await new Promise((r) => setTimeout(r, archiveRetryDelayMs));
    }
  }
}
