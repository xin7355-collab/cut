import { describe, expect, it } from "vitest";
import { FRAME, SoundPower, SyllableCounter } from "./syllables";

/** 假的講話聲：一秒 perSecond 個音節，每個音節鼓一下；pitch 是聲音多高。 */
function talk(rate: number, seconds: number, { perSecond = 5, loud = 0.4, pitch = 500 } = {}): Float32Array {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, index) => {
    const time = index / rate;
    return loud * (0.15 + 0.85 * Math.abs(Math.sin(Math.PI * perSecond * time))) * Math.sin(2 * Math.PI * pitch * time);
  });
}
/** 每次都一樣的雜音。 */
function hiss(rate: number, seconds: number, loud: number): Float32Array {
  let seed = 7;
  return Float32Array.from({ length: Math.round(rate * seconds) }, () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return loud * ((seed / 0x7fffffff) * 2 - 1);
  });
}
const joined = (...parts: Float32Array[]) => Float32Array.from(parts.flatMap((part) => [...part]));
const mixed = (a: Float32Array, b: Float32Array) => a.map((value, index) => value + (b[index] ?? 0));
const hear = (rate: number, sound: Float32Array, counter = new SyllableCounter()) => new SoundPower(rate).push(sound).map((power) => counter.hear(power));
const beats = (frames: ReturnType<typeof hear>) => frames.filter(({ beat }) => beat).length;
const talking = (frames: ReturnType<typeof hear>) => frames.filter((frame) => frame.talking).length * FRAME;

describe("SoundPower", () => {
  it("聲音一次給多少都一樣；沒湊滿 10 毫秒的留到下一次", () => {
    const sound = talk(48000, 0.5);
    const whole = new SoundPower(48000).push(sound);
    expect(whole).toHaveLength(50);
    const power = new SoundPower(48000);
    const pieces = [];
    for (let at = 0; at < sound.length; at += 1357) pieces.push(...power.push(sound.slice(at, at + 1357)));
    expect(pieces).toEqual(whole);
  });

  it("留下母音，壓低桌子的震動和齒音", () => {
    const power = (pitch: number) => new SoundPower(48000).push(talk(48000, 1, { pitch })).reduce((sum, value) => sum + value, 0);
    expect(power(60)).toBeLessThan(power(550) / 100);
    expect(power(8000)).toBeLessThan(power(550) / 100);
    expect(power(300)).toBeGreaterThan(power(550) / 10);
  });
});

describe("SyllableCounter", () => {
  it.each([16000, 24000, 44100, 48000])("唸幾個音節就數到幾下，和麥克風一秒幾個取樣沒關係（%i）", (rate) => {
    const quiet = hiss(rate, 1, 0.001);
    for (const perSecond of [3, 5, 7]) {
      const said = beats(hear(rate, joined(quiet, talk(rate, 4, { perSecond }), quiet)));
      expect(Math.abs(said - 4 * perSecond), `一秒 ${perSecond} 個`).toBeLessThanOrEqual(1);
    }
  });

  it("講話才算：停下來的時候、一直吹的電風扇都不算，剛打開麥克風的時候也一樣", () => {
    const rate = 16000;
    for (const loud of [0.0005, 0.004, 0.05]) expect(beats(hear(rate, hiss(rate, 20, loud))), `雜音 ${loud}`).toBe(0);
    const frames = hear(rate, joined(hiss(rate, 2, 0.004), mixed(talk(rate, 3), hiss(rate, 3, 0.004)), hiss(rate, 10, 0.004)));
    expect(talking(frames)).toBeGreaterThan(2.7);
    expect(talking(frames)).toBeLessThan(3.3);
  });

  it("手機拿得很遠、講話很小聲，數到的一樣多", () => {
    const rate = 16000;
    const count = (loud: number) => beats(hear(rate, joined(hiss(rate, 1, loud / 100), talk(rate, 5, { loud }), hiss(rate, 1, loud / 100))));
    expect(count(0.4)).toBeGreaterThanOrEqual(24);
    expect(count(0.01)).toBe(count(0.4));
  });

  it("講到一半才打開的電風扇，過幾秒就不理它；喊得很大聲之後，小聲講話過一下又聽得到", () => {
    const rate = 16000;
    const pause = hiss(rate, 1, 0.0005);
    const fan = hear(rate, joined(pause, talk(rate, 2), hiss(rate, 14, 0.1)));
    expect(talking(fan.slice(1100))).toBe(0);
    const soft = joined(talk(rate, 4, { loud: 0.9 / 25 }), pause);
    const frames = hear(rate, joined(pause, talk(rate, 1, { loud: 0.9 }), soft, soft));
    // 記住的「最大聲」6 秒少一半：喊完 6 秒（第 8 秒）之後就聽得到，到第 11 秒唸了 15 個。
    expect(beats(frames.slice(800, 1100))).toBeGreaterThan(12);
  });
});
