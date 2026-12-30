import { describe, expect, it } from "vitest";
import { draggedLength, dragText, PAN_ZONE, panSpeed, type DragStart } from "./clipDrag";

const start = (patch: Partial<DragStart> = {}): DragStart => ({ edge: "end", start: 4, end: 10, range: { min: 1 / 30, max: 8, limit: "source" }, playhead: 0, pps: 50, fps: 30, ...patch });

describe("手指拉頭尾", () => {
  it("拉結尾：往右變長、往左變短；拉開頭相反；長度都是整數格", () => {
    expect(draggedLength(start(), 50)).toEqual({ seconds: 7, stopped: null });
    expect(draggedLength(start(), -100)).toEqual({ seconds: 4, stopped: null });
    expect(draggedLength(start({ edge: "start" }), 50)).toEqual({ seconds: 5, stopped: null });
    const { seconds } = draggedLength(start(), 13);
    expect(seconds * 30).toBeCloseTo(Math.round(seconds * 30), 9);
  });

  it("拉到底就停住，說得出原因；最短留 0.2 秒，本來更短的不會變長", () => {
    expect(draggedLength(start(), 500)).toEqual({ seconds: 8, stopped: "source" });
    expect(draggedLength(start(), -500)).toEqual({ seconds: 0.2, stopped: "short" });
    expect(draggedLength(start({ start: 4, end: 4.1 }), 0).seconds).toBeCloseTo(0.1, 9);
  });

  it("靠近播放頭會吸過去", () => {
    expect(draggedLength(start({ playhead: 8 }), -95).seconds).toBe(4);
    expect(draggedLength(start({ playhead: 8 }), -80).seconds).toBeCloseTo(4.4, 9);
    expect(draggedLength(start({ edge: "start", playhead: 6 }), 106).seconds).toBe(4);
  });

  it("手指靠邊時時間軸自己捲，越靠邊越快", () => {
    expect(panSpeed(200, 390)).toBe(0);
    expect(panSpeed(PAN_ZONE + 1, 390)).toBe(0);
    expect(panSpeed(20, 390)).toBeLessThan(0);
    expect(panSpeed(0, 390)).toBeLessThan(panSpeed(20, 390));
    expect(panSpeed(389, 390)).toBeGreaterThan(5);
  });

  it("顯示的字", () => {
    expect(dragText(4, { seconds: 3.2, stopped: null })).toBe("片段長度 3.2 秒（短了 0.8 秒）");
    expect(dragText(4, { seconds: 6, stopped: "source" })).toBe("片段長度 6.0 秒（長了 2.0 秒，原本的檔案就到這裡）");
    expect(dragText(4, { seconds: 4, stopped: null })).toBe("片段長度 4.0 秒");
  });
});
