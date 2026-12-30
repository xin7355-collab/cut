import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Sample } from "../media/samples";
import { CLOSE_UP, movedTo, pulled, viewAt, type Frame } from "../media/spotFrame";

type Corner = { x: 1 | -1; y: 1 | -1 };
const CORNERS: readonly Corner[] = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: 1, y: 1 }];
/** 按一次方向鍵移多少（佔畫面的比例）。 */
const KEY_STEP = 0.01;
/** 手指移動超過幾像素才算拖：點一下的時候手指多少會滑一點。 */
const DRAG_FROM = 5;
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const percent = (share: number) => `${share * 100}%`;

/**
 * 影片的一格，上面有一個框：點一下框就到那裡，按住框可以拖，拉四個角調大小。
 * 只有框和角會攔住手指：直的影片佔掉大半個螢幕，整張都攔的話頁面就滑不動了。
 */
export function SpotFrame({ still, frame, close, disabled, onChange }: { still: Sample; frame: Frame; close: boolean; disabled: boolean; onChange: (frame: Frame) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const grab = useRef<{ pointer: number; x: number; y: number; corner: Corner | null; to: Frame | null } | null>(null);
  const [draft, setDraft] = useState<Frame | null>(null);
  const shown = draft ?? frame;
  const zoom = close ? CLOSE_UP : 1;
  // 拖的時候看的地方不動（框才跟得上手指），放開才移到中間。
  const view = viewAt(frame, zoom);

  useLayoutEffect(() => {
    const { width, height, pixels } = still;
    Object.assign(canvas.current!, { width, height });
    canvas.current!.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  }, [still]);

  /** 把框移到手指點的地方。 */
  const place = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const { left, top, width, height } = sheet.current!.getBoundingClientRect();
    onChange(movedTo(frame, (clientX - left) / width, (clientY - top) / height));
  };
  const start = (event: PointerEvent, corner: Corner | null) => {
    event.stopPropagation();
    if (disabled || grab.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grab.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, corner, to: null };
  };
  const move = (event: PointerEvent) => {
    const from = grab.current;
    if (!from || event.pointerId !== from.pointer) return;
    const [right, down] = [event.clientX - from.x, event.clientY - from.y];
    if (!from.to && Math.hypot(right, down) < DRAG_FROM) return;
    const { width, height } = sheet.current!.getBoundingClientRect();
    from.to = from.corner ? pulled(frame, from.corner, right / width, down / height, still) : movedTo(frame, frame.x + right / width, frame.y + down / height);
    setDraft(from.to);
  };
  const finish = (event: PointerEvent, keep: boolean) => {
    const from = grab.current;
    if (!from || event.pointerId !== from.pointer) return;
    grab.current = null;
    setDraft(null);
    if (!keep) return;
    if (from.to) onChange(from.to);
    // 沒有拖，只是點一下：要遮的東西剛好在框裡、在角的旁邊，也要點得到。
    else place(event);
  };
  const drag = (corner: Corner | null) => ({
    onPointerDown: (event: PointerEvent) => start(event, corner), onPointerMove: move, onPointerUp: (event: PointerEvent) => finish(event, true), onPointerCancel: (event: PointerEvent) => finish(event, false),
  });
  const press = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    if (!arrow || disabled) return;
    event.preventDefault();
    const [dx, dy] = arrow.map((side) => (side * KEY_STEP) / zoom) as [number, number];
    onChange(event.shiftKey ? pulled(frame, { x: 1, y: 1 }, dx, dy, still) : movedTo(frame, frame.x + dx, frame.y + dy));
  };

  return (
    <div className="relative mx-auto overflow-hidden rounded-lg bg-black" style={{ aspectRatio: `${still.width} / ${still.height}`, width: `min(100%, calc(60svh * ${still.width / still.height}))` }} data-testid="spot-sheet">
      <div
        ref={sheet}
        className={`absolute ${draft ? "" : "transition-[left,top,width,height] duration-200 motion-reduce:transition-none"}`}
        style={{ width: percent(zoom), height: percent(zoom), left: percent(-view.x * zoom), top: percent(-view.y * zoom) }}
        onClick={(event) => {
          if (!disabled) place(event);
        }}
      >
        <canvas ref={canvas} className="h-full w-full" aria-hidden="true" />
        <div
          tabIndex={0}
          role="group"
          aria-label="要遮的範圍：按住拖動，拉四個角調大小；鍵盤用方向鍵移動，加 Shift 調大小"
          data-testid="spot-frame"
          className="absolute cursor-move touch-none border-2 border-amber-300 bg-amber-300/15 shadow-[0_0_0_1px_rgba(0,0,0,0.7)] before:absolute before:inset-[min(0px,calc((100%-44px)/2))] before:content-['']"
          style={{ left: percent(shown.x - shown.width / 2), top: percent(shown.y - shown.height / 2), width: percent(shown.width), height: percent(shown.height) }}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={press}
          {...drag(null)}
        >
          {CORNERS.map((corner) => (
            // 整個放在框的外面：框很小的時候，四個角、框的中間都還按得到，不會互相蓋住。
            <span
              key={`${corner.x}${corner.y}`}
              data-testid={`spot-corner-${corner.x < 0 ? "left" : "right"}-${corner.y < 0 ? "top" : "bottom"}`}
              className={`absolute h-11 w-11 touch-none ${corner.x < 0 ? "right-full" : "left-full"} ${corner.y < 0 ? "bottom-full" : "top-full"} ${corner.x === corner.y ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
              {...drag(corner)}
            >
              <span className={`absolute h-4 w-4 rounded-full border-2 border-slate-950 bg-amber-300 ${corner.x < 0 ? "-right-2" : "-left-2"} ${corner.y < 0 ? "-bottom-2" : "-top-2"}`} />
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
