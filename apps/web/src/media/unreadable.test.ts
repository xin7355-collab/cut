import { describe, expect, it, vi } from "vitest";
import type { PcmChunk, PcmSource } from "./audio";
import { located } from "./decode";
import { toUserError } from "./exportFile";
import { ImageError } from "./image";
import { brokenPartHelp, unreadable, UnreadableError } from "./unreadable";

const decoding = new DOMException("Decoding error.", "EncodingError");

describe("解不開的素材：說得出是哪一支、哪裡", () => {
  it("解碼器的錯誤換成看得懂的說明，原本的訊息留在括號裡", () => {
    const error = unreadable(decoding, "生日.mov", "在時間軸 0:03.9 附近");
    expect(error).toBeInstanceOf(UnreadableError);
    expect((error as Error).message).toBe("「生日.mov」在時間軸 0:03.9 附近解不開，檔案那一段可能壞了（Decoding error）");
    expect((unreadable("怪怪的", "a.mp4", "的第 2.0 秒附近") as Error).message).toContain("（怪怪的）");
    expect(brokenPartHelp(error)).toBe("「生日.mov」在時間軸 0:03.9 附近解不開，檔案那一段可能壞了（Decoding error）。把那一段剪掉，再試一次。");
    expect(brokenPartHelp(decoding)).toBeNull();
  });

  it("已經有說明的照原樣：取消、手機清掉了檔案、照片打不開；包過的不再包一層", () => {
    const kept = [new DOMException("停", "AbortError"), new DOMException("清掉了", "NotReadableError"), new ImageError("照片打不開"), unreadable(decoding, "a.mp4", "")];
    for (const error of kept) expect(unreadable(error, "b.mp4", "在時間軸 0:01.0 附近")).toBe(error);
  });

  it("聲音：從片段的開頭算起，解到時間軸第幾秒才壞掉", async () => {
    const chunk = (timestamp: number): PcmChunk => ({ timestamp, sampleRate: 100, channels: [new Float32Array(100)] });
    const close = vi.fn();
    /** 從素材第 9.95 秒開始解（多抓一點），一塊 1 秒，給 chunks 塊之後壞掉。 */
    const source = (chunks: number): PcmSource => {
      let given = 0;
      return { next: () => (given < chunks ? Promise.resolve(chunk(9.95 + given++)) : Promise.reject(decoding)), close };
    };
    const messageAfter = async (chunks: number) => {
      // 時間軸第 4 秒開始，用素材的第 10 秒起。
      const sound = located(source(chunks), "歌.mp3", 4, 6);
      for (let index = 0; index < chunks; index += 1) expect((await sound.next())?.timestamp).toBeCloseTo(9.95 + index);
      const error = await sound.next().catch((reason: unknown) => reason) as UnreadableError;
      expect(error.sound).toBe(true);
      await sound.close();
      return error.message;
    };
    expect(await messageAfter(0)).toContain("「歌.mp3」的聲音在時間軸 0:04.0 附近解不開");
    expect(await messageAfter(3)).toContain("時間軸 0:07.0 附近");
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("輸出失敗：畫面壞了叫人剪掉，聲音壞了可以只關聲音；切到別的 App、取消時還是說原本的原因", () => {
    const signal = new AbortController().signal;
    const picture = unreadable(decoding, "a.mp4", "在時間軸 0:03.9 附近"), sound = unreadable(decoding, "a.mp4", "的聲音在時間軸 0:03.9 附近", true);
    expect(toUserError(picture, false, signal).message).toMatch(/^「a\.mp4」在時間軸 0:03\.9 附近解不開.+剪掉再輸出；播得過去，就改用 720p/);
    expect(toUserError(sound, false, signal).message).toMatch(/把它的聲音關掉，再輸出一次。$/);
    expect(toUserError(picture, true, signal).message).toContain("輸出被中斷了");
    expect(toUserError(picture, false, AbortSignal.abort()).name).toBe("AbortError");
  });
});
