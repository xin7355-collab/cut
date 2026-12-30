import { useSyncExternalStore } from "react";
import { appVersion, heavyStepRunning, localStore, startStep, type StepRecord } from "../lib/stepGuard";
import { VOICE_CHUNK, VOICE_STEP } from "./captionWords";
import { nextBatch, SlotCache, TILE, type StripWant } from "./filmstrip";
import type { StripSource } from "./filmstripFrames";
import { canvasOf, rasterizeImage, releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";

/**
 * 時間軸的縮圖與波形：一次只做一點點，從播放頭附近開始。
 *
 * 這是錦上添花的東西，不能搶別人的資源：正在播放、拉片段、捲動、輸出、存副本、分析時都先停下來；同一時間只開一支影片、解一批，
 * 縮圖全部放在一張固定大小的畫布上（約 6 MB），不會越用越多。
 * 畫到一半網頁被系統關掉的話，下次打開先不畫（holdStripsAfterCrash）：不然專案一打開又開始畫、又被關掉，一直重來。
 */

/** 每張縮圖存成幾個像素：畫面上 40 像素，螢幕一個像素有兩三個點。 */
const CELL = 80;
const COLUMNS = 16;
/** 最後一格不放縮圖，塗滿顏色當記號：畫布的內容有沒有被系統收掉，看它就知道。 */
const CELLS = COLUMNS * COLUMNS - 1;
/** 一次最多顧幾格：要比畫布放得下的少，不然畫好後面的就擠掉前面的，永遠畫不完。 */
const MAX_WANTS = 200;
/** 同一支影片一批解幾格（共用一個解碼器）。 */
const TILE_BATCH = 8;
/** 聲音一批量幾塊（一塊 10 秒）。 */
const SOUND_BATCH = 2;
/** 播放頭停住多久才開始：預覽要先跳到新的畫面。 */
const REST_MS = 250;
/** 有別的工作在忙時，隔多久再看一次。 */
const RETRY_MS = 500;
/** 沒有要做的了，影片檔再開著多久。 */
const KEEP_OPEN_MS = 4_000;
/** 同一支檔案壞掉幾次就不再試。 */
const MAX_FAILURES = 3;

export interface PictureWant extends StripWant {
  kind: "picture";
  linked: LinkedMedia;
  /** 這一格蓋住素材的幾秒：決定要不要解到剛好那一格。 */
  span: number;
}
export interface SoundWant extends StripWant {
  kind: "sound";
  linked: LinkedMedia;
  chunk: number;
}
type Want = PictureWant | SoundWant;

const ids = { picture: new WeakMap<File, number>(), sound: new WeakMap<File, number>() };
let lastId = 0;
function idOf(kind: Want["kind"], file: File): number {
  let id = ids[kind].get(file);
  if (id === undefined) {
    id = ++lastId;
    ids[kind].set(file, id);
  }
  return id;
}

export const pictureWant = (linked: LinkedMedia, time: number, span: number, at: number): PictureWant => ({ kind: "picture", file: idOf("picture", linked.file), linked, time, span, at });
export const soundWant = (linked: LinkedMedia, chunk: number, at: number): SoundWant => ({ kind: "sound", file: idOf("sound", linked.file), linked, chunk, time: chunk * VOICE_CHUNK, at });

const cache = new SlotCache(CELLS);
let sheet: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
let scratch: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
let levels: typeof import("./voiceMeter").levelsOf | null = null;

/** 每一段要的東西，各自更新。 */
const wanted = new Map<object, readonly Want[]>();
const failures = new WeakMap<File, number>();
const failedTiles = new Set<string>();
let focus = 0;
let restUntil = 0;
let holds = 0;
let running = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let abort: AbortController | null = null;
let opened: { file: File; source: StripSource } | null = null;
let closing: ReturnType<typeof setTimeout> | undefined;

const listeners = new Set<() => void>();
let version = 0;
let notifying = 0;
/** 畫好一格就通知，同一次畫面更新只通知一次。 */
function changed(): void {
  if (notifying) return;
  notifying = requestAnimationFrame(() => {
    notifying = 0;
    version += 1;
    for (const listener of listeners) listener();
  });
}

/** 有新的縮圖、波形好了：重畫。 */
export function useStripVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
}

/** 要這些縮圖或波形；回傳不要了的函式。 */
export function wantStrip(list: readonly Want[]): () => void {
  if (!list.length) return () => undefined;
  const owner = {};
  wanted.set(owner, list);
  schedule(REST_MS / 2);
  return () => wanted.delete(owner);
}

/** 播放頭在第幾秒：離它近的先做。它正在動（播放、捲動、錄旁白）就馬上停手，停住了再接著畫：手機同時解兩支影片，預覽會掉格。 */
export function restStrips(playhead: number): void {
  focus = playhead;
  restUntil = performance.now() + REST_MS;
  abort?.abort();
}

/** 拉片段頭尾的時候呼叫（播放頭沒動，但預覽一直在跳）：先停下來。回傳繼續的函式。 */
export function holdStrips(): () => void {
  holds += 1;
  abort?.abort();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    schedule(REST_MS);
  };
}

const cellAt = (slot: number) => [(slot % COLUMNS) * CELL, Math.floor(slot / COLUMNS) * CELL] as const;

/** 畫一張縮圖（或時間差不超過 limit 秒的另一張）；還沒有就回 false。 */
export function drawPicture(ctx: CanvasRenderingContext2D, file: File, time: number, limit: number, x: number, y: number): boolean {
  const slot = sheet ? cache.find(idOf("picture", file), time, limit) : null;
  if (!sheet || slot === null) return false;
  ctx.drawImage(sheet.canvas, ...cellAt(slot), CELL, CELL, x, y, TILE, TILE);
  return true;
}

/** 素材第 from～to 秒最大聲是多少（0～100）；還沒量、沒有聲音是 null。 */
export function loudestBetween(file: File, from: number, to: number): number | null {
  if (!levels) return null;
  let loudest: number | null = null;
  const last = Math.max(from, to - VOICE_STEP / 2);
  for (let time = Math.max(0, from); time <= last + 1e-9; time += VOICE_STEP) {
    const chunk = Math.floor(time / VOICE_CHUNK + 1e-9);
    const list = levels(file, chunk);
    if (!list) return null;
    loudest = Math.max(loudest ?? 0, list[Math.min(list.length - 1, Math.floor((time - chunk * VOICE_CHUNK) / VOICE_STEP + 1e-6))]!);
  }
  return loudest;
}

const tileKey = (want: Want) => `${want.file}|${Math.round(want.time * 1000)}`;

function pending(): Want[] {
  return [...wanted.values()].flat()
    .sort((a, b) => Math.abs(a.at - focus) - Math.abs(b.at - focus))
    .slice(0, MAX_WANTS)
    .filter((want) => {
      if ((failures.get(want.linked.file) ?? 0) >= MAX_FAILURES || failedTiles.has(tileKey(want))) return false;
      return want.kind === "picture" ? !cache.has(want.file, want.time) : levels?.(want.linked.file, want.chunk) === undefined;
    });
}

function schedule(delay: number): void {
  if (running) return;
  clearTimeout(timer);
  timer = setTimeout(() => void run(), delay);
}

async function run(): Promise<void> {
  if (running || held) return;
  running = true;
  clearTimeout(closing);
  let wait: number | null = null;
  try {
    for (;;) {
      const list = pending();
      if (!list.length) break;
      if (holds > 0) break;
      const resting = restUntil - performance.now();
      if (resting > 0 || heavyStepRunning() || document.visibilityState !== "visible") {
        wait = Math.max(resting, heavyStepRunning() || document.visibilityState !== "visible" ? RETRY_MS : 0);
        break;
      }
      const nearest = nextBatch(list, focus, 1)[0]!;
      abort = new AbortController();
      await (nearest.kind === "picture"
        ? makePictures(nextBatch(list, focus, TILE_BATCH) as PictureWant[], abort.signal)
        : measureSounds(nextBatch(list, focus, SOUND_BATCH) as SoundWant[], abort.signal));
      // 讓畫面、手指先動。
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    running = false;
    abort = null;
    if (wait !== null) schedule(wait);
    closing = setTimeout(close, KEEP_OPEN_MS);
  }
}

function close(): void {
  opened?.source.close();
  opened = null;
}

/** 畫進大畫布的那一格。 */
function paint(want: PictureWant, draw: (ctx: CanvasRenderingContext2D) => void): void {
  if (!sheet) {
    sheet = canvasOf({ width: COLUMNS * CELL, height: COLUMNS * CELL }, true);
    sheet.ctx.fillRect(...cellAt(CELLS), CELL, CELL);
  }
  scratch ??= canvasOf({ width: CELL, height: CELL }, true);
  scratch.ctx.clearRect(0, 0, CELL, CELL);
  scratch.ctx.imageSmoothingQuality = "medium";
  draw(scratch.ctx);
  const [x, y] = cellAt(cache.take(want.file, want.time));
  sheet.ctx.clearRect(x, y, CELL, CELL);
  sheet.ctx.drawImage(scratch.canvas, x, y);
  changed();
}

async function makePictures(batch: readonly PictureWant[], signal: AbortSignal): Promise<void> {
  const { linked } = batch[0]!;
  const { file, info } = linked;
  const step = startStep("strip", file.size, { what: info.kind === "image" ? "照片" : "影片" });
  let next = 0;
  try {
    if (info.kind === "image") {
      const [width, height] = [info.width ?? 1, info.height ?? 1];
      const raster = await rasterizeImage(file, file.name, { width: CELL, height: CELL }, Math.max(width, height) / Math.min(width, height));
      const { canvas } = raster;
      paint(batch[0]!, (ctx) => ctx.drawImage(canvas, (CELL - canvas.width) / 2, (CELL - canvas.height) / 2));
      releaseCanvas(canvas);
      return;
    }
    if (opened?.file !== file) {
      close();
      const { openStrip } = await import("./filmstripFrames");
      const source = await openStrip(linked);
      if (!source) {
        failures.set(file, MAX_FAILURES);
        return;
      }
      opened = { file, source };
    }
    await opened.source.read(batch, signal, (index, draw) => {
      paint(batch[index]!, draw);
      next = index + 1;
    });
    // 這幾個時間點解不出畫面（例如聲音比畫面長）：不要一直重試。
    if (!signal.aborted) for (const want of batch) if (!cache.has(want.file, want.time)) failedTiles.add(tileKey(want));
  } catch {
    // 檔案壞一段、解碼器出錯：跳過那一格繼續；一直壞的整支不畫，片段照樣是原本的色塊。
    failedTiles.add(tileKey(batch[Math.min(next, batch.length - 1)]!));
    failures.set(file, (failures.get(file) ?? 0) + 1);
    close();
  } finally {
    step.end();
  }
}

async function measureSounds(batch: readonly SoundWant[], signal: AbortSignal): Promise<void> {
  const { linked } = batch[0]!;
  const step = startStep("strip", linked.file.size, { what: "聲音" });
  try {
    const { levelsOf, measureChunks } = await import("./voiceMeter");
    levels = levelsOf;
    await measureChunks(linked, batch.map((want) => want.chunk), { signal, onChunk: changed });
  } catch {
    // 只有被叫停才會丟出來（讀不了的 measureChunks 自己記著）：等一下再接著量。
  } finally {
    step.end();
  }
}

const HOLD_KEY = "cut.stripHold";
let held = false;

/** 打開 App 時呼叫（main.tsx）：上次畫縮圖時網頁被關掉了，這一版就先不畫；換了新版再試（多半就是為了修這個）。 */
export function holdStripsAfterCrash(steps: readonly StepRecord[]): void {
  try {
    if (steps.some((step) => step.kind === "strip")) localStore()?.setItem(HOLD_KEY, appVersion());
    held = localStore()?.getItem(HOLD_KEY) === appVersion();
  } catch {
    held = steps.some((step) => step.kind === "strip");
  }
}

export const stripsHeld = (): boolean => held;

/** 使用者按「再試一次」。 */
export function retryStrips(): void {
  held = false;
  try {
    localStore()?.removeItem(HOLD_KEY);
  } catch {
    // 存不了：這次開著的期間照樣會畫。
  }
  changed();
  schedule(0);
}

// iPhone 把網頁放到背景一陣子後，可能收掉畫布的內容（畫布還在，但變成空白）：回到畫面時看一眼，不見了就重畫。
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !sheet) return;
    if (sheet.ctx.getImageData(...cellAt(CELLS), 1, 1).data[3] === 0) {
      cache.clear();
      sheet = null;
    }
    changed();
    schedule(REST_MS);
  });
}
