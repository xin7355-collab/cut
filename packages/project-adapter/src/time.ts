/**
 * 與 Editkin 0.15 `alignTime`（src/domain/editGraph.ts）相同的對齊公式。
 * 必須用同一個浮點運算順序：先乘 fps 再四捨五入再除回去，否則同一刀在電腦與手機可能差 1 個浮點位元，
 * Editkin 的重疊檢查（容差 1e-6）雖然放得過，但逐位元組比對與版本雜湊會不一致。
 */
export function alignTime(value: number, fps: number): number {
  return Math.round(value * fps) / fps;
}

export function toFrame(seconds: number, fps: number): number {
  return Math.round(seconds * fps);
}

export function fromFrame(frame: number, fps: number): number {
  return frame / fps;
}

/** 29.97 這類非整數影格率只在「顯示」時用名目 30；計算一律用原始 fps，避免把 23.976 簡化成 24。 */
export function nominalFps(fps: number): number {
  return Math.max(1, Math.round(fps));
}

/** MM:SS:FF（超過一小時顯示 H:MM:SS:FF）。只供顯示。 */
export function formatTimecode(seconds: number, fps: number): string {
  const frame = Math.max(0, toFrame(Number.isFinite(seconds) ? seconds : 0, fps));
  const nominal = nominalFps(fps);
  const wholeSeconds = Math.floor((frame + 1e-6) / fps);
  const frames = Math.min(nominal - 1, Math.max(0, frame - Math.round(wholeSeconds * fps)));
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const secs = wholeSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  const core = `${pad(minutes)}:${pad(secs)}:${pad(frames)}`;
  return hours > 0 ? `${hours}:${core}` : core;
}

/** 給一般人看的短格式：1:05.3。先四捨五入到 0.1 秒再拆成分和秒：59.97 秒是 1:00.0，不是 0:60.0。 */
export function formatClock(seconds: number): string {
  const tenths = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}
