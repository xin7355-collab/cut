import { NEUTRAL_TRANSFORM, type TransformPatch } from "@cut/editor-core";
import { BLACK_BACKDROP, type Backdrop, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { formatCommands, formatName, framedClip } from "../media/formats";
import { useMedia } from "../media/library";
import { isAnimated, mainVideoTrack } from "../media/plan";
import {
  CANVAS_FORMATS, fillScale, fitMatches, framingPatch, isNeutralTransform, normalizeDegrees, overallFitMode,
  type FitMode, type FramedClip,
} from "../media/placement";
import { covers } from "../media/stage";
import { measureText } from "../media/titles";
import { toast } from "../lib/toast";
import { FollowClip } from "./FollowPeople";
import { SlowZoomChoice } from "./SlowZoom";
import { SteadyChoice } from "./Steady";
import { Button, Choice, ColorField, FoldArrow, Help, panelSelectClass, RangeSlider, Section } from "./ui";

type Mode = Exclude<FitMode, "custom">;

const MODE_LABELS: Record<Mode, string> = { fit: "完整顯示（不裁切）", fill: "填滿畫面（裁掉超出的部分）" };
const MODE_NAMES: Record<Mode, string> = { fit: "完整顯示", fill: "填滿畫面" };
const sectionSelectClass = "min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px] disabled:opacity-50";

/** 選「自己選顏色」時的第一個顏色：深藍灰，不搶主畫面。 */
const FIRST_COLOR: Backdrop = "#1E293B";
const BACKDROPS = [
  { value: "blur", label: "模糊的同一個畫面", name: "模糊", backdrop: "blur" },
  { value: "black", label: "黑色", name: "黑色", backdrop: BLACK_BACKDROP },
  { value: "white", label: "白色", name: "白色", backdrop: "#FFFFFF" },
  { value: "color", label: "自己選顏色", name: "換顏色", backdrop: FIRST_COLOR },
] as const;

const samePlace = (patch: { x: number; y: number; scale: number }, clip: FramedClip) =>
  patch.x === clip.transform.x && patch.y === clip.transform.y && Math.abs(patch.scale - clip.transform.scale) < 1e-9;

/** 是選單上的哪一種；不在上面的就是自己選的顏色。 */
const kindOf = (backdrop: Backdrop) => BACKDROPS.find((item) => item.backdrop.toLowerCase() === backdrop.toLowerCase()) ?? BACKDROPS[3];

/** 片段蓋不到的地方（直的照片放進橫的影片，兩邊空出來的）放什麼：整支影片一個設定。 */
function BackdropChoice({ controller, view, label, panel = false }: { controller: SessionController; view: ProjectView; label: string; panel?: boolean }) {
  const backdrop = view.backdrop ?? BLACK_BACKDROP;
  const { value } = kindOf(backdrop);
  const disabled = !view.editable.timeline;
  const change = (next: Backdrop) => {
    controller.edit({ type: "batch", label: `背景：${kindOf(next).name}`, commands: [{ type: "set_project_own", patch: { backdrop: next } }] });
  };
  return (
    <>
      <Choice label={label} value={value} disabled={disabled} panel={panel} options={BACKDROPS} onChange={(next) => change(BACKDROPS.find((item) => item.value === next)!.backdrop)} />
      {value === "color" ? <ColorField label="背景顏色" value={backdrop} disabled={disabled} onCommit={(color) => change(color as Backdrop)} /> : null}
    </>
  );
}

/**
 * 整支影片的畫面比例（直式、方形、橫式）與所有片段的擺法。存成 Editkin 的專案寬高（set_project_resolution）
 * 和片段位置（update_clip_transform），電腦版打開是一樣的畫面。收在可展開的一列：不把時間軸擠到畫面外。
 */
export function CanvasPicker({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const media = useMedia(controller.session?.key);
  const main = mainVideoTrack(view);
  if (!main || !main.clips.length) return null;

  const project = { width: view.width, height: view.height };
  const clips = main.clips.map((clip) => framedClip(view, media, clip));
  const format = CANVAS_FORMATS.find((item) => item.width === view.width && item.height === view.height);
  const overall = overallFitMode(clips, project);
  const locked = !view.editable.timeline;

  const changeFormat = (id: string) => {
    const next = CANVAS_FORMATS.find((item) => item.id === id);
    if (!next || (next.width === view.width && next.height === view.height)) return;
    controller.edit({ type: "batch", label: `畫面比例：${formatName(next)}`, commands: formatCommands(view, media, next, measureText) });
  };

  const changeMode = (mode: Mode) => {
    const editable = clips.filter((clip) => clip.editable);
    let unknown = 0;
    const commands = [];
    for (const clip of editable) {
      const patch = framingPatch(clip, project, mode);
      if (!patch) unknown += 1;
      else if (!samePlace(patch, clip)) commands.push({ type: "update_clip_transform" as const, clipId: clip.id, patch });
    }
    const skipped = [
      clips.length > editable.length ? `${clips.length - editable.length} 段鎖住了或有動畫` : "",
      unknown ? `${unknown} 段還沒連結影片（不知道畫面大小）` : "",
    ].filter(Boolean).join("、");
    if (!commands.length) {
      toast(skipped ? `${skipped}，沒有改。` : "每一段都已經是這種擺法了。", "info");
      return;
    }
    const done = controller.edit({ type: "batch", label: `擺法：${MODE_NAMES[mode]}`, commands });
    if (done && skipped) toast(`已改 ${commands.length} 段；${skipped}，沒有改。`, "info");
  };

  return (
    <Section title={`畫面比例（直式、方形）：${format ? formatName(format) : `${view.width}×${view.height}`}`} testId="canvas-picker">
      <p>直式適合 Reels、Shorts、限時動態。換比例時每一段都照新比例重算：填滿的還是填滿，自己放大過的照樣放大、對著同一個地方。想同時要直式和橫式的檔案，到「匯出」一次做好幾種。</p>
      <div className="grid gap-2">
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">畫面比例</span>
          <select value={format?.id ?? "current"} disabled={locked} onChange={(event) => changeFormat(event.target.value)} className={sectionSelectClass} aria-label="畫面比例">
            {format ? null : <option value="current" disabled>目前：{view.width}×{view.height}（電腦版設定）</option>}
            {CANVAS_FORMATS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">所有片段怎麼擺</span>
          <select value={overall} disabled={locked} onChange={(event) => changeMode(event.target.value as Mode)} className={sectionSelectClass} aria-label="所有片段怎麼擺">
            <option value="fit">{MODE_LABELS.fit}</option>
            <option value="fill">{MODE_LABELS.fill}</option>
            {overall === "mixed" ? <option value="mixed" disabled>各段不同</option> : null}
          </select>
        </label>
        <BackdropChoice controller={controller} view={view} label="空的地方放什麼" />
      </div>
      <p className="text-xs text-slate-400">字卡、貼圖、疊加的圖片會留在原本的角落、照新的大小縮放；字幕的字級不變。單一片段的擺法、旋轉點選片段後在「畫面」調。空的地方放什麼是掌鏡自己的設定，電腦版 Editkin 打開是黑的。</p>
    </Section>
  );
}

/** 位置的百分比（畫面寬或高的幾 %）：0 是置中。 */
export function offsetText(value: number, negative: string, positive: string): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "置中";
  return `${rounded < 0 ? negative : positive} ${Math.abs(rounded).toFixed(1)}%`;
}

/**
 * 單一片段的擺法（完整顯示／填滿）、轉 90°、微調縮放、位置、旋轉、不透明度：存成 Editkin 0.15 的片段位置（Transform）。
 * 主畫面軌用；疊在上面的圖片、子母畫面用 OverlayFramePicker（放角落、改大小的方式不一樣）。
 */
export function ClipFramePicker({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const media = useMedia(controller.session?.key);
  const main = mainVideoTrack(view);
  if (!main || !main.clips.some((item) => item.id === clip.id)) return null;

  const project = { width: view.width, height: view.height };
  const framed = framedClip(view, media, clip);
  const place = clip.transform;
  const matches = fitMatches(place, framed.source, project);
  const mode: FitMode = matches.fit ? "fit" : matches.fill ? "fill" : "custom";
  const disabled = !framed.editable;
  const canFill = fillScale(framed.source, project, place.rotation) !== null;
  const empty = framed.source !== null && !covers(framed.source, place, project, project);

  const setPlace = (label: string, patch: TransformPatch) => {
    controller.edit({ type: "batch", label, commands: [{ type: "update_clip_transform", clipId: clip.id, patch }] });
  };

  const choose = (next: Mode) => {
    const patch = framingPatch(framed, project, next);
    if (!patch) {
      toast("還沒連結這段的影片，不知道畫面大小：先在「專案」頁選手機裡的影片，再選填滿。", "info");
      return;
    }
    if (samePlace(patch, framed)) {
      toast("這段的比例和畫面一樣：完整顯示就已經填滿了。", "info");
      return;
    }
    setPlace(`畫面：${MODE_NAMES[next]}`, patch);
  };

  /**
   * 換角度：原本完整顯示或填滿的，照新角度重算倍數、維持同一種擺法（例如把歪掉的水平線轉正後還是填滿）。
   * 拉桿範圍內（±180°）的值照原值存：−180° 換成 180° 雖然是同一個角度，拉桿卻會從最左邊跳到最右邊。
   */
  const turnTo = (label: string, degrees: number) => {
    const rotation = Math.abs(degrees) <= 180 ? degrees : normalizeDegrees(degrees);
    if (rotation === place.rotation) return;
    const keep = mode === "custom" ? null : framingPatch({ ...framed, transform: { ...place, rotation } }, project, mode);
    setPlace(label, keep ? { ...keep, rotation } : { rotation });
  };

  const percentX = (place.x / view.width) * 100;
  const percentY = (place.y / view.height) * 100;
  // 專案像素取到小數 2 位：百分比拉桿換算回來不會有一長串小數存進專案檔。
  const pixels = (percent: number, size: number) => Math.round((percent / 100) * size * 100) / 100;

  return (
    <div className="space-y-2" data-testid="frame-picker">
      <div className="text-sm text-slate-300">這段的畫面</div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <select value={mode} disabled={disabled} onChange={(event) => choose(event.target.value as Mode)} className={panelSelectClass} aria-label="這段的擺法">
          <option value="fit">{MODE_LABELS.fit}</option>
          <option value="fill" disabled={!canFill}>{MODE_LABELS.fill}</option>
          {mode === "custom" ? <option value="custom" disabled>自訂（微調過）</option> : null}
        </select>
        <Button disabled={disabled} aria-label="順時針轉 90 度" onClick={() => turnTo("旋轉 90°", place.rotation + 90)}>↻ 90°</Button>
      </div>
      {disabled ? (
        <p className="text-xs text-slate-400">{isAnimated(clip) ? "這段有動畫，位置會跟著動畫變：請在電腦上用 Editkin 調。" : "這段鎖住了，不能改位置。"}</p>
      ) : !framed.source ? (
        <p className="text-xs text-slate-400">還沒連結這段的影片，不知道畫面大小：「填滿畫面」要先連結影片。</p>
      ) : null}
      {empty ? <BackdropChoice controller={controller} view={view} label="空的地方放什麼（整支影片一起換）" panel /> : null}
      {clip.side ? null : <FollowClip controller={controller} view={view} clip={clip} />}
      <SteadyChoice controller={controller} view={view} clip={clip} />
      <SlowZoomChoice controller={controller} clip={clip} />
      <details className="rounded-xl bg-slate-800/50 px-3 text-sm" data-testid="frame-adjust">
        <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
          <FoldArrow />
          微調（縮放、位置、旋轉…）
        </summary>
        <div className="space-y-3 pb-3">
          <RangeSlider
            label="縮放"
            value={place.scale}
            min={0.1}
            max={4}
            step={0.01}
            format={(value) => `×${value.toFixed(2)}`}
            disabled={disabled}
            onCommit={(next) => {
              if (next > 0 && Math.abs(next - place.scale) > 1e-9) setPlace("位置：縮放", { scale: next });
            }}
          />
          <RangeSlider
            label="左右位置"
            value={percentX}
            min={-100}
            max={100}
            step={0.5}
            format={(value) => offsetText(value, "往左", "往右")}
            disabled={disabled}
            onCommit={(next) => {
              const x = pixels(next, view.width);
              if (Math.abs(x - place.x) > 1e-6) setPlace("位置：左右", { x });
            }}
          />
          <RangeSlider
            label="上下位置"
            value={percentY}
            min={-100}
            max={100}
            step={0.5}
            format={(value) => offsetText(value, "往上", "往下")}
            disabled={disabled}
            onCommit={(next) => {
              const y = pixels(next, view.height);
              if (Math.abs(y - place.y) > 1e-6) setPlace("位置：上下", { y });
            }}
          />
          <RangeSlider
            label="旋轉（順時針）"
            value={place.rotation}
            min={-180}
            max={180}
            step={1}
            format={(value) => `${Math.round(value)}°`}
            disabled={disabled}
            onCommit={(next) => turnTo("位置：旋轉", next)}
          />
          <RangeSlider
            label="不透明度"
            value={place.opacity * 100}
            min={0}
            max={100}
            step={1}
            format={(value) => `${Math.round(value)}%`}
            disabled={disabled}
            onCommit={(next) => {
              const opacity = Math.min(1, Math.max(0, next / 100));
              if (Math.abs(opacity - place.opacity) > 1e-9) setPlace("位置：不透明度", { opacity });
            }}
          />
          <Button className="w-full" disabled={disabled || isNeutralTransform(place)} onClick={() => setPlace("位置：還原", { ...NEUTRAL_TRANSFORM })}>位置全部還原</Button>
        </div>
      </details>
      <Help summary="畫面擺法是怎麼做的？">
        <p>完整顯示：整個畫面放得進來，比例和影片不同時，上下或左右會空出來，放模糊的同一個畫面（可以改成黑色、白色或自己選的顏色）。填滿畫面：放大到蓋滿，超出的部分裁掉（從中間裁）。</p>
        <p>轉 90° 或微調旋轉時，原本是完整顯示或填滿的，會照新角度重算大小、維持同一種擺法；比例和畫面一樣的片段，轉了斜角後可以再選「填滿畫面」把空出來的角裁掉。</p>
        <p>慢慢推近、拉遠，和空的地方放什麼，都是掌鏡自己的設定：電腦版 Editkin 打開不會動、空的地方是黑的。</p>
        <p>位置、縮放、旋轉、不透明度存成電腦版 Editkin 的片段位置數值，電腦打開看到的是一樣的擺法；預覽與手機輸出照 Editkin 0.15（開源版）的算法，新版 Editkin 有沒有改過還沒有實測。</p>
      </Help>
    </div>
  );
}
