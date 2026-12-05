// 輸出聲音後製的標準答案（`npm run audio:reference`，要有 ffmpeg）：照 Editkin 0.15 輸出時給 ffmpeg 的參數
// （render/ffmpeg.ts 的 sidechaincompress、render/ffmpegMedia.ts 的 loudnorm），讓真的 ffmpeg 算幾組測試訊號，
// 存成 tests/fixtures/audio-reference.json。單元測試（apps/web/src/media/mastering.test.ts）用同一組訊號參數重新產生輸入，
// 拿手機的實作和這些數字比，離線也能跑。只存 ffmpeg 算出來的數字與訊號參數，不含 Editkin 的程式碼。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 測試訊號：幾段接起來，每段是幾個正弦波相加（兩聲道一樣；left 表示只有左聲道）。 */
export interface Tone {
  frequency: number;
  amplitude: number;
  /** 起始相位（弧度）。 */
  phase?: number;
}
export interface SignalSpec {
  segments: { seconds: number; tones: Tone[] }[];
  left?: boolean;
}

const RATE = 48_000;
const DUCKING = "sidechaincompress=threshold=0.025:ratio=8:attack=25:release=360:makeup=1";
const LOUDNORM = "loudnorm=I=-18:LRA=11:TP=-3";

function toneExpression(tones: Tone[]): string {
  return tones.length ? tones.map((tone) => `${tone.amplitude}*sin(2*PI*${tone.frequency}*t+${tone.phase ?? 0})`).join("+") : "0";
}

/** aevalsrc 的分段式：if(lt(t,結束), 這段, 下一段…)。 */
function expression(spec: SignalSpec): string {
  let end = 0;
  const parts = spec.segments.map((segment) => {
    end += segment.seconds;
    return { end, body: toneExpression(segment.tones) };
  });
  return parts.reduceRight((rest, part, index) => (index === parts.length - 1 ? part.body : `if(lt(t,${part.end}),${part.body},${rest})`), "0");
}

function duration(spec: SignalSpec): number {
  return spec.segments.reduce((total, segment) => total + segment.seconds, 0);
}

function source(spec: SignalSpec): string {
  const body = expression(spec);
  // 運算式裡的逗號會被當成濾鏡的分隔：整串用單引號包起來。
  return `aevalsrc=exprs='${body}|${spec.left ? "0" : body}':s=${RATE}:d=${duration(spec)}`;
}

function ffmpeg(args: string[]): string {
  // ebur128 的結果印在 stderr；用 spawn 拿 stderr 會比較麻煩，改成 2>&1。
  return execFileSync("sh", ["-c", `ffmpeg -hide_banner -nostats ${args.map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(" ")} 2>&1`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function readStereo(file: string): [Float32Array, Float32Array] {
  const bytes = readFileSync(file);
  const raw = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const frames = raw.length / 2;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let index = 0; index < frames; index += 1) {
    left[index] = raw[2 * index]!;
    right[index] = raw[2 * index + 1]!;
  }
  return [left, right];
}

function rms(data: Float32Array, from: number, to: number): number {
  const start = Math.round(from * RATE);
  const end = Math.round(to * RATE);
  let energy = 0;
  for (let index = start; index < end; index += 1) energy += data[index]! * data[index]!;
  return Math.sqrt(energy / Math.max(1, end - start));
}

function ebur128(input: string[], filters = ""): { integrated: number; truePeak: number } {
  const log = ffmpeg([...input, "-af", `${filters}${filters ? "," : ""}ebur128=peak=true:framelog=quiet`, "-f", "null", "-"]);
  const summary = log.slice(log.lastIndexOf("Summary:"));
  const integrated = Number(summary.match(/I:\s+(-?[\d.]+|-inf) LUFS/)?.[1]);
  const truePeak = Number(summary.match(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/)?.[1]);
  if (!Number.isFinite(integrated)) throw new Error(`讀不到 ebur128 的結果：\n${summary}`);
  return { integrated, truePeak };
}

const work = mkdtempSync(join(tmpdir(), "cut-audio-"));
try {
  // 1. 響度量測：BS.1770 的基準值（1 kHz 正弦）、EBU Tech 3341 的門檻案例、不同頻率（K 加權）、真實峰值。
  const loudnessCases: { name: string; signal: SignalSpec }[] = [
    { name: "1 kHz、−20 dBFS、雙聲道", signal: { segments: [{ seconds: 5, tones: [{ frequency: 1000, amplitude: 0.1 }] }] } },
    { name: "1 kHz、0 dBFS、只有左聲道（BS.1770：−3.01）", signal: { left: true, segments: [{ seconds: 5, tones: [{ frequency: 1000, amplitude: 1 }] }] } },
    {
      name: "EBU 3341 案例 3：−36／−23／−36 dBFS（門檻）",
      signal: { segments: [{ seconds: 10, tones: [{ frequency: 1000, amplitude: 0.015849 }] }, { seconds: 60, tones: [{ frequency: 1000, amplitude: 0.070795 }] }, { seconds: 10, tones: [{ frequency: 1000, amplitude: 0.015849 }] }] },
    },
    {
      name: "EBU 3341 案例 5：−26／−20／−26 dBFS（相對門檻）",
      signal: { segments: [{ seconds: 20, tones: [{ frequency: 1000, amplitude: 0.050119 }] }, { seconds: 20.1, tones: [{ frequency: 1000, amplitude: 0.1 }] }, { seconds: 20, tones: [{ frequency: 1000, amplitude: 0.050119 }] }] },
    },
    { name: "100 Hz＋3 kHz＋10 kHz（K 加權）", signal: { segments: [{ seconds: 5, tones: [{ frequency: 100, amplitude: 0.1 }, { frequency: 3000, amplitude: 0.05 }, { frequency: 10000, amplitude: 0.05 }] }] } },
    { name: "12 kHz、相位 45°（取樣點之間的峰值）", signal: { segments: [{ seconds: 2, tones: [{ frequency: 12000, amplitude: 0.5, phase: Math.PI / 4 }] }] } },
  ];
  const loudness = loudnessCases.map((item) => ({ ...item, ...ebur128(["-f", "lavfi", "-i", source(item.signal)]) }));

  // 2. 背景音樂閃避：音樂是 2 kHz（0.0625），人聲是 300 Hz、不同大小；最後一組人聲 1.5 秒後停，看回復。
  const music: SignalSpec = { segments: [{ seconds: 3, tones: [{ frequency: 2000, amplitude: 0.0625 }] }] };
  const windows: [number, number][] = [[0, 0.02], [0.02, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 0.5], [0.5, 1], [1, 1.5], [1.5, 1.6], [1.6, 1.8], [1.8, 2.2], [2.2, 3]];
  const keys: SignalSpec[] = [0.012, 0.02, 0.03, 0.05, 0.2, 0.5].map((amplitude) => ({ segments: [{ seconds: 3, tones: [{ frequency: 300, amplitude }] }] }));
  keys.push({ segments: [{ seconds: 1.5, tones: [{ frequency: 300, amplitude: 0.2 }] }, { seconds: 1.5, tones: [] }] });
  const ducking = keys.map((key, index) => {
    const file = join(work, `duck-${index}.raw`);
    ffmpeg(["-y", "-f", "lavfi", "-i", source(music), "-f", "lavfi", "-i", source(key), "-filter_complex", `[0:a][1:a]${DUCKING}[out]`, "-map", "[out]", "-f", "f32le", "-ac", "2", "-ar", String(RATE), file]);
    const [left] = readStereo(file);
    return { key, rms: windows.map(([from, to]) => ({ from, to, value: Number(rms(left, from, to).toPrecision(6)) })) };
  });

  // 3. 拉平：大聲 8 秒、小 9 LU 的 8 秒、再大聲 8 秒，交給 Editkin 的 loudnorm；量每段中間 4 秒輸出的響度。
  const program: SignalSpec = {
    segments: [
      { seconds: 8, tones: [{ frequency: 440, amplitude: 0.25 }, { frequency: 1250, amplitude: 0.1 }] },
      { seconds: 8, tones: [{ frequency: 440, amplitude: 0.0889 }, { frequency: 1250, amplitude: 0.0355 }] },
      { seconds: 8, tones: [{ frequency: 440, amplitude: 0.25 }, { frequency: 1250, amplitude: 0.1 }] },
    ],
  };
  const leveledFile = join(work, "leveled.raw");
  ffmpeg(["-y", "-f", "lavfi", "-i", source(program), "-af", `${LOUDNORM},aresample=${RATE}`, "-f", "f32le", "-ac", "2", "-ar", String(RATE), leveledFile]);
  const sections = [[2, 6], [10, 14], [18, 22]].map(([from, to]) => ({
    from: from!,
    to: to!,
    integrated: ebur128(["-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", leveledFile], `atrim=${from}:${to}`).integrated,
  }));
  const whole = ebur128(["-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", leveledFile]);

  const version = ffmpeg(["-version"]).split("\n")[0]!.trim();
  const reference = {
    generatedBy: "npm run audio:reference",
    ffmpeg: version,
    note: "Editkin 0.15 的輸出參數：sidechaincompress=threshold=0.025:ratio=8:attack=25:release=360:makeup=1；loudnorm=I=-18:LRA=11:TP=-3。",
    sampleRate: RATE,
    loudness,
    ducking: { music, results: ducking },
    leveling: { program, sections, integrated: whole.integrated, truePeak: whole.truePeak },
  };
  writeFileSync(new URL("../../tests/fixtures/audio-reference.json", import.meta.url), `${JSON.stringify(reference, null, 2)}\n`);
  console.log(`已寫入 tests/fixtures/audio-reference.json（${version}）`);
  for (const item of loudness) console.log(`  ${item.name}：${item.integrated} LUFS，真實峰值 ${item.truePeak} dBTP`);
  console.log(`  拉平：每段 ${sections.map((section) => section.integrated).join("／")} LUFS，整支 ${whole.integrated} LUFS、真實峰值 ${whole.truePeak} dBTP`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
