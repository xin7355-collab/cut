import { describe, expect, it } from "vitest";
import { formatBytes, formatLeft, formatLength, secondsLeft } from "./format";

describe("formatBytes", () => {
  it("依大小換單位：小檔不會變成 0.0 MB，大檔用 GB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(2970)).toBe("2.9 KB");
    expect(formatBytes(20_800)).toBe("20 KB");
    expect(formatBytes(512 * 1024)).toBe("512 KB");
    expect(formatBytes(9.5 * 1024 * 1024)).toBe("9.5 MB");
    expect(formatBytes(120 * 1024 * 1024)).toBe("120 MB");
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GB");
    expect(formatBytes(12 * 1024 * 1024 * 1024)).toBe("12 GB");
  });

  it("壞掉的數字（負數、NaN、無限大）顯示 0 B，不會讓畫面出錯", () => {
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
  });
});

describe("還要多久", () => {
  it("一分鐘以上寫幾分幾秒；不會寫成「0 秒」「60 秒」", () => {
    expect(formatLeft(0.2)).toBe("約剩 1 秒");
    expect(formatLeft(45)).toBe("約剩 45 秒");
    expect(formatLeft(59.3)).toBe("約剩 1 分 0 秒");
    expect(formatLeft(124.2)).toBe("約剩 2 分 5 秒");
  });

  it("照目前的速度估；剛開始估不準、快好了不用說", () => {
    expect(secondsLeft(30_000, 10, 90)).toBeCloseTo(270, 6);
    expect(secondsLeft(60_000, 50, 50)).toBeCloseTo(60, 6);
    expect(secondsLeft(4000, 10, 90)).toBeNull();
    expect(secondsLeft(20_000, 1, 99)).toBeNull();
    expect(secondsLeft(60_000, 95, 5)).toBeNull();
    // 換了一步之後從 0 重新算：還沒有進度，不會除以零。
    expect(secondsLeft(6000, 0, 100)).toBeNull();
  });
});

describe("formatLength", () => {
  it("一分鐘以內留一位小數，以上寫幾分幾秒", () => {
    expect(formatLength(0)).toBe("0.0 秒");
    expect(formatLength(8.34)).toBe("8.3 秒");
    expect(formatLength(60)).toBe("1 分 0 秒");
    expect(formatLength(65.4)).toBe("1 分 5 秒");
    expect(formatLength(3599.7)).toBe("60 分 0 秒");
  });

  it("差一點滿一分鐘時不會寫成「60.0 秒」「1 分 60 秒」", () => {
    expect(formatLength(59.9)).toBe("59.9 秒");
    expect(formatLength(59.96)).toBe("1 分 0 秒");
    expect(formatLength(119.7)).toBe("2 分 0 秒");
  });
});
