import {
  keyNumbers, MASK_SIZE, REFINE_CLEAN, REFINE_COLOR, REFINE_FLOOR, REFINE_LEVELS, REFINE_REACH, REFINE_SPREAD, REFINE_SURE, TONE_EPSILON, type Cut, type PersonMask,
} from "./cutout";
import { LOOK_UP, programOf, textureOf } from "./glProgram";

const float = (value: number) => value.toFixed(8);

/** 去背的著色程式：公式和 cutout.ts 的 cutPixels 一行對一行，順便一次做完調色與閃白。結果的顏色已經乘上透明度。 */
const CUT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
uniform sampler2D source;
uniform sampler3D lut;
uniform sampler2D guide;
uniform bool masked;
uniform bool keyed;
uniform bool graded;
uniform vec4 turn;
uniform vec2 shift;
uniform vec4 region;
uniform vec3 tone;
uniform int channel;
uniform vec3 range;
uniform float flash;
in vec2 uv;
out vec4 color;
const int SIZE = ${MASK_SIZE};
const int REACH = ${REFINE_REACH};
${LOOK_UP}

void main() {
  color = vec4(0.0);
  vec4 pixel = texture(source, uv);
  if (pixel.a <= 0.0) return;
  vec3 rgb = pixel.rgb / pixel.a;
  float keep = 1.0;
  if (masked) {
    vec2 at = (vec2(turn.x * uv.x + turn.z * uv.y, turn.y * uv.x + turn.w * uv.y) + shift - region.xy) / region.zw;
    if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, vec2(1.0)))) return;
    // 先看縮小 8 倍的遮罩：附近全部沒有人、全部是人，就不用一格一格算（整張畫面絕大部分都是這樣）。
    float around = textureLod(guide, at, 3.0).a;
    if (around <= 0.004) return;
    if (around < 0.996) {
      vec2 base = at * float(SIZE) - 0.5;
      ivec2 cell = ivec2(floor(base));
      float total = 0.0;
      float sum = 0.0;
      float sure = 0.0;
      vec3 near = vec3(0.0);
      for (int y = -REACH; y <= REACH + 1; y += 1) {
        for (int x = -REACH; x <= REACH + 1; x += 1) {
          vec4 inside = texelFetch(guide, clamp(cell + ivec2(x, y), ivec2(0), ivec2(SIZE - 1)), 0);
          vec2 away = vec2(cell + ivec2(x, y)) - base;
          vec3 differ = inside.rgb - rgb;
          float weight = exp(-dot(away, away) / ${float(REFINE_SPREAD)});
          float alike = weight * (exp(-dot(differ, differ) * ${float(REFINE_COLOR)}) + ${float(REFINE_FLOOR)});
          total += alike;
          sum += alike * inside.a;
          float certain = weight * smoothstep(${float(REFINE_SURE[0])}, ${float(REFINE_SURE[1])}, inside.a);
          near += certain * inside.rgb;
          sure += certain;
        }
      }
      keep = smoothstep(${float(REFINE_LEVELS[0])}, ${float(REFINE_LEVELS[1])}, sum / total);
      if (keep <= 0.0) return;
      if (sure > 0.02) rgb = mix(near / sure, rgb, mix(1.0, keep, ${float(REFINE_CLEAN)}));
    }
  }
  if (keyed) {
    int other = 3 - channel;
    float matte = smoothstep(0.0, 1.0, (distance(rgb / (rgb.r + rgb.g + rgb.b + ${TONE_EPSILON.toExponential(8)}), tone) - range.x) / range.y);
    float spill = max(0.0, rgb[channel] - max(rgb.r, rgb[other])) * range.z * (1.0 - matte);
    rgb[channel] -= spill;
    rgb.r += spill * 0.5;
    rgb[other] += spill * 0.5;
    keep *= matte;
  }
  if (graded) rgb = lookUp(lut, rgb);
  rgb = min(rgb + flash, 1.0);
  keep *= pixel.a;
  color = vec4(rgb * keep, keep);
}`;

const UNIFORMS = ["masked", "keyed", "graded", "turn", "shift", "region", "tone", "channel", "range", "flash"] as const;

/** 顯示晶片版的去背。source 在第 0 個材質單元（顏色已乘透明度）、色彩表在第 1 個，遮罩自己放在第 2 個。 */
export class CutProgram {
  private shown: PersonMask | null = null;

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly program: WebGLProgram,
    private readonly at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>,
    private readonly guide: WebGLTexture,
  ) {}

  static create(gl: WebGL2RenderingContext): CutProgram | null {
    const program = programOf(gl, CUT_SHADER, { source: 0, lut: 1, guide: 2 });
    const guide = textureOf(gl, gl.TEXTURE_2D, 2, gl.LINEAR_MIPMAP_NEAREST);
    if (!program || !guide) return null;
    const at = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)])) as CutProgram["at"];
    return new CutProgram(gl, program, at, guide);
  }

  /** 換成這個程式，設好這一格要用的數字。 */
  use(cut: Cut, graded: boolean): void {
    const { gl, at } = this;
    gl.useProgram(this.program);
    gl.uniform1i(at.graded, graded ? 1 : 0);
    gl.uniform1i(at.keyed, cut.key ? 1 : 0);
    gl.uniform1i(at.masked, cut.person ? 1 : 0);
    gl.uniform1f(at.flash, cut.flash);
    if (cut.key) {
      const { tone, channel, start, soft, despill } = keyNumbers(cut.key);
      gl.uniform3f(at.tone, ...tone);
      gl.uniform1i(at.channel, channel);
      gl.uniform3f(at.range, start, soft, despill);
    }
    if (!cut.person) return;
    const { a, b, c, d, e, f } = cut.toPicture;
    const { x, y, width, height } = cut.person.region;
    gl.uniform4f(at.turn, a, b, c, d);
    gl.uniform2f(at.shift, e, f);
    gl.uniform4f(at.region, x, y, width, height);
    // 停在同一格、靜止的照片：遮罩沒變就不用再上傳。
    if (this.shown === cut.person) return;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.guide);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, MASK_SIZE, MASK_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, cut.person.pixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.shown = cut.person;
  }
}
