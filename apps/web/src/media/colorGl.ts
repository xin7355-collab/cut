import type { ColorValues } from "@cut/editor-core";
import { applyLut, buildLut, gradeKey, LUT_SIZE } from "./color";
import { brighten, cutPixels, type Cut } from "./cutout";
import { CutProgram } from "./cutoutGl";
import { bindTriangle, LOOK_UP, programOf, textureOf } from "./glProgram";
import { releaseCanvas } from "./image";

/** 一組調色值的 3D 色彩表（color.ts buildLut）。 */
export interface GradeLut {
  key: string;
  data: Uint8Array;
}

const LUT_CACHE_LIMIT = 6;
const lutCache = new Map<string, GradeLut>();

/**
 * 同一組調色值只算一次色彩表（約 550 KB、手機上幾十毫秒）：預覽來回切片段、輸出時一段接一段都會重複用到。
 * 最多留 6 組，最久沒用的先丟，不讓微調時一直累積。
 */
export function lutFor(grade: ColorValues): GradeLut {
  const key = gradeKey(grade);
  const cached = lutCache.get(key);
  if (cached) {
    lutCache.delete(key);
    lutCache.set(key, cached);
    return cached;
  }
  const lut = { key, data: buildLut(grade) };
  lutCache.set(key, lut);
  if (lutCache.size > LUT_CACHE_LIMIT) lutCache.delete(lutCache.keys().next().value!);
  return lut;
}

const GRADE_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D source;
uniform sampler3D lut;
in vec2 uv;
out vec4 color;
${LOOK_UP}
void main() {
  vec4 pixel = texture(source, uv);
  color = vec4(lookUp(lut, pixel.rgb), pixel.a);
}`;

/**
 * 用顯示晶片（WebGL2）把一張畫布套上色彩表、去背（綠幕、人像），畫進不顯示的畫布，再由呼叫的一方貼回去。預覽和輸出都用它。
 * 來源一律是 2D 畫布（不是 <video> 或影格）：2D 畫布已經照影片的旋轉資訊轉正，直接上傳影片時有些瀏覽器會忽略旋轉。
 * iPhone 記憶體吃緊時系統會收回 WebGL：draw 回傳 false，呼叫的一方改用 CPU 算。
 */
class ColorGrader {
  private lutKey: string | null = null;
  private lostFlag = false;
  /** 用到去背才編譯；null 是這支手機編不起來。 */
  private cutter: CutProgram | null | undefined;

  private constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
    private readonly grader: WebGLProgram,
    private readonly sourceTexture: WebGLTexture,
    private readonly lutTexture: WebGLTexture,
  ) {
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.lostFlag = true;
    });
  }

  /** 建立失敗（瀏覽器沒有 WebGL2、或已經開太多）時是 null。 */
  static create(): ColorGrader | null {
    const canvas = document.createElement("canvas");
    // preserveDrawingBuffer：畫完之後還要用 drawImage 把結果貼到輸出畫布，不能讓瀏覽器清掉。
    // 顏色先乘透明度（premultipliedAlpha）：和 2D 畫布裡存的一樣，貼過去時瀏覽器不用再換算；沒去背時透明度都是 1，沒有差別。
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) return null;
    const grader = programOf(gl, GRADE_SHADER, { source: 0, lut: 1 });
    const sourceTexture = textureOf(gl, gl.TEXTURE_2D, 0);
    const lutTexture = textureOf(gl, gl.TEXTURE_3D, 1);
    if (!grader || !sourceTexture || !lutTexture) return null;
    bindTriangle(gl);
    return new ColorGrader(canvas, gl, grader, sourceTexture, lutTexture);
  }

  private get lost(): boolean {
    return this.lostFlag || this.gl.isContextLost();
  }

  /** 把 source 原樣大小畫一份、去背、套上色彩表，結果在 this.canvas（只有去背時才會透明）。失敗（WebGL 被收回）回傳 false。 */
  draw(source: HTMLCanvasElement, lut: GradeLut | null, cut: Cut | null): boolean {
    const gl = this.gl;
    if (this.lost) return false;
    const { width, height } = source;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const firstCut = cut !== null && this.cutter === undefined;
    if (firstCut) this.cutter = CutProgram.create(gl);
    if (cut && !this.cutter) return false;
    gl.viewport(0, 0, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    // 2D 畫布裡的顏色本來就乘過透明度：要它照原樣給，不然瀏覽器得一點一點換算回去（Safari 在 CPU 上做，每格要好幾毫秒）。
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const newLut = lut !== null && this.lutKey !== lut.key;
    if (newLut) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data);
      this.lutKey = lut.key;
    }
    if (cut) this.cutter!.use(cut, lut !== null);
    else gl.useProgram(this.grader);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // getError 會讓顯示晶片停下來等：只在換色彩表、第一次去背時檢查（壞掉的 WebGL 實作通常第一次就出錯），不是每一格。
    if ((newLut || firstCut) && gl.getError() !== gl.NO_ERROR) {
      this.lutKey = null;
      return false;
    }
    return !this.lost;
  }

  /** 釋放顯示晶片的資源（iPhone 同時能開的 WebGL 數量有限）。 */
  dispose(): void {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}

/**
 * 一格一格調色、去背：能用顯示晶片就用（ColorGrader），建立失敗或被系統收回就改用 CPU（applyLut、cutPixels），結果一樣、只是比較慢。
 * 用法：在 begin() 給的 2D 畫布上畫好原始畫面（已轉正、縮放好），再呼叫 finish() 拿到處理好的畫布，
 * 下一次 begin() 之前要用掉（之後會被覆蓋）。輸出與預覽共用。
 */
export class FrameGrader {
  /** null：已改用 CPU。 */
  private gpu: ColorGrader | null;
  private layer: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  /** 現在這張畫布是怎麼開的：給 CPU 用的、能透明的，兩種都要重開才能換。 */
  private layerFor = { cpu: false, clear: false };
  private onCpu: (() => void) | undefined;

  /** onCpu：改用 CPU 時呼叫一次（輸出要在完成畫面說明為什麼比較慢）；建立當下就不能用顯示晶片的話，在建構時就會呼叫。 */
  constructor(onCpu?: () => void) {
    this.onCpu = onCpu;
    this.gpu = ColorGrader.create();
    if (!this.gpu) this.fallBack();
  }

  /** 已經改用 CPU 計算（呼叫的一方可以降低解析度或頻率）。 */
  get cpu(): boolean {
    return this.gpu === null;
  }

  /** 一張 width×height 的 2D 畫布，給呼叫的一方畫原始畫面：底是黑的；要去背（clear）時底是透明的，畫面外面就不會變成一塊黑。 */
  begin(width: number, height: number, clear = false): CanvasRenderingContext2D {
    // CPU 要每格讀像素：willReadFrequently 讓畫布放在一般記憶體，getImageData 才不會每次都從顯示晶片搬回來。
    // 顯示晶片版反過來不要加，畫布留在顯示晶片上，上傳成材質比較快。
    if (!this.layer || !this.context || this.layerFor.cpu !== this.cpu || this.layerFor.clear !== clear) {
      releaseCanvas(this.layer);
      this.layer = document.createElement("canvas");
      this.layerFor = { cpu: this.cpu, clear };
      this.context = this.layer.getContext("2d", { alpha: clear, willReadFrequently: this.cpu });
      if (!this.context) throw new Error("瀏覽器不讓網頁建立畫布：請關掉其他分頁、重新整理後再試。");
    }
    if (this.layer.width !== width || this.layer.height !== height) {
      this.layer.width = width;
      this.layer.height = height;
    }
    this.context.setTransform(1, 0, 0, 1, 0, 0);
    // 沒去背的畫布不能透明，clearRect 就是塗黑。
    this.context.clearRect(0, 0, width, height);
    return this.context;
  }

  /** 把 begin() 那張畫布去背（cut）、套上 grade，回傳結果（顯示晶片版是另一張畫布；CPU 版直接改在原畫布上）。 */
  finish(grade: ColorValues | null, cut: Cut | null = null): HTMLCanvasElement {
    const layer = this.layer;
    const context = this.context;
    if (!layer || !context) throw new Error("FrameGrader：要先呼叫 begin()");
    const lut = grade && lutFor(grade);
    if (this.gpu) {
      if (this.gpu.draw(layer, lut, cut)) return this.gpu.canvas;
      // 被系統收回（記憶體吃緊）：這一格就改用 CPU 算，之後也一直用 CPU，不再反覆建立又被收回。
      this.gpu.dispose();
      this.fallBack();
    }
    const image = context.getImageData(0, 0, layer.width, layer.height);
    if (cut) cutPixels(image.data, layer.width, layer.height, cut);
    if (lut) applyLut(image.data, lut.data);
    if (cut?.flash) brighten(image.data, cut.flash);
    context.putImageData(image, 0, 0);
    return layer;
  }

  dispose(): void {
    this.gpu?.dispose();
    this.gpu = null;
    releaseCanvas(this.layer);
    this.layer = null;
    this.context = null;
  }

  private fallBack(): void {
    this.gpu = null;
    this.onCpu?.();
    this.onCpu = undefined;
  }
}

/** 調色、去背的用途：主畫面、模糊的黑邊背景、去背後放在後面的模糊背景、第幾層疊加畫面。 */
export type GradeUse = "main" | "backdrop" | "behind" | `overlay-${number}`;

/**
 * 每個用途各用一個 FrameGrader：主畫面、背景、子母畫面的大小不同，共用一個的話每一格都要把畫布重開好幾次，會很慢。
 * 用到才建立（不用濾鏡的影片不必開 WebGL）。
 */
export class GraderPool {
  private readonly graders = new Map<GradeUse, FrameGrader>();
  private onCpu: (() => void) | undefined;

  /** onCpu：有任何一個改用 CPU 時呼叫一次。 */
  constructor(onCpu?: () => void) {
    this.onCpu = onCpu;
  }

  get(use: GradeUse): FrameGrader {
    let grader = this.graders.get(use);
    if (!grader) {
      grader = new FrameGrader(() => {
        this.onCpu?.();
        this.onCpu = undefined;
      });
      this.graders.set(use, grader);
    }
    return grader;
  }

  dispose(): void {
    for (const grader of this.graders.values()) grader.dispose();
    this.graders.clear();
  }
}
