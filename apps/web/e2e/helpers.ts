import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

export { expect };

const FIXTURES = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url));

/** 每個測試都順便檢查：頁面沒有未處理的錯誤、主控台沒有紅字。 */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`console: ${message.text()}`);
      });
      await use(errors);
      expect(errors, "頁面不應有錯誤").toEqual([]);
    },
    { auto: true },
  ],
});

export async function fixture(name: string): Promise<string> {
  return readFile(`${FIXTURES}${name}`, "utf8");
}

export function nav(page: Page, name: string) {
  return page.getByRole("navigation", { name: "分頁" }).getByRole("button", { name, exact: true });
}

export const clipButtons = (page: Page) => page.getByRole("button", { name: /^片段：/ });

/**
 * 選第 index 段；已經選著的不點（再點會取消選取）。
 * 片段在畫面外時，Playwright 會自己把時間軸捲過去；掌鏡看不是手指在滑，又捲回播放頭那裡（Timeline.tsx 的 onScroll），
 * 剛好撞在一起就點空了，所以沒選到要再點。真的手指沒有這個問題：看得到的才點得到。
 */
export async function selectClip(page: Page, index: number) {
  const clip = clipButtons(page).nth(index);
  await expect(async () => {
    if ((await clip.getAttribute("aria-pressed")) !== "true") await clip.click();
    await expect(clip).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

/** 用真的觸控事件從一個東西的中間往旁邊拖 dx 像素；回傳放開手指的函式（cancel：被系統打斷，不是自己放開）。 */
export async function touchDrag(page: Page, target: Locator, dx: number, steps = 10): Promise<(cancel?: boolean) => Promise<void>> {
  const box = (await target.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const client = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at?: number) => client.send("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ x: at, y }] });
  await send("touchStart", x);
  for (let step = 1; step <= steps; step += 1) await send("touchMove", x + (dx * step) / steps);
  return async (cancel = false) => {
    await send(cancel ? "touchCancel" : "touchEnd");
    await client.detach();
  };
}

/** 片段面板一次只看一組工具：切到「轉場」「濾鏡」…（換選別的片段時會留在同一組）。 */
export async function openTool(page: Page, name: "剪接" | "速度" | "轉場" | "濾鏡" | "畫面" | "並排" | "去背") {
  const tab = page.getByRole("tablist", { name: "片段工具" }).getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** 對整支影片的工具一次只看一組，而且沒選片段時才看得到：先放開選著的片段，再切過去。 */
export async function openProjectTool(page: Page, name: "加入" | "聲音" | "疊加" | "順序" | "整支" | "自動") {
  const done = page.getByTestId("clip-panel").or(page.getByTestId("music-panel")).or(page.getByTestId("title-panel")).getByRole("button", { name: "完成", exact: true });
  if (await done.isVisible()) await done.click();
  const tab = page.getByRole("tablist", { name: "整支影片的工具" }).getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** 片段蓋不到的地方（直的照片放進橫的影片，兩邊空出來的）放什麼。 */
export async function chooseBackdrop(page: Page, label: "模糊的同一個畫面" | "黑色" | "白色" | "自己選顏色") {
  await openProjectTool(page, "整支");
  const canvas = page.getByTestId("canvas-picker");
  const choice = canvas.getByLabel("空的地方放什麼");
  if (!(await choice.isVisible())) await canvas.locator("summary").click();
  await choice.selectOption({ label });
}

/** 「聲音」那組裡的一個工具：展開來（已經展開的不收起來）。 */
export async function openSoundTool(page: Page, testId: "add-music" | "beat-cut" | "add-sound" | "record-voice" | "change-voices"): Promise<Locator> {
  await openProjectTool(page, "聲音");
  const tool = page.getByTestId(testId);
  if (!(await tool.evaluate((element: HTMLDetailsElement) => element.open))) await tool.locator("summary").first().click();
  return tool;
}

/** 到「字幕」分頁、切到某個工具。 */
export async function openCaptionTool(page: Page, name: "逐句" | "自動字幕" | "翻譯" | "樣式") {
  await nav(page, "字幕").click();
  const tab = page.getByRole("tablist", { name: "字幕的工具" }).getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/**
 * 預覽畫布的像素指紋：有字的像素數＋整張圖的雜湊。同一句字幕換了字型，筆畫不同，指紋就會不同。
 * 在頁面裡算好才傳回來，失敗訊息不會印出一大串圖片資料。
 */
export async function canvasPrint(canvas: Locator): Promise<{ ink: number; hash: string }> {
  return canvas.evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
    let hash = 2166136261;
    let ink = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3]! > 0) ink += 1;
      hash = Math.imul(hash ^ data[index]! ^ (data[index + 1]! << 8) ^ (data[index + 2]! << 16) ^ (data[index + 3]! << 24), 16777619);
    }
    return { ink, hash: (hash >>> 0).toString(16) };
  });
}

/** 畫布預覽上某個位置（寬高的比例 0～1）的顏色。 */
export async function stageColor(page: Page, x: number, y: number): Promise<[number, number, number]> {
  return page.getByTestId("preview-stage").evaluate((element, [left, top]) => {
    const canvas = element as HTMLCanvasElement;
    const [red, green, blue] = canvas.getContext("2d")!.getImageData(Math.floor(canvas.width * left!), Math.floor(canvas.height * top!), 1, 1).data;
    return [red!, green!, blue!] as [number, number, number];
  }, [x, y]);
}

/** 手機選色器：關掉時才送出一次 change（瀏覽器的選色器測試點不到，直接填值再觸發）。 */
export async function pickColor(field: Locator, color: string) {
  await field.fill(color);
  await field.dispatchEvent("change");
}

export async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "畫面不應左右溢出").toBeLessThanOrEqual(0);
}

export async function openSample(page: Page) {
  await page.goto("./");
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");
}

/** 播放頭移到第 N 秒（用按鈕，不用拖曳：點片段前先定位，免得自動捲動改到播放頭）。 */
export async function seekSeconds(page: Page, seconds: number) {
  for (let index = 0; index < seconds; index += 1) await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText(`00:${String(seconds).padStart(2, "0")}:00`);
}
