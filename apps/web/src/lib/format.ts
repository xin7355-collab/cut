const UNITS = [
  ["GB", 1024 * 1024 * 1024],
  ["MB", 1024 * 1024],
  ["KB", 1024],
] as const;

/**
 * 給人看的檔案大小。小檔用 KB：一律換成 MB 的話，幾十 KB 的短片會顯示成「0.0 MB」，看起來像沒存到；
 * 1 GB 以上用 GB（iPhone 的 4K 影片一支就可能好幾 GB）。不到 10 留一位小數，其餘取整數。
 */
export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  for (const [unit, size] of UNITS) {
    if (value >= size) {
      const scaled = value / size;
      return `${scaled.toFixed(scaled < 10 ? 1 : 0)} ${unit}`;
    }
  }
  return `${Math.round(value)} B`;
}

/** 給人看的長度：「8.3 秒」「1 分 5 秒」。先取整數再換算，才不會出現「1 分 60 秒」。 */
export function formatLength(seconds: number): string {
  if (seconds < 59.95) return `${seconds.toFixed(1)} 秒`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} 分 ${whole % 60} 秒`;
}

/** 給人看的剩下多久：「約剩 45 秒」「約剩 2 分 5 秒」。 */
export function formatLeft(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  return whole >= 60 ? `約剩 ${Math.floor(whole / 60)} 分 ${whole % 60} 秒` : `約剩 ${whole} 秒`;
}

/** 照目前的速度，還要幾秒。elapsed 是做了幾毫秒，done、rest 是做完、剩下的百分比。剛開始估不準、快好了不用說：都是 null。 */
export function secondsLeft(elapsed: number, done: number, rest: number): number | null {
  if (elapsed < 5000 || done < 2) return null;
  const seconds = (elapsed / 1000) * (rest / done);
  return seconds < 10 ? null : seconds;
}

/** 給人看的時間點：「12/23 下午02:32」。 */
export function formatWhen(time: number): string {
  return new Date(time).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
