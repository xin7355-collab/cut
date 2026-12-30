/**
 * 人聲降噪：RNNoise（Xiph.Org／Mozilla 的神經網路降噪，BSD 授權），用 @sapphi-red/web-noise-suppressor 附的 wasm（SIMD 版）。
 * 只處理人聲那一路（背景音樂不經過）：雙聲道先混成單聲道再降噪，兩邊放一樣的結果（手機錄的人聲本來就在正中間）。
 * 每 480 個樣本（10 毫秒）一格；輸出比輸入晚 960 個樣本（湊滿一格 480＋演算法本身 480），由 audioChain 的 alignedReader 補回。
 * 一份 wasm 執行環境約 16 MB：一次輸出共用一份（先量響度、再輸出各開一個降噪狀態），用完交給垃圾回收。
 */
import rnnoiseUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import { alignedReader, type AudioReader, type DelayedProcessor } from "./audioChain";

const FRAME = 480;
/**
 * 先拿開頭 5 秒暖身再從頭處理：剛建立的 RNNoise 要好幾秒才認得出持續的噪音
 * （實測白噪音：一開始只小 2 dB、4 秒後才小 12 dB；先暖身 5 秒，第一秒就小 19 dB 以上）。有講話時暖不暖身結果一樣。
 */
const WARMUP_FRAMES = 5 * 48_000;
/** RNNoise 吃 16 位元整數的大小（±32768），輸入輸出都要換算。 */
const SCALE = 32_767;

interface RnnoiseExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  emscripten_stack_init?(): void;
  rnnoise_get_frame_size(): number;
  rnnoise_create(model: number): number;
  rnnoise_destroy(state: number): void;
  rnnoise_process_frame(state: number, output: number, input: number): number;
  malloc(bytes: number): number;
  free(pointer: number): void;
}

export class DenoiseError extends Error {}

let compiled: Promise<WebAssembly.Module> | null = null;

async function download(url: string): Promise<WebAssembly.Module> {
  // 同網站的 157 KB 小檔（離線快取裡也有）：失敗多半是網路剛好斷一下，隔 1、2 秒再試，三次都不行才放棄。
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    try {
      const response = await fetch(url);
      if (!response.ok) throw new DenoiseError(`HTTP ${response.status}`);
      // 不用 compileStreaming：伺服器給的檔案類型不是 application/wasm 時它會直接失敗；整個檔案也才 157 KB。
      return await WebAssembly.compile(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
    }
  }
  throw new DenoiseError(`下載降噪模組失敗（${lastError instanceof Error ? lastError.message : String(lastError)}）`);
}

/** 第一次用到才下載、編譯，同一個網頁之後重複使用；失敗了下次再試。 */
function compileFromNetwork(): Promise<WebAssembly.Module> {
  compiled ??= download(new URL(rnnoiseUrl, location.href).href).catch((error: unknown) => {
    compiled = null;
    throw error;
  });
  return compiled;
}

export class Denoiser {
  private constructor(private readonly wasm: RnnoiseExports) {}

  /** module 不給就從網站下載（測試直接給 node_modules 裡的檔案編譯出來的 module）。 */
  static async create(module?: WebAssembly.Module): Promise<Denoiser> {
    const wasmModule = module ?? (await compileFromNetwork());
    let memory: WebAssembly.Memory | null = null;
    const instance = await WebAssembly.instantiate(wasmModule, {
      env: {
        emscripten_memcpy_big: (dest: number, src: number, count: number) => {
          new Uint8Array(memory!.buffer).copyWithin(dest >>> 0, src >>> 0, (src >>> 0) + (count >>> 0));
        },
        emscripten_resize_heap: (requested: number) => {
          const pages = Math.ceil(((requested >>> 0) - memory!.buffer.byteLength) / 65_536);
          try {
            if (pages > 0) memory!.grow(pages);
            return 1;
          } catch {
            return 0;
          }
        },
        __assert_fail: () => {
          throw new DenoiseError("降噪模組內部檢查失敗");
        },
      },
    });
    const wasm = instance.exports as unknown as RnnoiseExports;
    memory = wasm.memory;
    wasm.emscripten_stack_init?.();
    wasm.__wasm_call_ctors();
    if (wasm.rnnoise_get_frame_size() !== FRAME) throw new DenoiseError("降噪模組的版本不對（每格不是 480 個樣本）");
    return new Denoiser(wasm);
  }

  /**
   * 一條獨立的降噪（自己的狀態）：先量響度、再輸出時各用一條，兩次的結果才會一模一樣。
   * onVoice：每 10 毫秒回報一次「有沒有人在講話」（0～1）。
   */
  createProcessor(onVoice?: (chance: number) => void): DenoiseProcessor {
    return new DenoiseProcessor(this.wasm, onVoice);
  }
}

export class DenoiseProcessor implements DelayedProcessor {
  readonly latency = 2 * FRAME;
  private state: number;
  private readonly input: number;
  private readonly output: number;
  private readonly pending = new Float32Array(FRAME);
  private pendingLength = 0;
  /** 降噪好、還沒交出去的樣本；開頭先放一格 0（湊格子的延遲），之後交出去的數量永遠夠。 */
  private queue = new Float32Array(8 * FRAME);
  private queueStart = 0;
  private queueEnd = FRAME;

  constructor(private readonly wasm: RnnoiseExports, private readonly onVoice?: (chance: number) => void) {
    this.state = wasm.rnnoise_create(0);
    this.input = wasm.malloc(FRAME * 4);
    this.output = wasm.malloc(FRAME * 4);
    if (!this.state || !this.input || !this.output) throw new DenoiseError("降噪模組的記憶體不夠");
  }

  process(channels: readonly Float32Array[]): Float32Array[] {
    if (!this.state) throw new DenoiseError("降噪已經關掉了");
    const left = channels[0]!;
    const right = channels[1] ?? left;
    const frames = left.length;
    for (let index = 0; index < frames; index += 1) {
      this.pending[this.pendingLength] = (left[index]! + right[index]!) / 2;
      this.pendingLength += 1;
      if (this.pendingLength === FRAME) {
        this.runFrame();
        this.pendingLength = 0;
      }
    }
    const out = this.queue.slice(this.queueStart, this.queueStart + frames);
    this.queueStart += frames;
    return [out, out.slice()];
  }

  close(): void {
    if (!this.state) return;
    this.wasm.rnnoise_destroy(this.state);
    this.wasm.free(this.input);
    this.wasm.free(this.output);
    this.state = 0;
  }

  private runFrame(): void {
    // 每格都重新取 view：wasm 的記憶體長大時，舊的 view 會失效。
    const input = new Float32Array(this.wasm.memory.buffer, this.input, FRAME);
    for (let index = 0; index < FRAME; index += 1) input[index] = this.pending[index]! * SCALE;
    // 先算完再回報：寫成 onVoice?.(算) 的話，沒有人要聽回報時整個就不會算。
    const voice = this.wasm.rnnoise_process_frame(this.state, this.output, this.input);
    this.onVoice?.(voice);
    const output = new Float32Array(this.wasm.memory.buffer, this.output, FRAME);
    this.reserve(FRAME);
    for (let index = 0; index < FRAME; index += 1) {
      const value = output[index]! / SCALE;
      this.queue[this.queueEnd + index] = Number.isFinite(value) ? value : 0;
    }
    this.queueEnd += FRAME;
  }

  /** 交出去的樣本不再留：空間不夠時先把還沒交的搬到最前面，還不夠才換大一點的陣列（一次讀 1 秒約 200 KB）。 */
  private reserve(count: number): void {
    if (this.queueEnd + count <= this.queue.length) return;
    const used = this.queueEnd - this.queueStart;
    if (used + count <= this.queue.length) {
      this.queue.copyWithin(0, this.queueStart, this.queueEnd);
    } else {
      const grown = new Float32Array(Math.max(2 * this.queue.length, used + count));
      grown.set(this.queue.subarray(this.queueStart, this.queueEnd));
      this.queue = grown;
    }
    this.queueStart = 0;
    this.queueEnd = used;
  }
}

/**
 * 降噪後的人聲（已和時間軸對齊）。開頭最多 5 秒先送進去暖身（結果丟掉），再從頭正式處理；
 * 暖身的那段先留著（5 秒雙聲道約 2 MB），正式處理時先用它，之後才接著向 source 讀。
 * programFrames 是整支的長度：比 5 秒短的影片只拿整支暖身——暖身讀到片尾之後的靜音，剛認得的噪音就忘了。
 */
export function denoisedReader(source: AudioReader, processor: DenoiseProcessor, programFrames: number): AudioReader {
  const warmupFrames = Math.max(0, Math.min(WARMUP_FRAMES, programFrames));
  let warmedUp = false;
  let replay: Float32Array[] | null = null;
  let offset = 0;
  const replayed: AudioReader = {
    async read(frames) {
      if (!warmedUp) {
        warmedUp = true;
        replay = await source.read(warmupFrames);
        processor.process(replay);
      }
      if (!replay) return source.read(frames);
      const fromReplay = Math.min(frames, replay[0]!.length - offset);
      const head = replay.map((channel) => channel.slice(offset, offset + fromReplay));
      offset += fromReplay;
      if (offset >= replay[0]!.length) replay = null;
      if (fromReplay === frames) return head;
      const tail = await source.read(frames - fromReplay);
      return head.map((channel, index) => {
        const joined = new Float32Array(frames);
        joined.set(channel);
        joined.set(tail[index] ?? tail[0]!, fromReplay);
        return joined;
      });
    },
  };
  return alignedReader(replayed, processor);
}
