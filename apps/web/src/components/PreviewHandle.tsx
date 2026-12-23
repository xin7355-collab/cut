import { useRef, useState, type PointerEvent } from "react";
import { snapMove, type PlacedBox } from "../media/overlayPlace";
import type { Size } from "../media/placement";

/** 手指要按得到的最小範圍（Apple 建議 44pt）：小貼圖的外框照畫，感應範圍往外多一點。 */
const MIN_TOUCH = 44;

/**
 * 選到的字卡、圖片、子母畫面在預覽上的外框：按住就能拖到想要的位置，靠近畫面正中間會自己對準。
 * 拖動中只移動外框並請預覽重畫（onDrag），放開手指才存成一筆修改（onDrop）：不然拖一下就是幾十筆復原紀錄。
 */
export function PreviewHandle({ box, project, scale, movable, label, onDrag, onDrop }: {
  box: PlacedBox;
  project: Size;
  /** 專案像素換成 CSS 像素的倍數。 */
  scale: number;
  movable: boolean;
  label: string;
  onDrag: (move: { dx: number; dy: number } | null) => void;
  onDrop: (dx: number, dy: number) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const start = useRef<{ pointer: number; x: number; y: number; dx: number; dy: number } | null>(null);
  const [guides, setGuides] = useState({ x: false, y: false });

  const move = (event: PointerEvent) => {
    const from = start.current;
    if (!from || event.pointerId !== from.pointer) return;
    const { dx, dy, centredX, centredY } = snapMove(box, (event.clientX - from.x) / scale, (event.clientY - from.y) / scale, project);
    Object.assign(from, { dx, dy });
    element.current!.style.translate = `${dx * scale}px ${dy * scale}px`;
    if (centredX !== guides.x || centredY !== guides.y) setGuides({ x: centredX, y: centredY });
    onDrag({ dx, dy });
  };
  const finish = (event: PointerEvent, keep: boolean) => {
    const from = start.current;
    if (!from || event.pointerId !== from.pointer) return;
    start.current = null;
    element.current!.style.translate = "";
    setGuides({ x: false, y: false });
    onDrag(null);
    // 手指抖一下不算移動：點一下外框不會多一筆復原紀錄。
    if (keep && Math.hypot(from.dx, from.dy) * scale > 2) onDrop(from.dx, from.dy);
  };

  const width = box.width * scale;
  const height = box.height * scale;
  const reach = { x: Math.max(4, (MIN_TOUCH - width) / 2), y: Math.max(4, (MIN_TOUCH - height) / 2) };
  return (
    <>
      {guides.x ? <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-amber-300" aria-hidden="true" /> : null}
      {guides.y ? <span className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-amber-300" aria-hidden="true" /> : null}
      <div
        ref={element}
        role="img"
        aria-label={movable ? `${label}：按住拖動可以移動位置` : label}
        data-testid="preview-handle"
        className={`absolute touch-none ${movable ? "cursor-move" : ""}`}
        style={{
          left: box.cx * scale - width / 2 - reach.x,
          top: box.cy * scale - height / 2 - reach.y,
          width: width + 2 * reach.x,
          height: height + 2 * reach.y,
          rotate: `${box.rotation}deg`,
        }}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
          if (!movable || start.current) return;
          // 手指滑出外框、滑出預覽也繼續收得到移動。
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0 };
        }}
        onPointerMove={move}
        onPointerUp={(event) => finish(event, true)}
        onPointerCancel={(event) => finish(event, false)}
      >
        <span className="absolute rounded border-2 border-dashed border-amber-300 shadow-[0_0_0_1px_rgba(0,0,0,0.6)]" style={{ left: reach.x - 2, right: reach.x - 2, top: reach.y - 2, bottom: reach.y - 2 }} />
      </div>
    </>
  );
}
