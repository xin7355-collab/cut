import { describe, expect, it } from "vitest";
import { formatBytes } from "./format";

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
