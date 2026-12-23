import type { Order } from "@cut/director-protocol";
import { describe, expect, it } from "vitest";
import { missedIn } from "./orderMissed";

const missed = (text: string, ...orders: Order[]) => missedIn(text, orders, 100);

describe("提到了，卻沒有哪件事在做", () => {
  it("少一樣算一樣；都有做到是 0", () => {
    expect(missed("音樂小聲一點", { do: "music", change: "softer" })).toBe(0);
    expect(missed("音樂小聲一點字幕放大", { do: "music", change: "softer" })).toBe(1);
    expect(missed("字幕放大", { do: "caption_size", change: "bigger" }, { do: "steady" })).toBe(0);
    expect(missed("黑白的配上兩倍速", { do: "steady" })).toBe(2);
  });

  it("說了幾秒，卻沒有剪到那幾秒", () => {
    expect(missed("前面三秒調亮", { do: "brighten" })).toBe(1);
    expect(missed("前面三秒剪掉", { do: "cut", from: 0, to: 3 })).toBe(0);
  });

  it("換了音樂：「鋼琴聲」「背景聲」說的是音樂，不是影片原本的聲音", () => {
    expect(missed("換成溫柔一點的鋼琴聲", { do: "song", mood: "tender" })).toBe(0);
    expect(missed("這個背景聲不搭換一首", { do: "song" })).toBe(0);
    expect(missed("換一首講話聲大一點", { do: "song" })).toBe(1);
  });

  it("標題裡的字什麼都可能有，不算提到", () => {
    expect(missed("標題寫音樂好大聲3秒剪掉", { do: "title", text: "音樂好大聲3秒剪掉" })).toBe(0);
  });

  it("有說明的就算講到了；可是還說了要剪掉哪幾秒，就不能只給說明", () => {
    expect(missedIn("音樂換成輕快的", ["到「加入」換背景音樂。"], 100)).toBe(0);
    expect(missedIn("前面三秒我在找東西剪掉", ["看不懂畫面。"], 100)).toBe(1);
    expect(missedIn("第二段的前面三秒剪掉", ["只改第 2 段：點那一段。"], 100)).toBe(0);
    // 說了三樣，只回一句音樂的說明：另外兩樣沒講到。
    expect(missedIn("畫面亮一點，配色暖一點，音樂輕快一點", ["到「聲音」換背景音樂。"], 100)).toBe(1);
  });

  it("聽懂了但不用做什麼：沒有漏", () => {
    expect(missedIn("音樂不要動", [], 100)).toBe(0);
  });
});
