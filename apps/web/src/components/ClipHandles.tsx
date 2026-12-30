import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { ClipEdge, ResizeRange } from "@cut/editor-core";
import type { ClipView } from "@cut/project-adapter";
import { draggedLength, panSpeed, type DragResult, type DragStart } from "../media/clipDrag";

/** 把手的寬度（在片段外面），和手指按得到的範圍：把手太窄，按不準就變成捲時間軸。 */
const BAR_WIDTH = 16;
const OUTSIDE = 36;
const INSIDE = 10;

/** 可以拉的兩頭：各能拉到哪裡。 */
export type ClipRanges = Record<ClipEdge, ResizeRange>;

export interface ClipResizing {
  ranges: ClipRanges;
  /** 還沒拉之前多長（秒）。 */
  length: number;
  /** 拉到一半：現在多長、為什麼停住。 */
  text: string | null;
  /** 手指按下去：停下播放。 */
  onGrab: () => void;
  /** 拉到一半；pan：時間軸自己捲了幾個像素（手指靠邊時）。 */
  onDrag: (edge: ClipEdge, result: DragResult, pan: number) => void;
  /** 放開。null：被系統打斷（來電、切換 App），不算數。 */
  onDrop: (edge: ClipEdge, seconds: number | null) => void;
}

interface HandleProps extends Omit<ClipResizing, "length" | "text"> {
  clip: ClipView;
  edge: ClipEdge;
  name: string;
  pps: number;
  fps: number;
  playhead: number;
  /** 時間軸捲動的那個框：手指靠近它的左右邊緣時自己捲。 */
  frame: RefObject<HTMLDivElement | null>;
}

interface Drag {
  pointer: number;
  from: DragStart;
  startX: number;
  x: number;
  pan: number;
  request: number;
  result: DragResult;
}

/** 選到的片段兩頭的白色把手：用手指拉，片段變短或變長；鍵盤的左右鍵一次一格。 */
export function ClipHandles(props: Omit<HandleProps, "edge">) {
  return (
    <>
      <Handle {...props} edge="start" />
      <Handle {...props} edge="end" />
    </>
  );
}

function Handle({ clip, edge, name, pps, fps, playhead, ranges, frame, onGrab, onDrag, onDrop }: HandleProps) {
  const drag = useRef<Drag | null>(null);
  const latest = useRef({ onDrag, onDrop });
  latest.current = { onDrag, onDrop };
  // 拉到一半把手不見了（另一根手指按了「完成」）：當作取消，不要讓時間軸停在拉到一半的樣子。
  useEffect(() => () => {
    if (!drag.current) return;
    cancelAnimationFrame(drag.current.request);
    drag.current = null;
    latest.current.onDrop(edge, null);
  }, [edge]);

  const range = ranges[edge];
  /** 手指移動的事件比畫面更新還多：一次畫面更新只算一次，順便處理靠邊時自己捲。 */
  const step = () => {
    const state = drag.current;
    const box = frame.current?.getBoundingClientRect();
    if (!state || !box) return;
    state.pan += panSpeed(state.x - box.left, box.width);
    const dx = state.x - state.startX + state.pan;
    const result = draggedLength(state.from, dx);
    // 已經拉到底了：再捲只會把片段捲出畫面。
    if (result.stopped) state.pan = clampPan(state, result);
    state.result = result;
    latest.current.onDrag(edge, result, state.pan);
    state.request = requestAnimationFrame(step);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    onGrab();
    const from: DragStart = { edge, start: clip.start, end: clip.end, range, playhead, pps, fps };
    drag.current = { pointer: event.pointerId, from, startX: event.clientX, x: event.clientX, pan: 0, request: requestAnimationFrame(step), result: { seconds: clip.duration, stopped: null } };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current.x = event.clientX;
  };
  const finish = (event: PointerEvent<HTMLDivElement>, keep: boolean) => {
    const state = drag.current;
    if (state?.pointer !== event.pointerId) return;
    cancelAnimationFrame(state.request);
    drag.current = null;
    state.x = event.clientX;
    onDrop(edge, keep ? draggedLength(state.from, state.x - state.startX + state.pan).seconds : null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    const change = ((event.shiftKey ? 10 : 1) * direction * (edge === "end" ? 1 : -1)) / fps;
    onDrop(edge, Math.min(range.max, Math.max(range.min, clip.duration + change)));
  };

  const left = edge === "start" ? clip.start * pps - OUTSIDE : clip.end * pps - INSIDE;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`拉「${name}」的${edge === "start" ? "開頭" : "結尾"}`}
      aria-valuemin={Number(range.min.toFixed(2))}
      aria-valuemax={Number(range.max.toFixed(2))}
      aria-valuenow={Number(clip.duration.toFixed(2))}
      aria-valuetext={`${clip.duration.toFixed(1)} 秒`}
      data-testid={`clip-handle-${edge}`}
      className={`absolute top-0 bottom-0 z-20 flex cursor-ew-resize touch-none py-1 [-webkit-touch-callout:none] ${edge === "start" ? "justify-end" : "justify-start"}`}
      style={{ left, width: OUTSIDE + INSIDE, [edge === "start" ? "paddingRight" : "paddingLeft"]: INSIDE }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onKeyDown={onKeyDown}
      // 手指按在把手上不是在滑時間軸：不讓外面的捲動邏輯以為使用者在移動播放頭。
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className={`flex items-center justify-center bg-white text-slate-900 shadow ${edge === "start" ? "rounded-l-md" : "rounded-r-md"}`} style={{ width: BAR_WIDTH }} aria-hidden="true">
        <span className="h-3.5 w-0.5 rounded bg-slate-500" />
      </span>
    </div>
  );
}

/** 停在底的時候，捲動量只留到剛好讓片段停在那裡的程度。 */
function clampPan({ from, startX, x, pan }: Drag, { seconds }: DragResult): number {
  const reach = (seconds - (from.end - from.start)) * from.pps * (from.edge === "end" ? 1 : -1);
  const needed = reach - (x - startX);
  return pan > 0 ? Math.min(pan, Math.max(0, needed)) : Math.max(pan, Math.min(0, needed));
}
