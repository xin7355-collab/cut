/**
 * 看畫面的背景執行緒：人在哪（去背用的遮罩）、畫面裡有誰（畫面跟著人走）、臉在哪（馬賽克）。
 * 只做計算、不連網：引擎與模型由主畫面下載好交過來（vision.ts），畫面只在這支手機上處理。
 *
 * 引擎是 LiteRT（TensorFlow Lite 的網頁版），只用 CPU：
 * - 用「相容版」：一般版要的指令（relaxed SIMD）Safari 還沒有，會整個載不起來。
 * - 不用顯示晶片：iPhone 上一格大約十毫秒就夠快了，而且去背、調色已經在用顯示晶片，再多一個容易被系統收回。
 */
import { loadAndCompile, loadLiteRt, Tensor, type CompiledModel } from "@litertjs/core";
import createEngine from "@litertjs/core/wasm/litert_wasm_compat_internal.js";
import { MASK_SIZE } from "./cutout";
import { FACE_SIZE, facesOf, mergeFaces, shrunk, type Face } from "./faces";
import { DETECT_SIZE, detectionsOf, type Detection } from "./people";
import type { Size } from "./placement";
import type { Rect } from "./transitions";

export type VisionModel = "segment" | "detect" | "face";

export type VisionRequest = { id: number } & (
  | { type: "engine"; bytes: ArrayBuffer }
  | { type: "model"; model: VisionModel; bytes: ArrayBuffer }
  /** 一張 MASK_SIZE 見方的畫面（RGBA）；還回來時透明度換成「有多像人」。 */
  | { type: "segment"; pixels: ArrayBuffer }
  /** 一張 DETECT_SIZE 見方的畫面，畫面內容在左上角、佔 content 這麼大。 */
  | { type: "detect"; pixels: ArrayBuffer; content: Size; threshold: number }
  /** 整張畫面（RGBA），和要一塊一塊看的地方。 */
  | { type: "face"; pixels: ArrayBuffer; size: Size; areas: readonly Rect[] }
);

export type VisionReply = { id: number } & ({ ok: true; pixels?: ArrayBuffer; found?: Detection[]; faces?: Face[] } | { ok: false; message: string });

interface WorkerScope {
  postMessage(message: VisionReply, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<VisionRequest>) => void): void;
  /** 引擎的載入程式從這三個全域變數拿東西（@litertjs/wasm-utils）。 */
  importScripts: (url: string) => void;
  ModuleFactory?: typeof createEngine;
  Module?: Record<string, unknown>;
}

const scope = globalThis as unknown as WorkerScope;
const models = new Map<VisionModel, CompiledModel>();
/** 引擎最後說的幾句話：出錯時附上，平常不印出來（它連正常啟動都寫在錯誤輸出）。 */
const said: string[] = [];

async function startEngine(bytes: ArrayBuffer): Promise<void> {
  const say = (line: unknown) => {
    said.push(String(line));
    said.splice(0, said.length - 3);
  };
  // 引擎一啟動就會去要 WebGPU，沒辦法叫它不要：不用顯示晶片，乾脆讓它看不到。它找不到時會在主控台留警告，也一起收下來。
  Object.defineProperty(navigator, "gpu", { value: undefined, configurable: true });
  const { warn } = console;
  console.warn = (...parts: unknown[]) => say(parts.join(" "));
  // 它的載入程式要用 importScripts 抓自己的 JS，在模組背景執行緒裡不能用：JS 已經打包在這裡，直接給它。
  scope.importScripts = () => {
    scope.ModuleFactory = createEngine;
  };
  const started = new Promise<void>((resolve, reject) => {
    scope.Module = {
      print: say,
      printErr: say,
      // 主畫面已經把引擎下載好了（有進度、會重試）：直接用那一份，不要讓它自己再抓一次。
      // 啟動失敗（記憶體不夠、手機太舊）時它不會說，只會一直等：這裡自己回報。
      instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
        WebAssembly.instantiate(bytes, imports).then(({ instance, module }) => done(instance, module), reject);
        return {};
      },
    };
    loadLiteRt("engine.js").then(() => resolve(), reject);
  });
  await started.finally(() => {
    console.warn = warn;
  });
}

async function run<T>(name: VisionModel, input: Tensor, read: (outputs: Tensor[]) => Promise<T>): Promise<T> {
  const model = models.get(name);
  let outputs: Tensor[] = [];
  try {
    if (!model) throw new Error(`還沒載入「${name}」的模型`);
    outputs = await model.run([input]);
    return await read(outputs);
  } finally {
    // 這些佔的是引擎自己的記憶體，不會自動回收：一格漏掉幾 MB 的話，幾秒就把網頁撐爆。
    input.delete();
    outputs.forEach((output) => output.delete());
  }
}

async function segment(pixels: Uint8ClampedArray<ArrayBuffer>): Promise<void> {
  const input = new Float32Array(MASK_SIZE * MASK_SIZE * 3);
  for (let index = 0, at = 0; index < pixels.length; index += 4) {
    input[at++] = pixels[index]! / 255;
    input[at++] = pixels[index + 1]! / 255;
    input[at++] = pixels[index + 2]! / 255;
  }
  await run("segment", new Tensor(input, [1, MASK_SIZE, MASK_SIZE, 3]), async ([output]) => {
    const level = await output!.data();
    if (level.length !== MASK_SIZE * MASK_SIZE) throw new Error("去背模型的輸出大小不對");
    for (let index = 0; index < level.length; index += 1) pixels[index * 4 + 3] = level[index]! * 255;
  });
}

function detect(pixels: Uint8Array, content: Size, threshold: number): Promise<Detection[]> {
  const input = new Uint8Array(DETECT_SIZE * DETECT_SIZE * 3);
  for (let index = 0, at = 0; index < pixels.length; index += 4) {
    input[at++] = pixels[index]!;
    input[at++] = pixels[index + 1]!;
    input[at++] = pixels[index + 2]!;
  }
  return run("detect", new Tensor(input, [1, DETECT_SIZE, DETECT_SIZE, 3]), async (outputs) => {
    const [scores = [], boxes = []] = await Promise.all(outputs.map((output) => output.data()));
    return detectionsOf({ scores, boxes, ...content }, threshold);
  });
}

async function faces(pixels: Uint8Array, size: Size, areas: readonly Rect[]): Promise<Face[]> {
  const found: Face[] = [];
  for (const area of areas) {
    found.push(...await run("face", new Tensor(shrunk(pixels, size, area), [1, FACE_SIZE, FACE_SIZE, 3]), async (outputs) => {
      const [first, second] = await Promise.all(outputs.map((output) => output.data()));
      // 兩個輸出的順序看模型檔，認大小：位置一筆 16 個數字，分數一筆一個。
      const [numbers, scores] = first!.length > second!.length ? [first!, second!] : [second!, first!];
      return facesOf(numbers, scores, area, size);
    }));
  }
  return mergeFaces(found);
}

async function answer(request: VisionRequest): Promise<{ reply: VisionReply; transfer: Transferable[] }> {
  const { id } = request;
  switch (request.type) {
    case "engine":
      await startEngine(request.bytes);
      return { reply: { id, ok: true }, transfer: [] };
    case "model":
      models.set(request.model, await loadAndCompile(new Uint8Array(request.bytes), { accelerator: "wasm" }));
      return { reply: { id, ok: true }, transfer: [] };
    case "segment":
      await segment(new Uint8ClampedArray(request.pixels));
      return { reply: { id, ok: true, pixels: request.pixels }, transfer: [request.pixels] };
    case "detect":
      return { reply: { id, ok: true, found: await detect(new Uint8Array(request.pixels), request.content, request.threshold) }, transfer: [] };
    case "face":
      return { reply: { id, ok: true, faces: await faces(new Uint8Array(request.pixels), request.size, request.areas) }, transfer: [] };
  }
}

/** 一件一件做：同一個模型不能同時跑兩格。 */
let last: Promise<unknown> = Promise.resolve();
scope.addEventListener("message", ({ data }) => {
  last = last.then(async () => {
    try {
      const { reply, transfer } = await answer(data);
      scope.postMessage(reply, transfer);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      scope.postMessage({ id: data.id, ok: false, message: [message, ...said].join("；") });
    }
  });
});
