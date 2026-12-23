import { LUT_SIZE } from "./color";

/** WebGL2 共用的部分：編譯、連結，畫一個蓋滿整張畫布的三角形，查 3D 色彩表。 */

const VERTEX_SHADER = `#version 300 es
in vec2 position;
out vec2 uv;
void main() {
  // 一個蓋滿畫面的三角形；材質的第一列是圖片最上面，所以 y 反過來取。
  uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

/**
 * 著色程式裡查色彩表的函式。色彩表的格點在每一格的中心：0～1 要對到 0.5/N～1−0.5/N，
 * 硬體的三線性內插才會落在對的格點之間。
 */
export const LOOK_UP = `
vec3 lookUp(highp sampler3D lut, vec3 rgb) {
  return texture(lut, rgb * ${((LUT_SIZE - 1) / LUT_SIZE).toFixed(8)} + ${(0.5 / LUT_SIZE).toFixed(8)}).rgb;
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

/** 編譯失敗（瀏覽器不支援、WebGL 被系統收回）是 null。samplers：每個材質變數讀第幾個材質單元。 */
export function programOf(gl: WebGL2RenderingContext, fragmentSource: string, samplers: Readonly<Record<string, number>>): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "position");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  for (const [name, unit] of Object.entries(samplers)) gl.uniform1i(gl.getUniformLocation(program, name), unit);
  return program;
}

/** 準備好那個蓋滿畫面的三角形（所有程式共用，之後 drawArrays(TRIANGLES, 0, 3)）。 */
export function bindTriangle(gl: WebGL2RenderingContext): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}

/** 在第 unit 個材質單元開一張材質：放大縮小都平滑內插，超出邊緣就重複最邊上的顏色。 */
export function textureOf(gl: WebGL2RenderingContext, target: GLenum, unit: number, minify: GLenum = gl.LINEAR): WebGLTexture | null {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, texture);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, minify);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  return texture;
}
