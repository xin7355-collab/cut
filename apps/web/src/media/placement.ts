import type { TransformView } from "@cut/project-adapter";
import { SAME_PLACE, type Mapping } from "./cutout";
import { NO_EFFECT, type FrameEffect, type Rect } from "./transitions";

export interface Size {
  width: number;
  height: number;
}

/** canvas setTransform 的六個值（輸出像素）與不透明度。 */
export interface Placement {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  alpha: number;
}

const NEUTRAL: Readonly<TransformView> = Object.freeze({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });

export function isNeutralTransform(transform: TransformView | undefined): boolean {
  return !transform || (transform.x === 0 && transform.y === 0 && transform.scale === 1 && transform.rotation === 0 && transform.opacity === 1);
}

/** 整個畫面轉 degrees 度還要蓋滿畫布（不露出黑角）要放大幾倍。 */
export function coverScale(degrees: number, box: Size): number {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return Math.max(cos + (box.height / box.width) * sin, cos + (box.width / box.height) * sin);
}

/**
 * 片段的位置（Editkin 的 Transform2D）加上轉場效果，換算成輸出畫布的擺法。照 Editkin 0.15 輸出（ffmpegComposite.ts）的順序：
 * 素材先等比例放進整個畫布（置中、比例不同時留黑邊），整張以畫布中心縮放（位置的倍數 × 轉場的倍數）、順時針轉 rotation 度，
 * 最後移動 x、y（專案像素換算成輸出像素）再加上轉場的水平位移；不透明度 = 位置的不透明度 × 轉場的不透明度。
 * 轉場的旋轉（掌鏡自己的）是擺好之後整個畫面一起轉，並放大到蓋滿；水平位移最後才加。
 * 回傳 null：原樣畫（沒有位置也沒有轉場），省掉每格的矩陣計算。
 */
export function placementOf(effect: FrameEffect, transform: TransformView | undefined, size: Size, project: Size): Placement | null {
  const place = transform ?? NEUTRAL;
  if (effect === NO_EFFECT && isNeutralTransform(place)) return null;
  const cover = effect.rotation ? coverScale(effect.rotation, size) : 1;
  const k = place.scale * effect.scale * cover;
  const angle = ((place.rotation + effect.rotation) * Math.PI) / 180;
  const cos = Math.cos(angle) * k;
  const sin = Math.sin(angle) * k;
  const cx = size.width / 2;
  const cy = size.height / 2;
  const [mx, my] = turned((place.x / project.width) * size.width, (place.y / project.height) * size.height, effect.rotation, cover);
  const tx = mx + effect.offsetX * size.width;
  const ty = my;
  // 以畫布中心旋轉縮放：p' = R·S·(p − c) + c + t。canvas 的 y 軸朝下，正的角度就是順時針（和 ffmpeg rotate、CSS rotate 一樣）。
  return { a: cos, b: sin, c: -sin, d: cos, e: cx + tx - (cos * cx - sin * cy), f: cy + ty - (sin * cx + cos * cy), alpha: place.opacity * effect.alpha };
}

/** 位移跟著整個畫面一起轉、一起放大（轉場的旋轉）；不轉就是原本的位移。 */
function turned(x: number, y: number, degrees: number, scale: number): [number, number] {
  if (!degrees) return [x, y];
  const angle = (degrees * Math.PI) / 180;
  return [(x * Math.cos(angle) - y * Math.sin(angle)) * scale, (x * Math.sin(angle) + y * Math.cos(angle)) * scale];
}

/** 預覽用的 CSS transform（套在蓋滿畫面、transform-origin 在中心的那一層）：和 placementOf 同一套公式，位移用百分比。 */
export function cssPlacementOf(effect: FrameEffect, transform: TransformView | undefined, project: Size): { transform: string; opacity: number } {
  const place = transform ?? NEUTRAL;
  const opacity = place.opacity * effect.alpha;
  if (effect === NO_EFFECT && isNeutralTransform(place)) return { transform: "", opacity };
  const cover = effect.rotation ? coverScale(effect.rotation, project) : 1;
  const [mx, my] = turned(place.x, place.y, effect.rotation, cover);
  const tx = (mx / project.width + effect.offsetX) * 100;
  const ty = (my / project.height) * 100;
  // 由右往左套：先縮放、再旋轉、最後位移（都以中心為準），和 placementOf 一樣。
  return { transform: `translate(${tx}%, ${ty}%) rotate(${place.rotation + effect.rotation}deg) scale(${place.scale * effect.scale * cover})`, opacity };
}

/** 素材等比例放進畫布後的半寬、半高（專案像素）。 */
function fittedHalf(source: Size, project: Size): { a: number; b: number } {
  const fit = Math.min(project.width / source.width, project.height / source.height);
  return { a: (source.width * fit) / 2, b: (source.height * fit) / 2 };
}

const usable = (size: Size | null | undefined): size is Size => Boolean(size && size.width > 0 && size.height > 0);

/**
 * 「填滿畫面」要放大的倍數：轉了 rotation 度的畫面要蓋滿整個畫布、不露黑邊（超出的部分裁掉）。
 * 畫布四個角都要落在轉過的畫面裡：倍數 ≥ (A|cos| + B|sin|)/a 且 ≥ (A|sin| + B|cos|)/b（A、B 是畫布半寬半高，a、b 是畫面的）。
 * 不轉的時候就是「蓋滿 ÷ 放進」的比例。無條件進位到小數 4 位：寧可多裁一點點，也不要邊上留一條黑線。
 */
export function fillScale(source: Size | null | undefined, project: Size, rotation = 0): number | null {
  if (!usable(source) || !usable(project)) return null;
  const { a, b } = fittedHalf(source, project);
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const A = project.width / 2;
  const B = project.height / 2;
  const scale = Math.max((A * cos + B * sin) / a, (A * sin + B * cos) / b);
  return Math.ceil(scale * 10_000 - 1e-6) / 10_000;
}

/**
 * 「完整顯示」的倍數：轉了 rotation 度的畫面整個放得進畫布（比例不同時留黑邊）。不轉的時候是 1（Editkin 的預設擺法）。
 * 無條件捨去到小數 4 位：寧可留一點邊，也不要切到畫面。
 */
export function fitScale(source: Size | null | undefined, project: Size, rotation = 0): number | null {
  if (!usable(source) || !usable(project)) return null;
  const { a, b } = fittedHalf(source, project);
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const scale = Math.min(project.width / 2 / (a * cos + b * sin), project.height / 2 / (a * sin + b * cos));
  return Math.floor(scale * 10_000 + 1e-6) / 10_000;
}

/** 反過來的矩陣：畫布上的位置換回擺好之前的位置；縮成一條線、一個點時沒有，是 null。 */
export function inverseOf({ a, b, c, d, e, f }: Omit<Placement, "alpha">): Mapping | null {
  const area = a * d - b * c;
  if (!area) return null;
  return { a: d / area, b: -b / area, c: -c / area, d: a / area, e: (c * f - d * e) / area, f: (b * e - a * f) / area };
}

/** 去背的遮罩要對準：工作畫布（畫布上的 visible 那一塊）的 0～1，換成畫面內容（擺好之前佔 content）的 0～1。 */
export function pictureMapping(at: Placement, content: Rect, visible: Rect): Mapping {
  const back = inverseOf(at) ?? SAME_PLACE;
  return {
    a: (back.a * visible.width) / content.width, c: (back.c * visible.height) / content.width,
    e: (back.a * visible.x + back.c * visible.y + back.e - content.x) / content.width,
    b: (back.b * visible.width) / content.height, d: (back.d * visible.height) / content.height,
    f: (back.b * visible.x + back.d * visible.y + back.f - content.y) / content.height,
  };
}

/**
 * 畫面跟著人：把 point（畫面裡的位置，0～1）移到畫布中間，但不會移到露出黑邊。
 * 在畫面自己的方向上算（轉過的畫面也對）：畫面的半寬 a × 倍數，要蓋得住轉過的畫布 A|cos| + B|sin|，多出來的才能移。
 * 某個方向本來就蓋不滿（完整顯示、縮小），那個方向就不動。使用者自己調的位移照樣加上去。
 * zoom：慢慢推近、轉場放大的倍數；放大之後人還是要在中間。
 */
export function followed(transform: TransformView | undefined, point: { x: number; y: number }, source: Size, project: Size, zoom = 1): TransformView {
  const place = transform ?? NEUTRAL;
  const scale = place.scale * zoom;
  const { a, b, across, down, cos, sin } = spare(place, source, project, zoom);
  const aim = (moved: number, share: number, half: number, room: number) =>
    (room <= 0 ? moved : Math.max(-room, Math.min(room, moved - (share - 0.5) * 2 * half * scale)));
  const x = aim(place.x * cos + place.y * sin, point.x, a, across);
  const y = aim(place.y * cos - place.x * sin, point.y, b, down);
  return { ...place, x: x * cos - y * sin, y: x * sin + y * cos };
}

/** 畫面蓋過畫布之後，左右（across）、上下（down）各還多出多少可以移（畫面自己的方向，專案像素）；蓋不滿是負的。 */
function spare({ scale, rotation }: Pick<TransformView, "scale" | "rotation">, source: Size, project: Size, zoom = 1) {
  const { a, b } = fittedHalf(source, project);
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const A = project.width / 2;
  const B = project.height / 2;
  return {
    a, b, cos, sin,
    across: a * scale * zoom - (A * Math.abs(cos) + B * Math.abs(sin)),
    down: b * scale * zoom - (A * Math.abs(sin) + B * Math.abs(cos)),
  };
}

/** 被裁掉的不到畫布的這麼多，跟著人移也看不出來。 */
const LEAST_ROOM = 0.02;

/** 這種擺法有沒有被裁掉的部分：沒有的話（比例一樣、完整顯示），跟著人走也不會動。 */
export function hasRoom(transform: Pick<TransformView, "scale" | "rotation">, source: Size, project: Size): boolean {
  const { across, down } = spare(transform, source, project);
  return Math.max(across / project.width, down / project.height) > LEAST_ROOM;
}

export type FitMode = "fit" | "fill" | "custom";
type Mode = Exclude<FitMode, "custom">;

/**
 * 片段目前符合哪種擺法（置中、倍數剛好是那種擺法的倍數；不透明度另外調，不影響擺法）。兩種可以同時成立：
 * 畫面比例和畫布一樣（或轉 90 度後一樣）時，完整顯示就是填滿。
 */
export function fitMatches(transform: TransformView, source: Size | null | undefined, project: Size): { fit: boolean; fill: boolean } {
  if (transform.x !== 0 || transform.y !== 0) return { fit: false, fill: false };
  const near = (value: number | null) => value !== null && Math.abs(transform.scale - value) < 1e-3;
  return {
    fit: near(fitScale(source, project, transform.rotation)) || (transform.rotation === 0 && transform.scale === 1),
    fill: near(fillScale(source, project, transform.rotation)),
  };
}

/** 片段的擺法（兩種都成立時算完整顯示：那是 Editkin 的預設擺法）。 */
export function fitModeOf(transform: TransformView, source: Size | null | undefined, project: Size): FitMode {
  const matches = fitMatches(transform, source, project);
  return matches.fit ? "fit" : matches.fill ? "fill" : "custom";
}

/** 角度換到 (−180, 180]：一直按「轉 90°」不會越轉越大。 */
export function normalizeDegrees(degrees: number): number {
  const turned = ((degrees % 360) + 360) % 360;
  return turned > 180 ? turned - 360 : turned;
}

/** 介面上的畫面比例：尺寸和 Editkin 0.15 內建的五種一樣（電腦版打開就認得），名稱是手機版自己寫的。 */
export const CANVAS_FORMATS: readonly { id: string; label: string; width: number; height: number }[] = [
  { id: "16:9", label: "16:9 橫式（YouTube、電腦）", width: 1920, height: 1080 },
  { id: "9:16", label: "9:16 直式（Reels、Shorts、限時動態）", width: 1080, height: 1920 },
  { id: "1:1", label: "1:1 正方形", width: 1080, height: 1080 },
  { id: "4:5", label: "4:5 直式貼文（Instagram）", width: 1080, height: 1350 },
  { id: "4:3", label: "4:3 傳統橫式", width: 1440, height: 1080 },
];

/** 換擺法、換畫面比例時要看的片段資料。source：轉正後的畫面大小（不知道就是 null）；editable：鎖住或有動畫的片段不能改。 */
export interface FramedClip {
  id: string;
  transform: TransformView;
  source: Size | null;
  editable: boolean;
}

/** 讓片段變成某種擺法的位置修改（旋轉、不透明度不動）；算不出倍數（不知道畫面大小）是 null。 */
export function framingPatch(clip: FramedClip, project: Size, mode: Mode): { x: number; y: number; scale: number } | null {
  const scale = mode === "fill" ? fillScale(clip.source, project, clip.transform.rotation) : fitScale(clip.source, project, clip.transform.rotation);
  // 不轉的時候完整顯示一定是 1（Editkin 的預設擺法），不知道畫面大小也一樣。
  if (scale === null) return mode === "fit" && clip.transform.rotation === 0 ? { x: 0, y: 0, scale: 1 } : null;
  return { x: 0, y: 0, scale };
}

/** 一組片段整體的擺法：全部填滿（或比例剛好一樣）是 fill，全部完整顯示是 fit，有不一樣的是 mixed。沒有片段是 fit。 */
export function overallFitMode(clips: readonly FramedClip[], project: Size): Mode | "mixed" {
  const matches = clips.map((clip) => fitMatches(clip.transform, clip.source, project));
  if (matches.every((match) => match.fit)) return "fit";
  if (matches.every((match) => match.fill)) return "fill";
  return "mixed";
}

/**
 * 自己調過大小、位置的片段（包括「一大一小」自動放大的），換了比例要多大、放哪裡：
 * 比填滿更大的，照樣比填滿大那麼多倍；故意縮小的照樣縮小；介於完整顯示和填滿之間的，照比例落在中間。
 * 畫布中間原本看到的那一點還是在中間，但不會移到露出黑邊；本來就有黑邊的方向，照畫布的比例移。
 */
function carried({ x, y, scale, rotation }: TransformView, source: Size, from: Size, to: Size, wanted?: Mode): { x: number; y: number; scale: number } {
  const [whole, covered] = [fitScale(source, from, rotation)!, fillScale(source, from, rotation)!];
  const [nextWhole, nextCovered] = [fitScale(source, to, rotation)!, fillScale(source, to, rotation)!];
  // 影片和原本的畫布比例一樣：完整顯示就是填滿，換了比例照預設擺法完整顯示（和沒調過的片段一樣）。
  const alike = covered - whole < 1e-3;
  const base = (wanted ?? (alike ? "fit" : "fill")) === "fill" ? nextCovered : nextWhole;
  const exact = scale >= covered ? base * (scale / covered)
    : scale < whole - 1e-3 ? nextWhole * (scale / whole)
      : wanted ? base : nextWhole + (alike ? 0 : (scale - whole) / (covered - whole)) * (nextCovered - nextWhole);
  const next = Math.ceil(exact * 10_000 - 1e-6) / 10_000;

  const before = spare({ scale, rotation }, source, from);
  const after = spare({ scale: next, rotation }, source, to);
  const { cos, sin } = before;
  const [wide, high] = [(x / from.width) * to.width, (y / from.height) * to.height];
  const move = (moved: number, relative: number, [half, room]: [number, number], [nextHalf, nextRoom]: [number, number]) => {
    if (nextRoom <= 0) return room <= 0 ? relative : 0;
    return Math.max(-nextRoom, Math.min(nextRoom, (moved / (half * scale)) * nextHalf * next));
  };
  const across = move(x * cos + y * sin, wide * cos + high * sin, [before.a, before.across], [after.a, after.across]);
  const down = move(y * cos - x * sin, high * cos - wide * sin, [before.b, before.down], [after.b, after.down]);
  const round = (value: number) => Math.round(value * 100) / 100 || 0;
  return { x: round(across * cos - down * sin), y: round(across * sin + down * cos), scale: next };
}

/**
 * 換畫面比例時每一段怎麼擺：完整顯示的還是完整顯示、填滿的還是填滿，自己調過的照比例換（carried）。
 * wanted：全部改成這種擺法。回傳要改的 [片段 id, 位置修改]。
 */
export function reframe(clips: readonly FramedClip[], from: Size, to: Size, wanted?: Mode): [string, { x: number; y: number; scale: number }][] {
  return clips.flatMap((clip): [string, { x: number; y: number; scale: number }][] => {
    if (!clip.editable) return [];
    const { source, transform } = clip;
    const mode = fitModeOf(transform, source, from);
    const patch = mode !== "custom" ? framingPatch(clip, to, wanted ?? mode) : usable(source) ? carried(transform, source, from, to, wanted) : null;
    const same = !patch || (patch.x === transform.x && patch.y === transform.y && Math.abs(patch.scale - transform.scale) < 1e-9);
    return same ? [] : [[clip.id, patch]];
  });
}
