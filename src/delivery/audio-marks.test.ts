import { describe, expect, it } from "vitest";
import { lineStarts } from "./audio-marks.js";

const RATE = 24_000;
/** [話す秒数, 後ろの無音の秒数] の並びから、音声らしい PCM を作る */
function speech(parts: Array<[number, number]>, lead = 0.2): Buffer {
  const samples: number[] = new Array(Math.round(lead * RATE)).fill(0);
  for (const [talk, pause] of parts) {
    for (let i = 0; i < talk * RATE; i++) samples.push(Math.round(8000 * Math.sin(i / 8)));
    for (let i = 0; i < pause * RATE; i++) samples.push(0);
  }
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => pcm.writeInt16LE(s, i * 2));
  return pcm;
}
const near = (actual: number[], expected: number[]) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((t, i) => expect(Math.abs(t - expected[i]!)).toBeLessThan(0.05));
};

describe("lineStarts", () => {
  const text = "せかいのニュースです。\n1つ目。あいうえおかきくけこ。さしすせそたちつてとなにぬねの、はひふへほまみむめもやゆよ。\n2つ目。あいうえおかきくけこ。";

  it("文中の読点の間に惑わされず、各行の始まりを見つける", () => {
    // 3つ目の文は、読点のところで長めに間が空く
    const pcm = speech([[1.4, 0.5], [0.6, 0.4], [1.4, 0.4], [2.2, 0.5], [2.1, 0.5], [0.6, 0.4], [1.4, 0.3]]);
    near(lineStarts(text, pcm, RATE), [0.2, 2.1, 10.2]);
  });

  it("話す速さが変わっても見つける", () => {
    const parts: Array<[number, number]> = [[1.4, 0.5], [0.6, 0.4], [1.4, 0.4], [2.2, 0.5], [2.1, 0.5], [0.6, 0.4], [1.4, 0.3]];
    const fast = speech(parts.map(([a, b]) => [a * 0.7, b * 0.7]), 0.14);
    near(lineStarts(text, fast, RATE), [0.14, 1.47, 7.14]);
  });

  it("間がまったく無くても、順番どおりの目安を返す", () => {
    const starts = lineStarts(text, speech([[10, 0]], 0), RATE);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBe(0);
    expect(starts[1]).toBeGreaterThan(0);
    expect(starts[2]).toBeGreaterThan(starts[1]!);
    expect(starts[2]).toBeLessThan(10);
  });

  it("無音だけ・空の音声でも落ちない", () => {
    const silent = lineStarts(text, Buffer.alloc(RATE * 2), RATE);
    expect(silent).toHaveLength(3);
    expect([...silent].sort((a, b) => a - b)).toEqual(silent);
    expect(lineStarts(text, Buffer.alloc(0), RATE)).toHaveLength(3);
  });
});
