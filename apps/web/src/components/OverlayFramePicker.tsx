import type { ClipOwnPatch, EditCommand, TransformPatch } from "@cut/editor-core";
import type { ClipShape, ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import { anchorClipPatch, releaseWholeCommands, reshapeClipPatch, resizeClipPatch, scaleForShare, shareOf } from "../media/addOverlay";
import { ANCHORS, anchorOf, clipBox } from "../media/overlayPlace";
import { framable, sourceSizeOf } from "../media/plan";
import { offsetText } from "./FramePicker";
import { SteadyChoice } from "./Steady";
import { CheckField, Choice, FoldArrow, RangeSlider } from "./ui";

/** 淡入淡出用 Editkin 的「淡化」轉場，電腦版打開也看得到。 */
const FADE = { presetId: "luma_fade", duration: 0.35 };

const SHAPES: ReadonlyArray<{ value: ClipShape | "none"; label: string }> = [
  { value: "none", label: "長方形" }, { value: "rounded", label: "圓角" }, { value: "circle", label: "圓形" },
];

/** 疊在上面的圖片、子母畫面：放哪裡、多大、什麼形狀、怎麼出現。 */
export function OverlayFramePicker({ controller, view, clip, playhead }: { controller: SessionController; view: ProjectView; clip: ClipView; playhead: number }) {
  const media = useMedia(controller.session?.key);
  const source = sourceSizeOf(view, media, clip.assetId);
  const disabled = !framable(clip);
  const { transform, shape } = clip;
  if (!source) return <p className="text-sm text-slate-400" data-testid="overlay-frame">不知道這個畫面多大：先在「專案」頁連結它的檔案，才能調位置和大小。</p>;

  const run = (label: string, ...commands: EditCommand[]) => controller.edit({ type: "batch", label, commands });
  const place = (label: string, patch: TransformPatch) => run(label, { type: "update_clip_transform", clipId: clip.id, patch });
  const own = (label: string, patch: ClipOwnPatch) => run(label, { type: "set_clip_own", clipId: clip.id, patch });
  const reshape = (next: ClipShape | null) => {
    const patch = reshapeClipPatch(transform, shape, next, source, view);
    run("疊加的形狀", { type: "set_clip_own", clipId: clip.id, patch: { shape: next } }, ...(patch ? [{ type: "update_clip_transform" as const, clipId: clip.id, patch }] : []));
  };

  const anchor = anchorOf(clipBox(transform, shape, source, view), view);
  const photo = view.assetById.get(clip.assetId)?.kind === "image";
  const track = view.tracks.find((item) => item.clips.includes(clip));
  // 整支都顯示時會佔滿整條軌道：同一條還有別的東西就不行。
  const alone = track?.clips.length === 1;
  const faded = clip.transitionIn !== null || clip.transitionOut !== null;
  const pixels = (percent: number, size: number) => Math.round((percent / 100) * size * 100) / 100;

  return (
    <div className="space-y-3" data-testid="overlay-frame">
      <p className="text-xs text-slate-400">也可以直接在上面的預覽按住它拖動。</p>
      <div className="grid grid-cols-2 gap-2">
        <Choice
          panel
          label="放在哪裡"
          value={anchor ?? "custom"}
          disabled={disabled}
          options={[...ANCHORS.map(({ id, label }) => ({ value: id, label })), ...(anchor ? [] : [{ value: "custom" as const, label: "自己拖的位置", disabled: true }])]}
          onChange={(next) => {
            if (next !== "custom") place("疊加的位置", anchorClipPatch(next, transform, shape, source, view));
          }}
        />
        <Choice panel label="形狀" value={shape ?? "none"} disabled={disabled} options={SHAPES} onChange={(next) => reshape(next === "none" ? null : next)} />
      </div>
      <RangeSlider
        label="大小"
        value={shareOf(transform, source, view) * 100}
        min={5}
        max={150}
        step={1}
        format={(value) => `${Math.round(value)}%`}
        disabled={disabled}
        onCommit={(share) => place("疊加的大小", resizeClipPatch(transform, { scale: scaleForShare(source, view, share / 100) }, shape, source, view))}
      />
      <Choice
        panel
        label="怎麼出現"
        value={faded ? "fade" : "cut"}
        disabled={disabled}
        options={[{ value: "cut", label: "直接出現、直接消失" }, { value: "fade", label: "淡入、淡出" }]}
        onChange={(next) => run("疊加的出現方式", { type: "set_clip_creative", clipId: clip.id, patch: { transitionIn: next === "fade" ? FADE : null, transitionOut: next === "fade" ? FADE : null } })}
      />
      <SteadyChoice controller={controller} view={view} clip={clip} />
      {photo ? (
        <>
          <CheckField
            label="整支影片都顯示（Logo、浮水印）"
            checked={clip.whole}
            disabled={disabled || (!clip.whole && !alone)}
            onChange={(whole) => (whole ? own("整支都顯示", { whole: true }) : run("只顯示一段", ...releaseWholeCommands(view, clip, playhead)))}
          />
          {!clip.whole && !alone ? <p className="text-xs text-slate-400">同一條軌道上還有別的圖片，不能整支都顯示：先把別的刪掉，或重新加一張。</p> : null}
        </>
      ) : null}
      <details className="rounded-xl bg-slate-800/50 px-3 text-sm">
        <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
          <FoldArrow />
          微調（位置、旋轉、透明度）
        </summary>
        <div className="space-y-3 pb-3">
          <RangeSlider label="左右" value={(transform.x / view.width) * 100} min={-100} max={100} step={0.5} format={(value) => offsetText(value, "往左", "往右")} disabled={disabled} onCommit={(value) => place("疊加的位置", { x: pixels(value, view.width) })} />
          <RangeSlider label="上下" value={(transform.y / view.height) * 100} min={-100} max={100} step={0.5} format={(value) => offsetText(value, "往上", "往下")} disabled={disabled} onCommit={(value) => place("疊加的位置", { y: pixels(value, view.height) })} />
          <RangeSlider label="旋轉（順時針）" value={transform.rotation} min={-180} max={180} step={1} format={(value) => `${Math.round(value)}°`} disabled={disabled} onCommit={(rotation) => place("疊加的角度", resizeClipPatch(transform, { rotation }, shape, source, view))} />
          <RangeSlider label="不透明度" value={transform.opacity * 100} min={0} max={100} step={1} format={(value) => `${Math.round(value)}%`} disabled={disabled} onCommit={(value) => place("疊加的透明度", { opacity: Math.min(1, Math.max(0, value / 100)) })} />
        </div>
      </details>
    </div>
  );
}
