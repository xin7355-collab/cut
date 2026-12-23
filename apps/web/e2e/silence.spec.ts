import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, openProjectTool, openTool } from "./helpers";
import { downloadVideo, exportVideo, makeTalkVideo, probe, test, tone } from "./media";

/** 0～1 秒安靜、1～3 秒有聲音（440Hz）、3～4.5 秒安靜、4.5～6 秒有聲音：像「講一句、停一下、再講一句」。 */
const TALK = "'0.125*sin(2*PI*440*t)*(between(t,1,3)+between(t,4.5,6))'";

function inRange(value: number, min: number, max: number) {
  return value >= min && value <= max;
}

test("自動剪掉空白：先用紅色標出來、改設定立刻重算；剪完可以復原，輸出的聲音接得起來", async ({ page, media }) => {
  test.setTimeout(150_000);
  const talk = makeTalkVideo(media.dir, "talk.mp4", 6, TALK);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([talk]);
  await expect(clipButtons(page)).toHaveCount(1);

  await openProjectTool(page, "自動");
  const panel = page.getByTestId("silence-cut");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await panel.getByRole("button", { name: "找出空白" }).click();
  // 前後各留 0.2 秒：開頭剪 0～0.8 秒、中間剪 3.2～4.3 秒，共 1.9 秒。
  const result = page.getByTestId("silence-result");
  await expect(result).toContainText("找到 2 段空白，共 1.9 秒");
  await expect(result).toContainText("影片約 6.0 秒 → 4.1 秒");
  await expect(page.getByTestId("cut-mark")).toHaveCount(2);
  await expectNoHorizontalOverflow(page);

  // 改設定不用重新分析：前後留 0.4 秒 → 開頭剪 0.6、中間剪 0.7。
  await page.getByLabel("講話前後保留").selectOption({ label: "0.4 秒（比較自然）" });
  await expect(result).toContainText("找到 2 段空白，共 1.3 秒");
  await page.getByLabel("講話前後保留").selectOption({ label: "0.2 秒（建議）" });
  await expect(result).toContainText("共 1.9 秒");

  await result.getByRole("button", { name: "剪掉這 2 段空白（可復原）" }).click();
  await expect(page.getByText("已剪掉 2 段空白，共 1.9 秒。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByTestId("cut-mark")).toHaveCount(0);
  await expect(page.getByText("/ 00:04:03")).toBeVisible();

  // 一次剪完的整批可以一次復原、再重做。
  await page.getByRole("button", { name: "復原：自動剪掉空白" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await expect(page.getByText("/ 00:06:00")).toBeVisible();
  await page.getByRole("button", { name: "重做：自動剪掉空白" }).click();
  await expect(clipButtons(page)).toHaveCount(2);

  // 輸出：0～0.2 秒是保留的安靜、0.2～2.2 秒是第一句、2.2～2.6 秒是兩句之間留的停頓、2.6～4.1 秒是第二句。
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(inRange(info.duration, 4.05, 4.2), `長度約 4.1 秒（實際 ${info.duration}）`).toBe(true);
  const first = tone(file, 0.4, 2.0);
  expect(inRange(first.frequency, 435, 445) && first.rms > 0.05, `第一句還在（${first.frequency.toFixed(1)}Hz，RMS ${first.rms.toFixed(3)}）`).toBe(true);
  expect(tone(file, 2.28, 2.52).rms, "兩句之間只留下前後各 0.2 秒的停頓").toBeLessThan(0.005);
  const second = tone(file, 2.8, 3.9);
  expect(inRange(second.frequency, 435, 445) && second.rms > 0.05, `第二句接在後面（${second.frequency.toFixed(1)}Hz，RMS ${second.rms.toFixed(3)}）`).toBe(true);
});

async function findGaps(page: Page, file: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([file]);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "自動");
  const panel = page.getByTestId("silence-cut");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await panel.getByRole("button", { name: "找出空白" }).click();
}

test("自動剪掉空白：影片沒有聲音軌時說明原因，不是默默沒反應", async ({ page, media }) => {
  await findGaps(page, makeTalkVideo(media.dir, "mute.mp4", 2, null));
  await expect(page.getByTestId("silence-error")).toContainText("這幾支影片沒有聲音軌");
});

test("自動剪掉空白：整段都很安靜的片段不會整段刪掉，並說明沒剪的原因", async ({ page, media }) => {
  await findGaps(page, makeTalkVideo(media.dir, "quiet.mp4", 2, "'0.001*sin(2*PI*300*t)'"));
  const result = page.getByTestId("silence-result");
  await expect(result).toContainText("沒有找到夠長的空白");
  await expect(page.getByTestId("silence-skipped")).toContainText("1 個片段沒剪：整段都很安靜");
  await expect(result.getByRole("button", { name: /剪掉這/ })).toHaveCount(0);
});

test("自動剪掉空白：有轉場的片段照樣剪，轉場留在頭尾、中間的刀口沒有轉場", async ({ page, media }) => {
  test.setTimeout(120_000);
  const talk = makeTalkVideo(media.dir, "talk-2.mp4", 6, TALK);
  await page.goto("./");
  // 紅（一直有聲音）｜講話（中間有停頓）｜藍（一直有聲音）：只有中間那段會被剪。
  await page.getByTestId("video-input").setInputFiles([media.red, talk, media.blue]);
  await expect(clipButtons(page)).toHaveCount(3);
  const picker = page.getByTestId("transition-picker");
  await clipButtons(page).nth(0).click();
  await openTool(page, "轉場");
  await picker.getByLabel("轉場樣式").selectOption("luma_fade");
  await clipButtons(page).nth(1).click();
  await picker.getByLabel("轉場樣式").selectOption("prism_flash_cut");
  await expect(page.getByRole("button", { name: "復原：轉場：閃白" })).toBeVisible();

  await openProjectTool(page, "自動");
  const panel = page.getByTestId("silence-cut");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await panel.getByRole("button", { name: "找出空白" }).click();
  const result = page.getByTestId("silence-result");
  await expect(result).toContainText("找到 2 段空白，共 1.9 秒");
  await expect(page.getByTestId("silence-skipped")).toHaveCount(0);
  await result.getByRole("button", { name: "剪掉這 2 段空白（可復原）" }).click();
  await expect(page.getByText("已剪掉 2 段空白，共 1.9 秒。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(4);
  await expect(page.getByText("/ 00:10:03")).toBeVisible();

  // 講話那段剪成兩小段：第一小段保留和紅色之間的淡出淡入、和第二小段之間沒有轉場；第二小段保留和藍色之間的閃白。
  // 第一小段沿用原片段的 id，剪之前就是選取的狀態：再點一下會取消選取，所以看狀態再點。
  if ((await clipButtons(page).nth(1).getAttribute("aria-pressed")) !== "true") await clipButtons(page).nth(1).click();
  await expect(picker).toContainText("開頭和前一段之間有「淡出淡入（經過黑畫面）」轉場");
  await expect(picker.getByLabel("轉場樣式")).toHaveValue("");
  await clipButtons(page).nth(2).click();
  await expect(picker).not.toContainText("開頭和前一段之間");
  await expect(picker.getByLabel("轉場樣式")).toHaveValue("prism_flash_cut");
  await clipButtons(page).nth(3).click();
  await expect(picker).toContainText("開頭和前一段之間有「閃白」轉場");

  // 整批（拿掉轉場、剪、放回轉場）一次復原。
  await page.getByRole("button", { name: "復原：自動剪掉空白" }).click();
  await expect(clipButtons(page)).toHaveCount(3);
  await clipButtons(page).nth(1).click();
  await expect(picker.getByLabel("轉場樣式")).toHaveValue("prism_flash_cut");
});

test("自動剪掉空白：選「後一段放大一點」時剪開的地方一大一小，和剪是同一筆；下次記得這個選擇", async ({ page, media }) => {
  test.setTimeout(90_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([makeTalkVideo(media.dir, "talk-3.mp4", 6, TALK)]);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "自動");
  const panel = page.getByTestId("silence-cut");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await panel.getByLabel("剪開的地方").selectOption("on");
  await panel.getByRole("button", { name: "找出空白" }).click();
  await page.getByRole("button", { name: "剪掉這 2 段空白（可復原）" }).click();
  await expect(clipButtons(page)).toHaveCount(2);

  const layer = page.getByTestId("preview-layer");
  await expect(layer).not.toHaveAttribute("style", /scale\(1\.15\)/);
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await expect(layer).toHaveAttribute("style", /scale\(1\.15\)/);
  await page.getByRole("button", { name: "復原：自動剪掉空白" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await expect(layer).not.toHaveAttribute("style", /scale\(1\.15\)/);

  await page.reload();
  await page.getByRole("button", { name: /^手機剪輯/ }).click();
  await openProjectTool(page, "自動");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await expect(panel.getByLabel("剪開的地方")).toHaveValue("on");
});
