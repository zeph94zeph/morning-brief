import type { Config } from "../config.js";
import type { Settings } from "../settings.js";
import { chunkArray } from "../utils/chunk.js";

/** これより短い抽出結果は「本文が取れていない」とみなして Jina Reader に頼む */
const MIN_BODY_CHARS = 200;

/**
 * 指定した記事URLの本文を取る（2段階分析用。選んだニュースの記事だけを読む）。
 *   1. まず媒体のサイトから直接 HTML を取り、段落（<p>）の文章を抜き出す
 *   2. 取れなかったとき（ブロックされた・JavaScript で描画されるサイトなど）は Jina Reader に頼む
 * 返す Map のキーは渡された URL そのもの。取れなかった URL は入らない。
 */
export async function fetchArticleBodies(
  urls: string[],
  config: Config,
  settings: Settings,
): Promise<Map<string, string>> {
  const bodies = new Map<string, string>();
  if (!settings.urlContent.enabled) return bodies;

  const targets = [...new Set(urls)].slice(0, settings.urlContent.maxSelectedBodies);
  const jina = { useKey: Boolean(config.JINA_API_KEY), warned: false };
  let direct = 0;
  let viaJina = 0;

  for (const chunk of chunkArray(targets, settings.urlContent.parallelism)) {
    const results = await Promise.all(
      chunk.map(async (url) => {
        const fromSite = await fetchDirect(url, settings.urlContent.timeoutMs);
        if (fromSite) return { url, text: fromSite, via: "direct" as const };
        const fromJina = await fetchViaJina(url, config, jina, settings.urlContent.timeoutMs);
        return { url, text: fromJina, via: "jina" as const };
      }),
    );
    for (const r of results) {
      if (!r.text) continue;
      bodies.set(r.url, r.text);
      if (r.via === "direct") direct++;
      else viaJina++;
    }
  }

  console.info(
    `→ 本文取得: ${bodies.size}/${targets.length}件（直接 ${direct}件・Jina Reader ${viaJina}件）`,
  );
  return bodies;
}

async function fetchDirect(url: string, timeoutMs: number): Promise<string | undefined> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MorningBrief/1.0)",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "ja,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    if (!(res.headers.get("content-type") ?? "").includes("html")) return undefined;
    const text = extractMainText(await res.text());
    return text.length >= MIN_BODY_CHARS ? text : undefined;
  } catch {
    return undefined;
  }
}

async function fetchViaJina(
  url: string,
  config: Config,
  state: { useKey: boolean; warned: boolean },
  timeoutMs: number,
): Promise<string | undefined> {
  const call = (withKey: boolean) =>
    fetch(`https://r.jina.ai/${url}`, {
      headers: {
        Accept: "text/plain",
        ...(withKey ? { Authorization: `Bearer ${config.JINA_API_KEY}` } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  try {
    let res = await call(state.useKey);
    // 鍵が無効（401）・無料枠切れ（402）でも、Jina Reader は鍵なしで動く。以降は鍵を付けない
    if ((res.status === 401 || res.status === 402) && state.useKey) {
      state.useKey = false;
      if (!state.warned) {
        state.warned = true;
        console.warn(
          `[Jina] ${res.status} — JINA_API_KEY が使えません（401=無効・402=無料枠切れ）。鍵なしで続けます。`,
        );
      }
      res = await call(false);
    }
    if (!res.ok) return undefined;
    const text = (await res.text()).trim();
    return text.length >= MIN_BODY_CHARS ? text : undefined;
  } catch {
    return undefined;
  }
}

/**
 * HTML から記事の文章を抜き出す。
 * <article> があればその中、なければページ全体から、段落（<p>）の文章だけを集める。
 * メニュー・広告・関連記事の見出しなどは段落でないことが多いので、これで大半が落ちる。
 */
export function extractMainText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|figure)\b[\s\S]*?<\/\1>/gi, " ");

  const articles = [...cleaned.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(
    (m) => m[1] ?? "",
  );
  const scope = articles.length > 0
    ? articles.reduce((a, b) => (b.length > a.length ? b : a))
    : cleaned;

  const paragraphs = [...scope.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => decodeEntities((m[1] ?? "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);

  return paragraphs.join("\n");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  // 範囲外の番号（壊れた HTML）で例外にしない
  const fromCode = (code: number, original: string): string => {
    try {
      return String.fromCodePoint(code);
    } catch {
      return original;
    }
  };
  return text
    .replace(/&#(\d+);/g, (m, n: string) => fromCode(Number(n), m))
    .replace(/&#x([0-9a-f]+);/gi, (m, n: string) => fromCode(parseInt(n, 16), m))
    .replace(/&([a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m);
}
