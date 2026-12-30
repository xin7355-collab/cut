/**
 * 輸出影片的聲音：時間軸上的片段分成人聲、背景音樂兩路，照 Editkin 0.15 的做法混好並後製（audioChain.ts）。
 * 音效算在人聲那一路（和 Editkin 一樣會壓低音樂），只是不經過降噪：人聲降噪會把「咻」「叮」當成噪音濾掉。
 * 拉平要先知道整支的響度：先把整條鏈跑一遍只量不輸出（第一遍），再開一條一模一樣的新鏈正式輸出（第二遍）。
 * 兩遍的輸入與處理完全相同，結果一模一樣；代價是多解碼（與降噪）一次，記憶體不會變多（都是一秒一秒處理）。
 */
import { AudioMixer, OUTPUT_SAMPLE_RATE, type AudioPlacement } from "./audio";
import { clipPlacement, clipSound, type OpenedAsset } from "./decode";
import { masterReader, measureParts, measureProgram, mixReader, premixReader, sumReader, type AudioReader, type PartLevels, type SoundParts } from "./audioChain";
import { Denoiser, denoisedReader, type DenoiseProcessor } from "./denoise";
import { Ducker, EDITKIN_LOUDNESS, GainCurve, levelingGains, musicFadeSeconds, PLAIN_TRUE_PEAK, programFade, TruePeakLimiter } from "./mastering";
import type { AudioSegment, SoundRole } from "./plan";

/**
 * level：拉平到 −18 LUFS（和電腦版 Editkin 輸出一樣）；level-denoise：先把人聲降噪再拉平；
 * original：不調音量，只防爆音（真實峰值壓在 −1 dBTP）。背景音樂的淡入淡出與閃避三種都有（Editkin 一律這樣做）。
 */
export type SoundMode = "level" | "level-denoise" | "original";

/** 量好的響度換成的增益（null：整支都沒有聲音，不用拉平）；還沒量過就沒有。 */
export interface MeasuredLoudness {
  gains?: Float32Array | null;
}

export interface ExportAudioOptions {
  /** 有聲音、解得開的片段（render.ts 先篩過）。 */
  segments: readonly AudioSegment[];
  /** 片段用的素材（已經打開）。 */
  assetOf: (segment: AudioSegment) => OpenedAsset;
  duration: number;
  sound: SoundMode;
  /** 整支影片開頭、結尾淡入淡出的秒數（0 = 不淡）。 */
  fade: number;
  signal: AbortSignal;
  /** 第一遍（量響度）的進度 0～1。 */
  onMeasure?: (fraction: number) => void;
  /** 給使用者看的說明（例如降噪載入失敗）會加在這裡。 */
  notes: string[];
  /** 同樣的聲音要輸出好幾次時共用：有量過就跳過第一遍，沒有的話量完記在這裡。 */
  loudness?: MeasuredLoudness;
}

export interface ExportAudio {
  /** 依序讀出要編碼的聲音（雙聲道、48 kHz、已後製）。 */
  reader: AudioReader;
  close(): Promise<void>;
}

interface Chain {
  premix: AudioReader;
  close(): Promise<void>;
}

/** 人聲、音效、背景音樂各自混好的三路。用完要 close()。 */
function openParts({ segments, assetOf }: Pick<ExportAudioOptions, "segments" | "assetOf">): SoundParts & { close(): Promise<void> } {
  const mixers: AudioMixer[] = [];
  const partOf = (role: SoundRole): AudioReader | null => {
    const part = segments.filter((segment) => segment.role === role);
    if (!part.length) return null;
    const placements = part.map((segment): AudioPlacement => clipPlacement(segment, assetOf(segment).startTime, segment.volume, role === "music" ? musicFadeSeconds(segment.end - segment.start) : 0));
    const mixer = new AudioMixer(placements, async (_, index) => clipSound(assetOf(part[index]!), part[index]!));
    mixers.push(mixer);
    return mixReader(mixer);
  };
  return {
    voice: partOf("voice"), effects: partOf("effect"), music: partOf("music"),
    async close() {
      for (const mixer of mixers) await mixer.close().catch(() => undefined);
    },
  };
}

/** 整支聽一遍、只量不輸出（輸出前檢查）：音量、淡入淡出、壓低音樂都和輸出一樣，只是還沒拉平。 */
export async function measureSound({ duration, signal, onProgress, onVoice, ...sources }: Pick<ExportAudioOptions, "segments" | "assetOf" | "duration" | "signal"> & {
  onProgress: (fraction: number) => void;
  onVoice?: (channels: Float32Array[]) => void;
}): Promise<PartLevels> {
  const parts = openParts(sources);
  try {
    return await measureParts(parts, Math.round(duration * OUTPUT_SAMPLE_RATE), { sampleRate: OUTPUT_SAMPLE_RATE, signal, onProgress, ...(onVoice ? { onVoice } : {}) });
  } finally {
    await parts.close();
  }
}

const DENOISE_FAILED = "人聲降噪的模組載入失敗（可能是網路斷了），這次只拉平音量、沒有降噪。連上網路後再輸出一次就會有。";

/** 準備好第二遍要讀的聲音；拉平模式會先跑完第一遍（量響度），期間回報 onMeasure。 */
export async function prepareExportAudio(options: ExportAudioOptions): Promise<ExportAudio> {
  const totalSamples = Math.round(options.duration * OUTPUT_SAMPLE_RATE);
  let denoiser: Denoiser | null = null;
  if (options.sound === "level-denoise" && options.segments.some(({ role }) => role === "voice")) {
    try {
      denoiser = await Denoiser.create();
    } catch {
      options.notes.push(DENOISE_FAILED);
    }
  }

  const buildChain = (): Chain => {
    const parts = openParts(options);
    let processor: DenoiseProcessor | null = null;
    let { voice } = parts;
    if (voice && denoiser) {
      processor = denoiser.createProcessor();
      voice = denoisedReader(voice, processor, totalSamples);
    }
    const front = sumReader(voice, parts.effects);
    // Editkin：有人聲又有背景音樂才壓低音樂（只有音樂時照原樣）。
    const ducker = front && parts.music ? new Ducker() : null;
    return {
      premix: premixReader(front, parts.music, ducker),
      async close() {
        processor?.close();
        await parts.close();
      },
    };
  };

  const loudness = options.loudness ?? {};
  if (options.sound !== "original" && loudness.gains === undefined) {
    const measuring = buildChain();
    try {
      const energies = await measureProgram(measuring.premix, totalSamples, {
        sampleRate: OUTPUT_SAMPLE_RATE,
        signal: options.signal,
        ...(options.onMeasure ? { onProgress: options.onMeasure } : {}),
      });
      loudness.gains = levelingGains(energies);
    } finally {
      await measuring.close();
    }
  }

  const leveling = options.sound !== "original" && loudness.gains ? new GainCurve(loudness.gains) : null;
  const chain = buildChain();
  const { fadeIn, fadeOut } = programFade(options.duration, options.fade);
  return {
    reader: masterReader(chain.premix, {
      leveling,
      limiter: new TruePeakLimiter(options.sound === "original" ? PLAIN_TRUE_PEAK : EDITKIN_LOUDNESS.truePeak),
      fadeIn,
      fadeOut,
      duration: options.duration,
      sampleRate: OUTPUT_SAMPLE_RATE,
    }),
    close: () => chain.close(),
  };
}
