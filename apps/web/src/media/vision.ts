import { useSyncExternalStore } from "react";
import engineUrl from "@litertjs/core/wasm/litert_wasm_compat_internal.wasm?url";
import faceUrl from "./models/blaze_face_full_range.tflite?url";
import detectUrl from "./models/efficientdet_lite0_int8.tflite?url";
import segmentUrl from "./models/selfie_segmenter.tflite?url";
import { closerLook, joinMasks, MASK_SIZE, WHOLE, type PersonMask, type Region } from "./cutout";
import type { Face } from "./faces";
import type { SmallPicture } from "./footage";
import { releaseCanvas } from "./image";
import { DETECT_SIZE, type Detection } from "./people";
import type { Size } from "./placement";
import { within } from "./sideBySide";
import type { FrameSource, Paint } from "./stage";
import type { Rect } from "./transitions";
import type { VisionModel, VisionReply, VisionRequest } from "./visionWorker";
import { downloadFile } from "../lib/download";

/**
 * 在手機上看畫面的 AI：人在哪（去背）、畫面裡有誰（畫面跟著人走）、臉在哪（馬賽克）。
 * 引擎和模型用到才下載，下載過就留在手機上（sw.ts）；畫面只在這支手機上處理，不上傳。
 * 計算在背景執行緒（visionWorker.ts）；一分鐘沒用到就整個關掉：WebAssembly 的記憶體只會長不會縮，關掉才會還給手機。
 */

/** 檔案多大（位元組）：下載進度、檢查有沒有收完整。單元測試會和真的檔案核對。 */
export const VISION_FILES: Readonly<Record<"engine" | VisionModel, { url: string; size: number }>> = {
  engine: { url: engineUrl, size: 10_948_854 },
  segment: { url: segmentUrl, size: 249_537 },
  detect: { url: detectUrl, size: 4_602_795 },
  face: { url: faceUrl, size: 1_083_786 },
};

/** 說明寫在訊息裡，直接給使用者看。 */
export class VisionError extends Error {
  override name = "VisionError";
}

/** idle：還沒用到。ready：下載好了，隨時能用（閒置太久關掉的也算，下次用到馬上就能再開）。 */
export type VisionStatus =
  | { state: "idle" }
  | { state: "ready" }
  /** fraction：下載了幾成；1 是下載完、正在啟動。 */
  | { state: "loading"; fraction: number }
  | { state: "failed"; message: string };

const IDLE: VisionStatus = { state: "idle" };
const statuses: Record<VisionModel, VisionStatus> = { segment: IDLE, detect: IDLE, face: IDLE };
const listeners = new Set<() => void>();

function setStatus(model: VisionModel, status: VisionStatus): void {
  statuses[model] = status;
  listeners.forEach((listener) => listener());
}

export function visionStatus(model: VisionModel): VisionStatus {
  return statuses[model];
}

export function onVisionStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useVisionStatus(model: VisionModel): VisionStatus {
  return useSyncExternalStore(onVisionStatus, () => statuses[model]);
}

/** 失敗之後使用者按「再試一次」：下次用到時重新來過。 */
export function retryVision(model: VisionModel): void {
  if (statuses[model].state === "failed") setStatus(model, IDLE);
}

const IDLE_MS = 60_000;
/** 啟動引擎、算一格最多等多久：再久就是卡住了，不要讓輸出永遠停在那裡。 */
const START_TIMEOUT_MS = 90_000;
const JOB_TIMEOUT_MS = 30_000;

interface Job {
  resolve: (reply: VisionReply & { ok: true }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 一個開著的背景執行緒。出過錯就整個丟掉、下次開新的：引擎壞掉之後裡面的記憶體不能信。 */
class Session {
  readonly jobs = new Map<number, Job>();
  readonly models = new Map<VisionModel, Promise<void>>();
  readonly loaded = { engine: 0, segment: 0, detect: 0, face: 0 };
  engine: Promise<void> | null = null;
  private readonly worker = new Worker(new URL("./visionWorker.ts", import.meta.url), { type: "module", name: "vision" });
  private sequence = 0;
  private rest: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<VisionReply>) => {
      const job = this.jobs.get(data.id);
      if (!job) return;
      this.done(data.id, job);
      if (data.ok) job.resolve(data);
      else job.reject(new Error(data.message));
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.stop(event.message || "背景執行緒載入失敗");
    };
  }

  ask(request: VisionRequest extends infer R ? (R extends VisionRequest ? Omit<R, "id"> : never) : never, transfer: Transferable[], timeout = JOB_TIMEOUT_MS): Promise<VisionReply & { ok: true }> {
    clearTimeout(this.rest);
    return new Promise((resolve, reject) => {
      if (this.stopped) {
        reject(new Error("已經關閉"));
        return;
      }
      const id = ++this.sequence;
      this.jobs.set(id, { resolve, reject, timer: setTimeout(() => this.stop(`等了 ${timeout / 1000} 秒沒有回應`), timeout) });
      this.worker.postMessage({ ...request, id } as VisionRequest, transfer);
    });
  }

  private done(id: number, job: Job): void {
    clearTimeout(job.timer);
    this.jobs.delete(id);
    clearTimeout(this.rest);
    if (!this.jobs.size) this.rest = setTimeout(() => this.stop(null), IDLE_MS);
  }

  /** 關掉背景執行緒。reason 是 null：只是閒置太久，不是壞掉。 */
  stop(reason: string | null): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.rest);
    this.worker.terminate();
    if (session === this) session = null;
    for (const job of this.jobs.values()) {
      clearTimeout(job.timer);
      job.reject(new Error(reason ?? "已經關閉"));
    }
    this.jobs.clear();
    releaseBoards();
  }
}

let session: Session | null = null;

/** 下載引擎或模型的說法（錯誤訊息用）。 */
const NEEDED = "去背、找人、找臉要用的程式";
/** 關掉後再開通常不到一秒（檔案都在手機上）：這段時間不要閃一下「下載中」。 */
const QUIET_RESTART_MS = 1_000;

async function load(current: Session, model: VisionModel): Promise<void> {
  const total = VISION_FILES.engine.size + VISION_FILES[model].size;
  const quietUntil = statuses[model].state === "ready" ? performance.now() + QUIET_RESTART_MS : 0;
  const report = () => {
    if (performance.now() >= quietUntil) setStatus(model, { state: "loading", fraction: Math.min(1, (current.loaded.engine + current.loaded[model]) / total) });
  };
  const get = (name: "engine" | VisionModel) => downloadFile(VISION_FILES[name].url, {
    what: NEEDED,
    size: VISION_FILES[name].size,
    onBytes: (loaded) => {
      current.loaded[name] = loaded;
      report();
    },
  });
  report();
  try {
    // 引擎只要一份：兩個模型都要用時，後來的等先來的下載好。
    current.engine ??= get("engine").then(async ({ buffer }) => void (await current.ask({ type: "engine", bytes: buffer }, [buffer], START_TIMEOUT_MS)));
    await current.engine;
    const { buffer } = await get(model);
    await current.ask({ type: "model", model, bytes: buffer }, [buffer], START_TIMEOUT_MS);
    setStatus(model, { state: "ready" });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = reason.includes(NEEDED)
      ? reason
      : `這支手機沒辦法啟動去背、找人、找臉的 AI：關掉其他分頁和 App 後再試一次（iOS 要 16.4 以上）。（${reason}）`;
    current.stop(reason);
    setStatus(model, { state: "failed", message });
    throw new VisionError(message, { cause: error });
  }
}

/** 準備好這個模型（下載、啟動）；已經好了馬上回來。失敗時丟出可以給使用者看的說明。 */
export async function prepareVision(model: VisionModel): Promise<void> {
  await ready(model);
}

async function ready(model: VisionModel): Promise<Session> {
  const current = (session ??= new Session());
  let loading = current.models.get(model);
  if (!loading) {
    loading = load(current, model);
    current.models.set(model, loading);
  }
  await loading;
  return current;
}

/** 算一格；算到一半出錯（記憶體不夠最常見）就整個重來，並說明可以怎麼做。 */
async function compute<T>(model: VisionModel, work: (current: Session) => Promise<T>): Promise<T> {
  const current = await ready(model);
  try {
    return await work(current);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `看畫面的 AI 算到一半停了，可能是手機記憶體不夠：關掉其他分頁和 App 後再試一次。（${reason}）`;
    current.stop(reason);
    setStatus(model, { state: "failed", message });
    throw new VisionError(message, { cause: error });
  }
}

/** 縮小畫面用的兩張畫布：先在顯示晶片上縮成兩倍大、再縮成要的大小並讀出來。一次縮到底會漏掉中間的像素，畫面一動遮罩就會閃。 */
const boards = new Map<number, { large: CanvasRenderingContext2D; small: CanvasRenderingContext2D }>();

function boardOf(size: number) {
  let board = boards.get(size);
  if (!board) {
    const open = (side: number, read: boolean) => {
      const canvas = document.createElement("canvas");
      canvas.width = side;
      canvas.height = side;
      const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: read });
      if (!ctx) throw new Error("瀏覽器不讓網頁建立畫布");
      ctx.imageSmoothingQuality = "medium";
      return ctx;
    };
    board = { large: open(size * 2, false), small: open(size, true) };
    boards.set(size, board);
  }
  return board;
}

function releaseBoards(): void {
  for (const { large, small } of boards.values()) {
    releaseCanvas(large.canvas);
    releaseCanvas(small.canvas);
  }
  boards.clear();
}

/** 把整張畫面畫在 size 見方的格子裡的 at 這個位置，讀出 RGBA。超出格子的裁掉，沒畫到的是黑的。 */
function pixelsOf(paint: Paint, size: number, at: Rect): Uint8ClampedArray<ArrayBuffer> {
  const { large, small } = boardOf(size);
  large.clearRect(0, 0, size * 2, size * 2);
  paint(large, { x: at.x * 2, y: at.y * 2, width: at.width * 2, height: at.height * 2 });
  small.drawImage(large.canvas, 0, 0, size, size);
  return small.getImageData(0, 0, size, size).data;
}

async function maskOf(current: Session, picture: FrameSource, region: Region): Promise<PersonMask> {
  const width = MASK_SIZE / region.width;
  const height = MASK_SIZE / region.height;
  const at = { x: -region.x * width, y: -region.y * height, width, height };
  // 遮罩裡的顏色是修邊時和畫出來的畫面比對用的：AI 看沒遮的，顏色要用遮好的那一份，不然臉的邊緣對不上，還會補回原本的顏色。
  const shown = picture.unmasked && pixelsOf(picture.draw, MASK_SIZE, at);
  const { buffer } = pixelsOf(picture.unmasked ?? picture.draw, MASK_SIZE, at);
  const { pixels } = await current.ask({ type: "segment", pixels: buffer }, [buffer]);
  const mask = new Uint8ClampedArray(pixels!);
  if (!shown) return { pixels: mask, region };
  for (let index = 3; index < shown.length; index += 4) shown[index] = mask[index]!;
  return { pixels: shown, region };
}

/** area 這一塊裡人在哪：先看一整塊，人小的話把那裡放大再看一次（cutout.ts closerLook）。 */
async function lookAt(current: Session, picture: FrameSource, area: Region): Promise<PersonMask> {
  const first = await maskOf(current, picture, area);
  const closer = closerLook(first, (picture.width * area.width) / (picture.height * area.height));
  return closer ? maskOf(current, picture, within(closer, area)) : first;
}

/** 這一格裡人在哪。picture 在算完之前要一直畫得出同一格。 */
export function personIn(picture: FrameSource): Promise<PersonMask> {
  return compute("segment", async (current) => {
    const looks: PersonMask[] = [];
    for (const cell of picture.cells ?? [WHOLE]) looks.push(await lookAt(current, picture, cell));
    return looks.length === 1 ? looks[0]! : joinMasks(looks);
  });
}

/** 要多確定才算看到人（貓狗）。 */
const SURE = 0.4;

/** 縮進 DETECT_SIZE 見方的一格（靠左上，其餘是黑的）：找人、判斷有沒有換鏡頭都看這個。 */
export interface Glimpse extends Size {
  /** RGBA，一列 DETECT_SIZE 點。 */
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

export function glimpseOf(picture: FrameSource): Glimpse {
  const scale = DETECT_SIZE / Math.max(picture.width, picture.height);
  const content = { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) };
  return { pixels: pixelsOf(picture.draw, DETECT_SIZE, { x: 0, y: 0, ...content }), ...content };
}

/** 這一格裡有誰、在哪裡。 */
export function peopleIn({ pixels, width, height }: Glimpse): Promise<Detection[]> {
  return compute("detect", async (current) => {
    const copy = pixels.slice().buffer;
    const { found } = await current.ask({ type: "detect", pixels: copy, content: { width, height }, threshold: SURE }, [copy]);
    return found!;
  });
}

/** 這一格裡臉在哪裡，看 areas 這幾塊。pixels 是整張縮小的畫面（RGBA），會交給背景執行緒，之後就不能再用。 */
export function facesIn({ pixels, width, height }: SmallPicture, areas: readonly Rect[]): Promise<Face[]> {
  return compute("face", async (current) => (await current.ask({ type: "face", pixels: pixels.buffer, size: { width, height }, areas }, [pixels.buffer])).faces!);
}
