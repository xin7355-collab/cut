import type { ColorValues } from "@cut/editor-core";
import { applyLut, buildLut, gradeKey, LUT_SIZE } from "./color";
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

const VERTEX_SHADER = `#version 300 es
in vec2 position;
out vec2 uv;
void main() {
  // 一個蓋滿畫面的三角形；材質的第一列是圖片最上面，所以 y 反過來取。
  uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D source;
uniform sampler3D lut;
in vec2 uv;
out vec4 color;
void main() {
  vec4 pixel = texture(source, uv);
  // 色彩表的格點在每一格的中心：0～1 要對到 0.5/N～1−0.5/N，硬體的三線性內插才會落在對的格點之間。
  vec3 coord = pixel.rgb * ${((LUT_SIZE - 1) / LUT_SIZE).toFixed(8)} + ${(0.5 / LUT_SIZE).toFixed(8)};
  color = vec4(texture(lut, coord).rgb, pixel.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

/**
 * 用顯示晶片（WebGL2）把一張畫布套上色彩表。預覽和輸出都用它：預覽畫進畫面上的畫布，輸出畫進不顯示的畫布再貼回去。
 * 來源一律是 2D 畫布（不是 <video> 或影格）：2D 畫布已經照影片的旋轉資訊轉正，直接上傳影片時有些瀏覽器會忽略旋轉。
 * iPhone 記憶體吃緊時系統會收回 WebGL：draw 回傳 false，呼叫的一方改用 CPU 查表或顯示原色並說明。
 */
export class ColorGrader {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly sourceTexture: WebGLTexture;
  private readonly lutTexture: WebGLTexture;
  private lutKey: string | null = null;
  private lostFlag = false;

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, sourceTexture: WebGLTexture, lutTexture: WebGLTexture) {
    this.canvas = canvas;
    this.gl = gl;
    this.sourceTexture = sourceTexture;
    this.lutTexture = lutTexture;
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.lostFlag = true;
    });
  }

  /** 建立失敗（瀏覽器沒有 WebGL2、或已經開太多）時是 null。canvas 不給就自己開一張不顯示的。 */
  static create(canvas: HTMLCanvasElement = document.createElement("canvas")): ColorGrader | null {
    // preserveDrawingBuffer：畫完之後還要用 drawImage 把結果貼到輸出畫布（或測試讀像素），不能讓瀏覽器清掉。
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) return null;
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) return null;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const sourceTexture = gl.createTexture();
    const lutTexture = gl.createTexture();
    if (!sourceTexture || !lutTexture) return null;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, lutTexture);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]] as const) {
      gl.texParameteri(gl.TEXTURE_3D, name, value);
    }
    gl.uniform1i(gl.getUniformLocation(program, "source"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "lut"), 1);
    return new ColorGrader(canvas, gl, sourceTexture, lutTexture);
  }

  /** 系統收回了 WebGL（之後 draw 都會失敗）：預覽要換一個新的。 */
  get lost(): boolean {
    return this.lostFlag || this.gl.isContextLost();
  }

  /** 把 source 畫成 width×height、套上色彩表，結果在 this.canvas。失敗（WebGL 被收回）回傳 false。 */
  draw(source: HTMLCanvasElement, width: number, height: number, lut: GradeLut): boolean {
    const gl = this.gl;
    if (this.lost) return false;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const newLut = this.lutKey !== lut.key;
    if (newLut) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.data);
      this.lutKey = lut.key;
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // getError 會讓顯示晶片停下來等：只在換色彩表時檢查一次（壞掉的 WebGL 實作通常第一次就出錯），不是每一格。
    if (newLut && gl.getError() !== gl.NO_ERROR) {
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
 * 一格一格套調色：能用顯示晶片就用（ColorGrader），建立失敗或被系統收回就改用 CPU 查表（applyLut），顏色一樣、只是比較慢。
 * 用法：在 begin() 給的 2D 畫布上畫好原始畫面（已轉正、縮放好、蓋滿整張），再呼叫 finish() 拿到調好色的畫布，
 * 下一次 begin() 之前要用掉（之後會被覆蓋）。輸出與預覽共用。
 */
export class FrameGrader {
  /** null：已改用 CPU。 */
  private gpu: ColorGrader | null;
  private layer: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private layerForCpu = false;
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

  /** 一張 width×height 的 2D 畫布，給呼叫的一方畫原始畫面。 */
  begin(width: number, height: number): CanvasRenderingContext2D {
    // CPU 要每格讀像素：willReadFrequently 讓畫布放在一般記憶體，getImageData 才不會每次都從顯示晶片搬回來。
    // 顯示晶片版反過來不要加，畫布留在顯示晶片上，上傳成材質比較快。
    if (!this.layer || !this.context || this.layerForCpu !== this.cpu) {
      releaseCanvas(this.layer);
      this.layer = document.createElement("canvas");
      this.layerForCpu = this.cpu;
      this.context = this.layer.getContext("2d", { alpha: false, willReadFrequently: this.layerForCpu });
      if (!this.context) throw new Error("瀏覽器不讓網頁建立畫布：請關掉其他分頁、重新整理後再試。");
    }
    if (this.layer.width !== width || this.layer.height !== height) {
      this.layer.width = width;
      this.layer.height = height;
    }
    return this.context;
  }

  /** 把 begin() 那張畫布套上 grade，回傳結果（顯示晶片版是另一張畫布；CPU 版直接改在原畫布上）。 */
  finish(grade: ColorValues): HTMLCanvasElement {
    const layer = this.layer;
    const context = this.context;
    if (!layer || !context) throw new Error("FrameGrader：要先呼叫 begin()");
    const lut = lutFor(grade);
    if (this.gpu) {
      if (this.gpu.draw(layer, layer.width, layer.height, lut)) return this.gpu.canvas;
      // 被系統收回（記憶體吃緊）：這一格就改用 CPU 算，之後也一直用 CPU，不再反覆建立又被收回。
      this.gpu.dispose();
      this.fallBack();
    }
    const image = context.getImageData(0, 0, layer.width, layer.height);
    applyLut(image.data, lut.data);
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

/** 套濾鏡的用途：主畫面、模糊背景、第幾層疊加畫面。 */
export type GradeUse = "main" | "backdrop" | `overlay-${number}`;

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
