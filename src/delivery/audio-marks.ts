// 読み上げ音声の中で、原稿の各行が何秒から始まるかを求める。
// 音声合成は時刻を返さないので、文の長さから見当をつけ、音声の中の「間（無音）」に当てはめる。
// 追加の API 呼び出しは要らない。

const FRAME_SEC = 0.01;
/** これより短い無音は、文の切れ目とみなさない */
const MIN_PAUSE_SEC = 0.12;
/** 文の切れ目に無音が見つからないとき、いくつまで続けて飛ばしてよいか */
const MAX_SKIP = 3;
const SKIP_COST = 3;
/** 文の切れ目らしい無音の長さ。短いほど選ばれにくくする */
const TYPICAL_PAUSE_SEC = 0.45;

interface Pause { start: number; end: number }
interface Sentence { line: number; weight: number }

/** text（改行区切り）を読み上げた pcm（16bit・モノラル）で、各行が始まる秒を返す */
export function lineStarts(text: string, pcm: Buffer, sampleRate: number): number[] {
  const lines = text.split("\n");
  const sentences = lines.flatMap((line, i) =>
    line.split(/(?<=。)/).filter((s) => s.trim()).map((s): Sentence => ({ line: i, weight: speechWeight(s) })),
  );
  const total = pcm.length / 2 / sampleRate;
  const starts = alignSentences(sentences, findPauses(pcm, sampleRate), total);
  return lines.map((_, i) => {
    const first = sentences.findIndex((s) => s.line >= i);
    return first < 0 ? total : starts[first]!;
  });
}

/** 読むのにかかる長さの目安。かな1文字を1とする */
function speechWeight(text: string): number {
  let weight = 0;
  for (const c of text) {
    if (/[ゃゅょぁぃぅぇぉャュョァィゥェォ]/.test(c)) continue;
    else if (/[ぁ-ヿ]/.test(c)) weight += 1;
    else if (/\p{Script=Han}/u.test(c)) weight += 1.8;
    else if (/[0-9０-９]/.test(c)) weight += 2;
    else if (/[A-ZＡ-Ｚ]/.test(c)) weight += 1.8;
    else if (/[a-z]/.test(c)) weight += 0.7;
    else if (c === "、") weight += 1.5;
  }
  return Math.max(weight, 1);
}

function findPauses(pcm: Buffer, sampleRate: number): Pause[] {
  const size = Math.round(sampleRate * FRAME_SEC);
  const levels: number[] = [];
  for (let at = 0; at + size <= pcm.length / 2; at += size) {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += pcm.readInt16LE(i * 2) ** 2;
    levels.push(Math.sqrt(sum / size));
  }
  // 声の大きさ（大きいほうから1割のところ）の 4% より小さければ無音とみなす
  const loud = [...levels].sort((a, b) => b - a)[Math.floor(levels.length * 0.1)] ?? 0;
  const pauses: Pause[] = [];
  let from = -1;
  for (let i = 0; i <= levels.length; i++) {
    const quiet = i < levels.length && levels[i]! <= loud * 0.04;
    if (quiet && from < 0) from = i;
    if (!quiet && from >= 0) {
      if ((i - from) * FRAME_SEC >= MIN_PAUSE_SEC) pauses.push({ start: from * FRAME_SEC, end: i * FRAME_SEC });
      from = -1;
    }
  }
  return pauses;
}

/**
 * 文と文の境目を無音に割り当てる（動的計画法）。
 * 「文の長さから見込んだ秒数」と「無音から無音までの秒数」のずれの合計が、いちばん小さい組み合わせを選ぶ。
 */
function alignSentences(sentences: Sentence[], pauses: Pause[], total: number): number[] {
  const n = sentences.length;
  if (n === 0) return [];
  const tail = pauses.at(-1);
  const end = tail && tail.start > 0 && tail.end >= total - FRAME_SEC * 2 ? tail.start : total;
  const lead = pauses[0]?.start === 0 && pauses[0].end < end - FRAME_SEC * 2 ? pauses[0].end : 0;
  // 先頭と末尾は決まっている。途中の無音だけが割り当ての候補
  const spots: Pause[] = [
    { start: 0, end: lead },
    ...pauses.filter((p) => p.start > lead && p.end < end),
    { start: end, end: total },
  ];
  const before = [0]; // before[i] = i 番目の文より前の重さの合計
  for (const s of sentences) before.push(before.at(-1)! + s.weight);

  const last = spots.length - 1;
  // 無音を除いた「話している時間」で速さを見積もる（境目ごとに標準的な間があるとみなす）
  const perWeight = Math.max(end - lead - (n - 1) * TYPICAL_PAUSE_SEC, (end - lead) / 2) / before[n]!;

  const cost = Array.from({ length: n + 1 }, () => new Array<number>(last + 1).fill(Infinity));
  const from = Array.from({ length: n + 1 }, () => new Array<[number, number]>(last + 1));
  cost[0]![0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = i === n ? last : 1; j <= (i === n ? last : last - 1); j++) {
      const pause = spots[j]!.end - spots[j]!.start;
      const pauseCost = i === n ? 0 : 2 * Math.max(0, 1 - pause / TYPICAL_PAUSE_SEC);
      for (let pi = Math.max(0, i - 1 - MAX_SKIP); pi < i; pi++) {
        const skipped = i - pi - 1;
        const expected = (before[i]! - before[pi]!) * perWeight + skipped * TYPICAL_PAUSE_SEC;
        const spread = 0.3 + expected * 0.15;
        for (let pj = 0; pj < j; pj++) {
          const base = cost[pi]![pj]!;
          if (base === Infinity) continue;
          const gap = (spots[j]!.start - spots[pj]!.end - expected) / spread;
          const c = base + (gap * gap) / 2 + skipped * SKIP_COST + pauseCost;
          if (c < cost[i]![j]!) {
            cost[i]![j] = c;
            from[i]![j] = [pi, pj];
          }
        }
      }
    }
  }

  const starts = new Array<number>(n);
  if (cost[n]![last] === Infinity) {
    // 無音がほとんど無いとき。長さの割合だけで決める
    return sentences.map((_, i) => lead + ((end - lead) * before[i]!) / before[n]!);
  }
  for (let i = n, j = last; i > 0; ) {
    const [pi, pj] = from[i]![j]!;
    const a = spots[pj]!.end;
    const b = spots[j]!.start;
    // 境目を飛ばした文は、前後の無音のあいだを長さの割合で分ける
    for (let k = pi; k < i; k++) starts[k] = a + ((b - a) * (before[k]! - before[pi]!)) / (before[i]! - before[pi]!);
    [i, j] = [pi, pj];
  }
  return starts;
}
