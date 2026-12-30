import { useLayoutEffect, useState } from "react";
import type { GraphicPatch } from "@cut/editor-core";
import { formatTimecode, type GraphicView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import type { Selection, Span } from "../state/selection";
import { fontChoices } from "../media/captions";
import { ANCHORS, anchorOf, titleBox, titleSpot } from "../media/overlayPlace";
import { mainEnd } from "../media/plan";
import {
  anchorTitlePatch, duplicateTitle, hideTitlePatch, lookOf, TITLE_ANIMATIONS, TITLE_LOOKS, titleNoun, titlePatch, wholeTitlePatch, type TitleChange,
} from "../media/titleStyles";
import { measureText } from "../media/titles";
import { toast } from "../lib/toast";
import { offsetText } from "./FramePicker";
import { FindingPerson, useFindPerson, warnTooHidden } from "./HideTitle";
import { TimeRow } from "./TimeRow";
import { Button, CheckField, Choice, ColorField, RangeSlider, ToolTabs } from "./ui";

const TOOLS = [
  { id: "text", label: "文字" },
  { id: "place", label: "位置" },
  { id: "time", label: "時間" },
] as const;
type Tool = (typeof TOOLS)[number]["id"];

/** 選到字卡、貼圖之後的編輯面板。每改一個設定就是一筆可以復原的修改。 */
export function TitlePanel({ controller, view, title, playhead, onAdded, onClose }: {
  controller: SessionController;
  view: ProjectView;
  title: GraphicView;
  playhead: number;
  onAdded: (selection: Selection, span: Span) => void;
  onClose: () => void;
}) {
  const [tool, setTool] = useState<Tool>("text");
  const noun = titleNoun(title);
  const disabled = !view.editable.timeline;
  const [text, setText] = useState(title.text);
  useLayoutEffect(() => setText(title.text), [title.text]);

  const save = (label: string, patch: GraphicPatch) => {
    if (Object.keys(patch).length) controller.edit({ type: "batch", label: `${noun}：${label}`, commands: [{ type: "update_motion_graphic", graphicId: title.id, patch }] });
  };
  const change = (label: string, next: TitleChange) => save(label, titlePatch(title, next, view, measureText));

  const commitText = () => {
    if (text === title.text) return;
    if (!text.trim()) {
      toast(`${noun}不能是空的；不要的話按「刪除」。`, "error");
      setText(title.text);
      return;
    }
    change("改字", { text });
  };
  const remove = () => {
    if (controller.edit({ type: "delete_motion_graphic", graphicId: title.id })) onClose();
  };
  const copy = () => {
    const added = duplicateTitle(controller.session!.history.present, view, title, measureText);
    if (added && controller.edit(added.command)) onAdded({ kind: "graphic", id: added.id }, added.span);
  };

  return (
    <div className="space-y-3" data-testid="title-panel">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{noun}：{title.text}</div>
          <div className="font-mono text-xs text-slate-400 tabular-nums">{formatTimecode(title.start, view.fps)} → {formatTimecode(title.end, view.fps)}{title.whole ? "（整支都顯示）" : ""}</div>
        </div>
        <Button onClick={() => {
          commitText();
          onClose();
        }}>完成</Button>
      </div>
      {!title.supported ? (
        <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200">這是電腦版的動畫字卡（逐字動畫、跟著主體跑的標籤）：手機畫不出來，要改內容請在電腦上用 Editkin。這裡只能刪除。</p>
      ) : (
        <>
          <ToolTabs label={`${noun}工具`} tools={TOOLS} value={tool} onChange={setTool} />
          {tool === "text" ? (
            <TextTools title={title} view={view} disabled={disabled} text={text} setText={setText} commitText={commitText} change={change} />
          ) : tool === "place" ? (
            <PlaceTools controller={controller} title={title} view={view} disabled={disabled} playhead={playhead} save={save} change={change} />
          ) : (
            <TimeTools title={title} view={view} disabled={disabled} playhead={playhead} save={save} change={change} />
          )}
        </>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={disabled || !title.supported} onClick={copy}>複製一個</Button>
        <Button tone="danger" disabled={disabled} onClick={remove}>刪除</Button>
      </div>
    </div>
  );
}

type Change = (label: string, next: TitleChange) => void;
type Save = (label: string, patch: GraphicPatch) => void;

function TextTools({ title, view, disabled, text, setText, commitText, change }: {
  title: GraphicView;
  view: ProjectView;
  disabled: boolean;
  text: string;
  setText: (text: string) => void;
  commitText: () => void;
  change: Change;
}) {
  const short = Math.min(view.width, view.height);
  const look = lookOf(title);
  const sticker = title.kind === "tag";
  return (
    <div className="space-y-3">
      <textarea
        value={text}
        rows={2}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commitText}
        className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-base disabled:opacity-50"
        aria-label={sticker ? "貼圖" : "字卡文字"}
      />
      {/* 字級用畫面短邊的幾 % 表示：專案像素（例如 130）對使用者沒有意義，換了畫面比例也會變。 */}
      <RangeSlider
        label="大小"
        value={(title.fontSize / short) * 100}
        min={2}
        max={40}
        step={0.5}
        format={(value) => `${value.toFixed(1)}%`}
        disabled={disabled}
        onCommit={(share) => {
          const fontSize = Math.max(1, Math.round((share / 100) * short));
          if (fontSize !== title.fontSize) change("大小", { fontSize });
        }}
      />
      {sticker ? null : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Choice
              panel
              label="樣式"
              value={look ?? "custom"}
              disabled={disabled}
              options={[...TITLE_LOOKS.map(({ id, label }) => ({ value: id, label })), ...(look ? [] : [{ value: "custom", label: "自訂", disabled: true }])]}
              onChange={(id) => {
                const next = TITLE_LOOKS.find((item) => item.id === id);
                if (next) change(`樣式：${next.label}`, { look: next });
              }}
            />
            <Choice panel label="字型" value={title.fontFamily} disabled={disabled} options={fontChoices(title.fontFamily)} onChange={(fontFamily) => change("字型", { fontFamily })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <ColorField label="文字顏色" value={title.textColor} disabled={disabled} onCommit={(textColor) => change("文字顏色", { textColor })} />
            <ColorField label={title.own?.panel ? "底色" : "外框顏色"} value={title.backgroundColor} disabled={disabled} onCommit={(backgroundColor) => change(title.own?.panel ? "底色" : "外框顏色", { backgroundColor })} />
          </div>
        </>
      )}
    </div>
  );
}

function PlaceTools({ controller, title, view, disabled, playhead, save, change }: {
  controller: SessionController;
  title: GraphicView;
  view: ProjectView;
  disabled: boolean;
  playhead: number;
  save: Save;
  change: Change;
}) {
  // 播放頭不在這張字卡的時間裡（從時間軸點過來）：看它一開始的那一格。
  const { find, finding } = useFindPerson(controller, view, playhead >= title.start && playhead < title.end ? playhead : title.start);
  const under = title.own?.under ?? false;
  const hide = () => void find(({ cover, view: now }) => {
    const latest = now.graphics.find(({ id }) => id === title.id);
    if (!latest) return;
    const patch = hideTitlePatch(latest, cover, now, measureText);
    save("躲在人後面", patch);
    warnTooHidden(cover, titleBox({ ...latest, ...patch } as GraphicView, now, measureText), now);
  });
  const box = titleBox(title, view, measureText);
  const anchor = anchorOf(box, view);
  const percentX = (box.cx / view.width - 0.5) * 100;
  const percentY = (box.cy / view.height - 0.5) * 100;
  const moveTo = (cx: number, cy: number) => save("位置", { ...titleSpot(box, cx, cy, view) });
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">也可以直接在上面的預覽按住它拖動。</p>
      <Choice
        panel
        label="放在哪裡"
        value={anchor ?? "custom"}
        disabled={disabled}
        options={[...ANCHORS.map(({ id, label }) => ({ value: id, label })), ...(anchor ? [] : [{ value: "custom" as const, label: "自己拖的位置", disabled: true }])]}
        onChange={(next) => {
          if (next !== "custom") save("位置", anchorTitlePatch(title, next, view, measureText));
        }}
      />
      <RangeSlider label="左右" value={percentX} min={-50} max={50} step={0.5} format={(value) => offsetText(value, "往左", "往右")} disabled={disabled} onCommit={(value) => moveTo((value / 100 + 0.5) * view.width, box.cy)} />
      <RangeSlider label="上下" value={percentY} min={-50} max={50} step={0.5} format={(value) => offsetText(value, "往上", "往下")} disabled={disabled} onCommit={(value) => moveTo(box.cx, (value / 100 + 0.5) * view.height)} />
      <RangeSlider label="旋轉（順時針）" value={title.own?.rotation ?? 0} min={-180} max={180} step={1} format={(value) => `${Math.round(value)}°`} disabled={disabled} onCommit={(rotation) => change("旋轉", { rotation })} />
      <CheckField label="躲在人後面" checked={under} disabled={disabled || finding} onChange={(on) => (on ? hide() : change("回到最上面", { under: false }))} />
      {finding ? <FindingPerson /> : under ? <p className="text-xs text-slate-400">人走到字前面就會擋住字。只認得人：貓狗、東西不會擋。輸出會比較久。</p> : null}
    </div>
  );
}

function TimeTools({ title, view, disabled, playhead, save, change }: { title: GraphicView; view: ProjectView; disabled: boolean; playhead: number; save: Save; change: Change }) {
  const { fps } = view;
  const last = mainEnd(view);
  const frames = (seconds: number) => Math.round(seconds * fps);
  const setStart = (start: number) => {
    // 只改開始會讓結束跟著動；這裡固定結束的時間，符合「把開頭往前、往後拉」的直覺（字幕也是這樣）。
    if (frames(start) >= frames(title.end)) return toast("開始時間要早於結束時間。", "error");
    if (start >= 0) save("時間", { timelineStart: start, duration: (frames(title.end) - frames(start)) / fps });
  };
  const setEnd = (end: number) => {
    if (frames(end) <= frames(title.start)) return toast("結束時間要晚於開始時間。", "error");
    // 比影片長的話，最後會多一段只有字的黑畫面。
    if (end > last + 1e-6 && end > title.end) return toast("已經到影片結尾了。", "info");
    save("時間", { duration: (frames(end) - frames(title.start)) / fps });
  };
  return (
    <div className="space-y-3">
      <CheckField label="整支影片都顯示" checked={title.whole} disabled={disabled} onChange={(whole) => save(whole ? "整支都顯示" : "只顯示一段", wholeTitlePatch(view, title, whole, playhead))} />
      {title.whole ? <p className="text-xs text-slate-400">影片變長、變短時會自己跟著改。</p> : (
        <>
          <TimeRow label="開始" value={title.start} fps={fps} disabled={disabled} onStep={(delta) => setStart((frames(title.start) + delta) / fps)} onPlayhead={() => setStart(playhead)} />
          <TimeRow label="結束" value={title.end} fps={fps} disabled={disabled} onStep={(delta) => setEnd((frames(title.end) + delta) / fps)} onPlayhead={() => setEnd(playhead)} />
        </>
      )}
      <Choice panel label="怎麼出現" value={title.own?.still ? "none" : title.animation} disabled={disabled} options={TITLE_ANIMATIONS} onChange={(animation) => change("出現方式", { animation })} />
    </div>
  );
}
