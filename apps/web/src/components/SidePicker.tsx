import { useLayoutEffect, useState } from "react";
import { DEFAULT_CROP, MAX_SIDE_LABEL, MAX_SIDE_PICTURES, SIDE_ZOOM, type ClipView, type ProjectView, type SideCrop, type SideLayout } from "@cut/project-adapter";
import type { Selection, Span } from "../state/selection";
import { useDraft } from "../state/useDraft";
import type { SessionController } from "../state/useSession";
import type { Draft } from "../media/draft";
import { useMedia } from "../media/library";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { cellSizeOf, mainVideoTrack, visualSegments } from "../media/plan";
import { cellName, cropRoom } from "../media/sideBySide";
import {
  addBeside, cellCommand, cellsOf, leadWith, lonelyPhotos, mergeClips, mergeProblem, pairPhotos, removeCell, sideableProblem, splitSide, styleCommand, swapCommand, type SideResult,
} from "../media/sideEdit";
import { panelOf } from "../media/sidePicture";
import { toast } from "../lib/toast";
import { FilePickButton } from "./media";
import { Button, Choice, Help, RangeSlider, Section } from "./ui";

const LINES = [
  { value: "none", label: "沒有" },
  { value: "#FFFFFF", label: "白色" },
  { value: "#000000", label: "黑色" },
] as const;

/** 一鍵標好的字：兩格是之前、之後，三格中間多一個過程。 */
const BEFORE_AFTER: Readonly<Record<number, readonly string[]>> = { 2: ["之前", "之後"], 3: ["之前", "過程", "之後"] };

const say = (text: string, notes: readonly string[]) => toast([text, ...notes].join(""), notes.length ? "info" : "success");

/** 並排：旁邊再放一兩個畫面；排好之後調排法、每一格露出哪裡、用誰的聲音，或拆回一段一段。 */
export function SidePicker({ controller, view, clip, onShow }: { controller: SessionController; view: ProjectView; clip: ClipView; onShow: (selection: Selection, span: Span) => void }) {
  const session = controller.session!;
  const media = useMedia(session.key);
  const draft = useDraft(controller);
  const [busy, setBusy] = useState<string | null>(null);
  const problem = sideableProblem(view, clip);
  const disabled = busy !== null || problem !== null;

  /** 做完選到並排好的那一段：主要的可能換成另一段了，播放頭也要在看得到它的地方。 */
  const build = async <Made extends SideResult>(label: string, make: (draft: Draft) => Made): Promise<Made | null> => {
    const result = await draft(label, make);
    const shown = result && mainVideoTrack(result.view)?.clips.find(({ id }) => id === result.made.clipId);
    if (shown) onShow({ kind: "clip", id: shown.id }, shown);
    return result && result.made;
  };

  const addFiles = async (files: File[]) => {
    setBusy("讀取照片、影片中…");
    try {
      const { usable, failed } = await readPicked(files, (current, total) => setBusy(`讀取照片、影片 ${current}／${total}…`));
      const made = await build("並排：旁邊再放一個", (current) => addBeside(current, clip.id, usable.map(({ file, info }) => ({ name: file.name, info }))));
      if (!made) return;
      const problems = [...failed, ...made.problems];
      if (!made.added.length) {
        toast(`沒有可以並排的檔案。${describeProblems(problems)}`, "error");
        return;
      }
      rememberMedia(session.key, made.added.map(({ assetId, index }) => [assetId, usable[index]!] as const));
      if (problems.length) toast(`排好了。${made.notes.join("")}${describeProblems(problems)}`, "error");
      else say("排好了。", made.notes);
    } catch (error) {
      toast(`讀檔案時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const picker = (text: string, main: boolean) => (
    <FilePickButton accept="image/*,video/*" what="照片、影片" tone={main ? "primary" : "neutral"} disabled={disabled} onFiles={addFiles} testId="side-input" className="w-full">{text}</FilePickButton>
  );

  return (
    <div className="space-y-3" data-testid="side-picker">
      {clip.side ? <SideOptions controller={controller} view={view} clip={clip} disabled={disabled} build={build} /> : (
        <>
          <p className="text-sm text-slate-300">把兩三個畫面排在一起：直的照片放進橫的影片，兩邊就不會空著；也可以做「之前、之後」對比。</p>
          {picker("從手機選，放到這一段旁邊", true)}
          <MergeButtons view={view} clip={clip} disabled={disabled} build={build} />
        </>
      )}
      {clip.side && cellsOf(clip).length < MAX_SIDE_PICTURES ? picker("旁邊再放一個", false) : null}
      {clip.side ? <Button className="w-full" disabled={disabled} onClick={() => void build("並排拆開", (current) => splitSide(current, media, clip.id)).then((made) => made && say("拆開了，每個畫面變回自己的一段。", made.notes))}>拆開，變回一段一段</Button> : null}
      {busy ? <p className="text-sm text-slate-400" role="status">{busy}</p> : null}
      {problem ? <p className="text-xs text-slate-400">{problem}</p> : null}
      <Help summary="並排怎麼用？">
        <p>照片、影片都可以，一段最多 {MAX_SIDE_PICTURES} 個。只會有一支影片的聲音，兩支影片時可以選要聽哪一支。</p>
        <p>做「之前、之後」對比：點之前的那一段，從手機選之後的照片或影片，再把「標上文字」換成「之前、之後」。</p>
        <p>並排的片段不能去背，畫面也不會跟著人：每一格要露出哪裡，在這裡自己調。</p>
        <p>這是掌鏡自己的功能：電腦版 Editkin 打開時，只看得到主要的那一個畫面。</p>
      </Help>
    </div>
  );
}

type Build = <Made extends SideResult>(label: string, make: (draft: Draft) => Made) => Promise<Made | null>;

/** 已經在時間軸上的：和後面一段、兩段排在一起。 */
function MergeButtons({ view, clip, disabled, build }: { view: ProjectView; clip: ClipView; disabled: boolean; build: Build }) {
  const clips = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start);
  const from = clips.findIndex(({ id }) => id === clip.id);
  const group = (more: number) => clips.slice(from, from + 1 + more);
  const why = (more: number) => (group(more).length <= more ? "後面沒有那麼多段。" : mergeProblem(view, group(more)));
  const merge = (more: number) => void build("和後面的並排", (draft) => mergeClips(draft, group(more).map(({ id }) => id))).then((made) => made && say("排在一起了。", made.notes));
  if (from === clips.length - 1) return null;
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={disabled || why(1) !== null} onClick={() => merge(1)}>和後面那段並排</Button>
        <Button disabled={disabled || why(2) !== null} onClick={() => merge(2)}>和後面兩段並排</Button>
      </div>
      {!disabled && why(1) ? <p className="text-xs text-slate-400">和後面那段：{why(1)}</p> : null}
    </>
  );
}

/** 0～1 的位置：中間是 0.5。 */
const placeText = (percent: number, low: string, high: string) => (Math.abs(percent - 50) < 0.5 ? "中間" : `${percent < 50 ? low : high} ${Math.round(Math.abs(percent - 50) * 2)}%`);

function SideOptions({ controller, view, clip, disabled, build }: { controller: SessionController; view: ProjectView; clip: ClipView; disabled: boolean; build: Build }) {
  const media = useMedia(controller.session!.key);
  const side = clip.side!;
  const cells = cellsOf(clip);
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, cells.length - 1);
  /** 使用者選了「自己打」但還沒打字：專案裡還沒有字，選單要先停在這裡。 */
  const [typing, setTyping] = useState(false);
  const segment = visualSegments(view).find(({ clipId }) => clipId === clip.id);
  // 在電腦上被關掉的片段沒有畫面可以調，只能拆開。
  if (!segment?.side) return null;

  const { rects } = panelOf(segment, segment.side, media, view);
  const run = (label: string, command: Parameters<SessionController["edit"]>[0]) => controller.edit({ type: "batch", label: `並排：${label}`, commands: [command] });
  const name = (at: number) => view.assetById.get(cells[at]!.asset)?.name ?? cells[at]!.asset;
  const places = cells.map((_, at) => ({ value: at, label: `${cellName(rects[at]!)}：${name(at)}` }));
  const isVideo = (at: number) => view.assetById.get(cells[at]!.asset)?.kind === "video";
  const videos = places.filter(({ value }) => isVideo(value));

  const preset = BEFORE_AFTER[cells.length]!;
  const labelled = side.labels === null ? (typing ? "own" : "none") : side.labels.join("\n") === preset.join("\n") && !typing ? "preset" : "own";
  const setLabels = (labels: readonly string[] | null) => run("標上文字", styleCommand(clip, { labels: labels?.some(Boolean) ? [...labels] : null }));

  const cell = cells[index]!;
  const crop = cell.crop ?? DEFAULT_CROP;
  const room = cropRoom(cellSizeOf(media, segment.side.cells[index]!), rects[index]!, view, crop);
  const setCrop = (patch: Partial<SideCrop>) => run("露出哪裡", cellCommand(view, clip, index, { crop: { ...crop, ...patch } }));
  const length = view.assetById.get(cell.asset)?.duration ?? null;
  const partner = isVideo(index) && index !== side.at;

  return (
    <div className="space-y-3" data-testid="side-options">
      <div className="grid grid-cols-2 gap-2">
        <Choice
          panel
          label="怎麼排"
          value={side.layout ?? "auto"}
          disabled={disabled}
          options={[{ value: "auto", label: "自動" }, { value: "columns", label: "左右排" }, { value: "rows", label: "上下排" }, { value: "feature", label: cells.length > 2 ? "一大兩小" : "一大一小" }]}
          onChange={(next) => run("怎麼排", styleCommand(clip, { layout: next === "auto" ? null : (next as SideLayout) }))}
        />
        <Choice
          panel
          label="中間的線"
          value={side.line ?? "none"}
          disabled={disabled}
          options={side.line && !LINES.some(({ value }) => value === side.line) ? [...LINES, { value: side.line, label: "其他顏色" }] : LINES}
          onChange={(next) => run("中間的線", styleCommand(clip, { line: next === "none" ? null : (next as `#${string}`) }))}
        />
      </div>
      <Choice
        panel
        label="標上文字"
        value={labelled}
        disabled={disabled}
        options={[{ value: "none", label: "不標" }, { value: "preset", label: preset.join("、") }, { value: "own", label: "自己打" }]}
        onChange={(next) => {
          setTyping(next === "own");
          if (next === "preset") setLabels(preset);
          else if (next === "none" && side.labels) setLabels(null);
        }}
      />
      {labelled === "own" ? (
        <div className="grid grid-cols-2 gap-2">
          {cells.map((_, at) => (
            <LabelField
              key={at}
              name={`${cellName(rects[at]!)}的字`}
              value={side.labels?.[at] ?? ""}
              disabled={disabled}
              onCommit={(text) => setLabels(cells.map((_other, place) => (place === at ? text : side.labels?.[place] ?? "")))}
            />
          ))}
        </div>
      ) : null}
      {videos.length > 1 ? (
        <Choice
          panel
          label="聲音用哪一支（長度也照它）"
          value={side.at}
          disabled={disabled}
          options={videos}
          onChange={(next) => void build("並排：換一支的聲音", (draft) => ({ clipId: clip.id, notes: leadWith(draft, clip.id, next) })).then((made) => made?.notes.length && say("", made.notes))}
        />
      ) : null}
      <div className="space-y-3 rounded-xl bg-slate-800/50 p-3">
        <Choice label="調哪一個畫面" value={index} options={places} onChange={setPicked} />
        <RangeSlider label="露出左邊還是右邊" value={crop.x * 100} min={0} max={100} step={1} format={(value) => placeText(value, "左", "右")} disabled={disabled || !room.across} onCommit={(value) => setCrop({ x: value / 100 })} />
        <RangeSlider label="露出上面還是下面" value={crop.y * 100} min={0} max={100} step={1} format={(value) => placeText(value, "上", "下")} disabled={disabled || !room.down} onCommit={(value) => setCrop({ y: value / 100 })} />
        <RangeSlider label="放大" value={crop.zoom} min={SIDE_ZOOM.min} max={SIDE_ZOOM.max} step={0.05} format={(value) => `×${value.toFixed(2)}`} disabled={disabled} onCommit={(zoom) => setCrop({ zoom })} />
        {partner && length !== null ? (
          <>
            <RangeSlider label="這支從第幾秒開始放" value={cell.start} min={0} max={Math.max(0, length - 0.5)} step={0.1} format={(value) => `${value.toFixed(1)} 秒`} disabled={disabled} onCommit={(start) => run("從第幾秒開始", cellCommand(view, clip, index, { start }))} />
            {cell.start + clip.sourceDuration > length + 0.5 ? <p className="text-xs text-slate-400">這支比較短：放完會停在最後一格。</p> : null}
          </>
        ) : null}
        <div className="grid grid-cols-2 items-end gap-2">
          <Choice label="換到哪一格" value={index} disabled={disabled} options={cells.map((_, at) => ({ value: at, label: cellName(rects[at]!) }))} onChange={(next) => {
            if (run("換位置", swapCommand(view, clip, index, next))) setPicked(next);
          }} />
          <Button tone="danger" disabled={disabled} onClick={() => void build("並排：拿掉一個", (draft) => ({ clipId: clip.id, notes: removeCell(draft, media, clip.id, index) })).then((made) => made?.notes.length && say("", made.notes))}>拿掉這個畫面</Button>
        </div>
      </div>
    </div>
  );
}

/** 一格標的字：離開輸入框才存，不會打一個字就多一筆復原紀錄。 */
function LabelField({ name, value, disabled, onCommit }: { name: string; value: string; disabled: boolean; onCommit: (text: string) => void }) {
  const [text, setText] = useState(value);
  useLayoutEffect(() => setText(value), [value]);
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-slate-400">{name}</span>
      <input
        type="text"
        value={text}
        maxLength={MAX_SIDE_LABEL}
        disabled={disabled}
        placeholder="不標"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => text.trim() !== value && onCommit(text.trim())}
        className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-base text-slate-100 disabled:opacity-50"
        aria-label={name}
      />
    </label>
  );
}

/** 整支：連著好幾張方向和影片相反的照片，一次兩兩排好。沒有這種照片就不顯示。 */
export function PairPhotos({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const media = useMedia(controller.session?.key);
  const draft = useDraft(controller);
  const count = lonelyPhotos(view, media).flat().length;
  if (!count) return null;
  const way = view.width > view.height ? "直" : "橫";

  const pair = async () => {
    const result = await draft("照片並排", (current) => pairPhotos(current, media));
    if (result) say(`${result.made.photos} 張照片排成 ${result.made.groups} 組，影片現在 ${result.view.duration.toFixed(1)} 秒。`, result.made.notes);
  };

  return (
    <Section title={`${way}的照片並排：有 ${count} 張可以排`} testId="pair-photos">
      <p>{way}的照片一張一張放，畫面有一大半是空的。兩張（很瘦長的是三張）排在一起剛好填滿，照原本的順序；影片會跟著變短，因為兩張同時出現。</p>
      <Button tone="primary" className="w-full" disabled={!view.editable.timeline} onClick={() => void pair()}>把{way}的照片並排</Button>
      <p className="text-xs text-slate-400">只排連著放的照片。排好之後點那一段，在「並排」可以換排法、換位置、拆開。</p>
    </Section>
  );
}
