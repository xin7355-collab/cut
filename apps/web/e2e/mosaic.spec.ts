import type { Page } from "@playwright/test";
import { join } from "node:path";
import { shake } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, pickColor, seekSeconds, selectClip } from "./helpers";
import { areaColor, contrast, downloadVideo, exportVideo, probe, type Area } from "./media";
import { CHEST_Y, eyesOf, FRAME, PASSER, SHIRT, test } from "./person";
import { makePlateVideo, PLATE, readable } from "./plate";

/**
 * 馬賽克：用真的引擎和找臉的模型，人是畫出來的（person.ts）。
 * 有沒有遮住看眼睛那一條：看得到的話眼白和眼珠差兩百多，遮起來就只剩幾塊差不多的膚色。
 */

const SHOWN = 150;
const HIDDEN = 90;
const expectHidden = (file: string, eyes: ReturnType<typeof eyesOf>, what: string, seconds = 0) => expect(contrast(file, eyes, seconds), `${what}：眼睛遮住了`).toBeLessThan(HIDDEN);
const expectShown = (file: string, eyes: ReturnType<typeof eyesOf>, what: string, seconds = 0) => expect(contrast(file, eyes, seconds), `${what}：看得到眼睛`).toBeGreaterThan(SHOWN);

/** 走路的人第 t 秒在哪裡（person.ts 的 walk）。 */
const walking = (t: number) => 0.25 + 0.5 * Math.min(1, Math.max(0, (t - 1) / 3));

const spot = (file: string, seconds: number, x: number, y: number, size = 16): [number, number, number] => {
  const area: Area = { x: Math.round(FRAME.width * x) - size / 2, y: Math.round(FRAME.height * y) - size / 2, width: size, height: size };
  return areaColor(file, seconds, area);
};
function expectColor(actual: readonly number[], expected: readonly number[], what: string, tolerance = 40) {
  expect(Math.max(...actual.map((value, index) => Math.abs(value - expected[index]!))), `${what}（實際 ${actual.join()}、應為 ${expected.join()}）`).toBeLessThanOrEqual(tolerance);
}

async function start(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

async function addPhoto(page: Page, file: string) {
  const before = await clipButtons(page).count();
  await openProjectTool(page, "加入");
  await page.getByTestId("add-media").getByTestId("add-photo-input").setInputFiles([file]);
  await expect(clipButtons(page)).toHaveCount(before + 1);
}

const tool = (page: Page) => page.getByTestId("mosaic");
const title = (page: Page) => tool(page).locator("summary").first();
const undoButton = (page: Page, label: string) => page.getByRole("button", { name: `復原：${label}`, exact: true });
const finished = (page: Page) => expect(tool(page).getByTestId("mosaic-progress")).toHaveCount(0, { timeout: 100_000 });

async function openMosaic(page: Page) {
  await openProjectTool(page, "整支");
  if ((await tool(page).getAttribute("open")) === null) await title(page).click();
  return tool(page);
}

async function findFaces(page: Page, count: number) {
  const panel = await openMosaic(page);
  await panel.getByRole("button", { name: "把臉找出來，都遮起來" }).click();
  await expect(page.getByText(`找到 ${count} 張臉，都遮起來了。不用遮的點一下。`)).toBeVisible({ timeout: 100_000 });
  await finished(page);
  return panel;
}

async function shot(page: Page, dir: string, name: string): Promise<string> {
  const file = join(dir, `${name}.png`);
  await page.getByTestId("preview-box").screenshot({ path: file });
  return file;
}
const preview = (page: Page, dir: string, name: string, check: (file: string) => void) => expect(async () => check(await shot(page, dir, name))).toPass({ timeout: 15_000 });

test("把臉找出來都遮起來：走路的人、照片裡的人，預覽、輸出、封面都看不到眼睛，別的地方照舊；點一下就不遮，復原一次整個拿掉", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.walk);
  await addPhoto(page, people.photo);
  const panel = await findFaces(page, 2);
  await expect(title(page)).toHaveText("›馬賽克：臉、車牌（遮 2 張臉）");
  await expect(panel.getByTestId("mosaic-faces").locator("img")).toHaveCount(2);
  await expect(panel.getByTestId("mosaic-doubts")).toHaveCount(0);
  // 點哪一張臉、換哪種遮法，都要看著預覽才知道。
  await expect(page.getByTestId("preview-box")).toBeInViewport({ ratio: 1 });
  await preview(page, media.dir, "mosaic-start", (file) => expectHidden(file, eyesOf(walking(0)), "預覽的開頭"));
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p");
  // 電腦版看不到馬賽克：存專案檔的地方要說。
  await expect(page.getByTestId("mosaic-warning")).toContainText("電腦版 Editkin 打開、輸出的影片都沒有遮");
  const file = await downloadVideo(page);
  for (const t of [0.1, 1.5, 2.5, 3.5, 4.8]) {
    expectShown(people.walk, eyesOf(walking(t)), `原本的影片第 ${t} 秒`, t);
    expectHidden(file, eyesOf(walking(t)), `輸出第 ${t} 秒`, t);
    expectColor(spot(file, t, walking(t), CHEST_Y), SHIRT, `輸出第 ${t} 秒：衣服沒有被遮到`);
    expectColor(spot(file, t, walking(t) + 0.16, eyesOf(0)[1]), [201, 180, 143], `輸出第 ${t} 秒：臉旁邊的牆照舊`, 12);
  }
  expectShown(people.photo, eyesOf(0.35), "原本的照片");
  expectHidden(file, eyesOf(0.35), "輸出裡的照片", 6.5);

  // 不想遮的點一下：播放頭跳到看得到那張臉的地方。
  await nav(page, "時間軸").click();
  await openMosaic(page);
  await panel.getByRole("button", { name: "第 2 張臉，遮住了" }).click();
  await expect(title(page)).toHaveText("›馬賽克：臉、車牌（遮 1 張臉）");
  await expect(panel.getByLabel("誰的臉要遮").locator("option:checked")).toHaveText("自己點的");
  await preview(page, media.dir, "mosaic-off", (file2) => expectShown(file2, eyesOf(0.35), "不遮的照片"));
  await panel.getByRole("button", { name: "第 2 張臉，沒有遮" }).click();
  await preview(page, media.dir, "mosaic-on", (file2) => expectHidden(file2, eyesOf(0.35), "又遮起來"));

  // 封面也是同一套畫法。
  const cover = page.getByTestId("cover-photo");
  await cover.locator("summary").first().click();
  await cover.getByRole("button", { name: /這一格做成照片$/ }).click();
  const download = page.waitForEvent("download");
  await cover.getByRole("button", { name: "存到相簿／分享" }).click();
  expectHidden(await (await download).path(), eyesOf(0.35), "封面");

  for (const label of ["遮住這張臉", "這張臉不遮", "臉打上馬賽克"]) await undoButton(page, label).click();
  await expect(title(page)).toHaveText("›馬賽克：臉、車牌");
  await preview(page, media.dir, "mosaic-undone", (file2) => expectShown(file2, eyesOf(0.35), "全部復原"));
});

test("框住車牌一路遮：鏡頭又搖又晃，輸出的每一格都讀不出字；放大看再拉四個角、三種遮法、拿掉", async ({ page, media }) => {
  test.setTimeout(240_000);
  const sway = shake(30);
  const video = makePlateVideo(media.dir, "plate.mp4", { seconds: 4, move: { x: `60*t+${sway.x}`, y: sway.y }, at: { x: 700, y: 330 } });
  const where = (t: number) => ({
    x: 700 - (60 * t + 18 * Math.sin(2 * Math.PI * 2.3 * t) + 12 * Math.sin(2 * Math.PI * 5.7 * t + 1)),
    y: 330 - (18 * Math.sin(2 * Math.PI * 2.9 * t + 2) + 12 * Math.sin(2 * Math.PI * 6.3 * t)),
  });
  expect(Math.min(...readable(media.dir, video, where)), "原本的影片每一格都讀得出來").toBeGreaterThan(0.8);
  await start(page, video);
  const panel = await openMosaic(page);
  await seekSeconds(page, 2);
  await panel.getByRole("button", { name: "遮別的東西（車牌、門牌、地址）" }).click();
  const sheet = panel.getByTestId("spot-sheet");
  await expect(sheet).toBeVisible();
  const box = (await sheet.boundingBox())!;
  const plate = where(2);
  await sheet.click({ position: { x: (plate.x / FRAME.width) * box.width, y: (plate.y / FRAME.height) * box.height } });
  const frame = panel.getByTestId("spot-frame");
  // 不用拖的也調得了：方向鍵移動，加 Shift 調大小。
  const moved = async (keys: string) => {
    const before = (await frame.boundingBox())!;
    await frame.press(keys);
    const after = (await frame.boundingBox())!;
    return { left: after.x - before.x, wider: after.width - before.width };
  };
  const right = await moved("ArrowRight");
  expect([right.left > 2, Math.abs(right.wider) < 1], `往右移（${JSON.stringify(right)}）`).toEqual([true, true]);
  await moved("ArrowLeft");
  const wider = await moved("Shift+ArrowRight");
  expect([Math.abs(wider.left) < 1, wider.wider > 2], `往右拉寬（${JSON.stringify(wider)}）`).toEqual([true, true]);
  const small = (await frame.boundingBox())!;
  await panel.getByLabel("放大看（東西很小的時候）").check();
  await expect(async () => expect((await frame.boundingBox())!.width / small.width, "放大成三倍").toBeCloseTo(3, 1)).toPass({ timeout: 5_000 });
  const wanted = { width: (PLATE.width / FRAME.width) * box.width * 3, height: (PLATE.height / FRAME.height) * box.height * 3 };
  /** 按住一個角，把框拉成牌子那麼大。放大的動畫還沒停就按會按到旁邊。 */
  const pull = async (corner: "right-bottom" | "left-top", way: 1 | -1) => {
    await page.waitForTimeout(300);
    const size = (await frame.boundingBox())!;
    const grip = (await panel.getByTestId(`spot-corner-${corner}`).boundingBox())!;
    const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + way * (wanted.width - size.width) / (way > 0 ? 2 : 1), y + way * (wanted.height - size.height) / (way > 0 ? 2 : 1), { steps: 5 });
    await page.mouse.up();
  };
  await pull("right-bottom", 1);
  await pull("left-top", -1);
  await page.waitForTimeout(300);
  const drawn = (await frame.boundingBox())!;
  expect(Math.abs(drawn.width - wanted.width) + Math.abs(drawn.height - wanted.height), "拉完角，框和牌子一樣大").toBeLessThan(12);
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "跟著它，一路遮住" }).click();
  await expect(page.getByText("遮好了，會跟著一起移動。從頭播一次，看看有沒有跟對。")).toBeVisible({ timeout: 100_000 });
  await expect(title(page)).toHaveText("›馬賽克：臉、車牌（遮 1 個東西）");
  await expect(panel.getByLabel("框起來的東西怎麼遮")).toHaveValue("solid");
  await expect(panel.getByTestId("mosaic-framing")).toHaveCount(0);

  await exportVideo(page, "720p");
  const covered = readable(media.dir, await downloadVideo(page), where);
  expect(covered.length, "每一格都要量到").toBeGreaterThanOrEqual(119);
  expect(Math.max(...covered), `輸出的每一格都讀不出來（${covered.map((value) => value.toFixed(2)).join(" ")}）`).toBeLessThan(0.2);

  // 換成模糊、馬賽克：還是讀不出來。拿掉就回到原本的畫面。
  await nav(page, "時間軸").click();
  await openMosaic(page);
  const ink = ([x, y] = [plate.x / FRAME.width, plate.y / FRAME.height]) => [x - 0.06, y - 0.03, x + 0.06, y + 0.03] as const;
  await preview(page, media.dir, "plate-solid", (file) => expect(contrast(file, ink())).toBeLessThan(10));
  await panel.getByLabel("框起來的東西怎麼遮").selectOption({ label: "模糊" });
  await preview(page, media.dir, "plate-blur", (file) => expect(contrast(file, ink())).toBeLessThan(120));
  await panel.getByLabel("框起來的東西怎麼遮").selectOption({ label: "馬賽克" });
  await preview(page, media.dir, "plate-blocks", (file) => expect(contrast(file, ink())).toBeLessThan(120));
  await panel.getByRole("button", { name: "第 1 個不要遮了" }).click();
  await preview(page, media.dir, "plate-off", (file) => expect(contrast(file, ink())).toBeGreaterThan(180));
});

test("和別的效果疊在一起也遮得住：去背換背景、墊在後面的照片、交叉溶解、子母畫面", async ({ page, media, people }) => {
  test.setTimeout(280_000);
  await start(page, people.stand, people.green);
  await selectClip(page, 0);
  await openTool(page, "去背");
  const cutout = page.getByTestId("cutout-picker");
  await cutout.getByLabel("去背", { exact: true }).selectOption("person");
  await cutout.getByLabel("後面放", { exact: true }).selectOption("color");
  await pickColor(cutout.getByLabel("後面的顏色", { exact: true }), "#ffff00");
  await openTool(page, "轉場");
  const transition = page.getByTestId("transition-picker");
  await transition.getByLabel("轉場長度").selectOption("0.5");
  await transition.getByLabel("轉場樣式").selectOption("cut.dissolve");
  // 第二段：綠幕換成一張也有臉的照片。
  await selectClip(page, 1);
  await openTool(page, "去背");
  await cutout.getByLabel("去背", { exact: true }).selectOption("green");
  await page.getByTestId("behind-photo-input").setInputFiles(people.photo);
  await expect(cutout.getByLabel("後面放", { exact: true }).locator("option:checked")).toHaveText("照片：portrait.png");
  await openProjectTool(page, "疊加");
  const overlay = page.getByTestId("add-overlay");
  await overlay.locator("summary").first().click();
  await overlay.getByTestId("overlay-video-input").setInputFiles([people.stand]);
  await expect(undoButton(page, "加子母畫面")).toBeVisible();
  await findFaces(page, 4);
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 子母畫面在右下角：寬是短邊的 45%（和 overlays.spec.ts 同一個算法）。
  const inset = { width: (0.45 * FRAME.height) / FRAME.width, height: 0.45 * (9 / 16) };
  const inInset = ([left, top, right, bottom]: ReturnType<typeof eyesOf>) => {
    const [x, y] = [0.95 - inset.width, 0.93 - inset.height];
    return [x + left * inset.width, y + top * inset.height, x + right * inset.width, y + bottom * inset.height] as const;
  };
  for (const [seconds, people2] of [[0.4, [0.35]], [1.9, [0.35, 0.5]], [2.1, [0.35, 0.5]], [3, [0.35, 0.5]]] as const) {
    for (const x of people2) expectHidden(file, eyesOf(x), `第 ${seconds} 秒，在 ${x} 的人`, seconds);
  }
  for (const seconds of [0.4, 1.4]) expectHidden(file, inInset(eyesOf(0.35)), `子母畫面第 ${seconds} 秒`, seconds);
  expectColor(spot(file, 0.4, 0.85, 0.3), [255, 255, 0], "去背換的背景", 60);
  expectColor(spot(file, 0.4, 0.35, CHEST_Y), SHIRT, "去背留下的人", 50);

  await nav(page, "時間軸").click();
  // 轉場做完了才量：開頭那一刻第二段還沒出現。
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:03:00");
  await preview(page, media.dir, "stacked-behind", (shown) => [0.35, 0.5].forEach((x) => expectHidden(shown, eyesOf(x), `預覽，在 ${x} 的人`)));
  // 塗滿是一整塊同樣的顏色：半透明的時候透出一點點底下的臉也量得到。
  await selectClip(page, 2);
  const frame = page.getByTestId("overlay-frame");
  await frame.locator("summary").first().click();
  await frame.getByLabel("不透明度").fill("50");
  await expect(undoButton(page, "疊加的透明度")).toBeVisible();
  await openMosaic(page);
  await tool(page).getByLabel("臉怎麼遮").selectOption({ label: "塗滿" });
  for (let back = 0; back < 2; back += 1) await page.getByRole("button", { name: "上一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");
  await preview(page, media.dir, "stacked-solid", (shown) => {
    const { width = 0, height = 0 } = probe(shown).streams[0]!;
    const face = areaColor(shown, 0, { x: Math.round(width * 0.35) - 4, y: Math.round(height * eyesOf(0)[1]) - 4, width: 8, height: 8 });
    expect(face[2], `找人的 AI 看的是沒遮的畫面，臉塗滿了頭還是留著，不會變成背景的黃色（${face.join()}）`).toBeGreaterThan(80);
    expect(contrast(shown, inInset(eyesOf(0.35))), "半透明的子母畫面沒有透出臉").toBeLessThan(20);
  });
});

test("並排的兩個人都遮得住，輸出和預覽一樣", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.stand, people.green);
  await selectClip(page, 0);
  await openTool(page, "並排");
  await page.getByRole("button", { name: "和後面那段並排" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await findFaces(page, 2);
  // 每一格是橫的影片裁成一半寬、對準中間：原本站在 0.35、0.5 的人，變成在 0.1、0.75。
  const both = (file: string, what: string, seconds = 0) => [0.1, 0.75].forEach((x) => expectHidden(file, eyesOf(x), `${what}，站在 ${x} 的人`, seconds));
  await preview(page, media.dir, "beside", (file) => both(file, "預覽"));
  await exportVideo(page, "720p");
  both(await downloadVideo(page), "輸出", 1);
});

test("用打字的：「路人的臉模糊掉」只遮遠遠的那個人；「不要馬賽克」就都不遮", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.passer);
  await openProjectTool(page, "自動");
  const card = page.getByTestId("edit-orders");
  if ((await card.getAttribute("open")) === null) await card.locator("summary").first().click();
  const say = async (text: string, listed: string) => {
    await card.getByLabel("想怎麼改").fill(text);
    await expect(card.getByRole("list", { name: "會做這些事" }).getByRole("listitem")).toHaveText([listed]);
    await card.getByRole("button", { name: /^照做/ }).click();
  };
  await say("路人的臉模糊掉", "最大的那張臉不遮，其他的臉都遮起來（模糊）");
  await expect(card.getByTestId("edit-orders-done").getByRole("listitem")).toHaveText(["遮住 1 張臉，留 1 張"], { timeout: 100_000 });
  await expect(card.getByTestId("edit-orders-result")).toContainText("上傳前整支看一遍");
  const [main, passer] = [eyesOf(0.3), eyesOf(0.78, PASSER)];
  expectShown(people.passer, passer, "原本的影片裡的路人", 1);
  await preview(page, media.dir, "passer", (file) => {
    expectHidden(file, passer, "路人");
    expectShown(file, main, "主角");
  });
  await say("不要馬賽克", "臉都不要遮");
  await expect(card.getByTestId("edit-orders-done").getByRole("listitem")).toHaveText(["臉都不要遮"]);
  await preview(page, media.dir, "passer-off", (file) => expectShown(file, passer, "都不遮了"));
});

test("輸出前檢查：臉被擋住過的地方、後來才加的影片都會提醒，帶到那個工具；看過了就不再提醒", async ({ page, media, people }) => {
  test.setTimeout(280_000);
  await start(page, people.blocked);
  const panel = await findFaces(page, 2);
  await expect(panel.getByRole("list", { name: "可能沒遮好的地方" }).getByRole("listitem")).toHaveCount(1);
  const card = page.getByTestId("export-check");
  const row = (text: string | RegExp) => card.getByRole("list", { name: "要注意的地方" }).getByRole("listitem").filter({ hasText: text });

  // 同一段再放一次：兩個地方，帶去一個一個看。
  await selectClip(page, 0);
  await openTool(page, "剪接");
  await page.getByRole("button", { name: "複製這一段" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "匯出").click();
  await row("有 2 個地方，馬賽克可能沒遮好").getByRole("button", { name: /^一個一個看/ }).click();
  const doubts = panel.getByTestId("mosaic-doubts");
  await expect(doubts).toBeInViewport();
  await expect(page.getByTestId("preview-box")).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalOverflow(page);
  await undoButton(page, "複製片段").click();

  // 只剩一個地方：在檢查裡看過，按一下就好。
  await nav(page, "匯出").click();
  const doubt = row(/馬賽克可能沒遮好/);
  await expect(doubt).toHaveCount(1);
  await doubt.getByRole("button", { name: /^看過了，沒問題/ }).click();
  await expect(doubt).toHaveCount(0);

  // 後來才加的：還沒找過。
  await nav(page, "時間軸").click();
  await openProjectTool(page, "加入");
  await page.getByTestId("add-media").getByTestId("add-video-input").setInputFiles([people.green]);
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "匯出").click();
  await row(/有 2\.0 秒還沒找過臉/).getByRole("button", { name: /^去找臉/ }).click();
  const again = panel.getByRole("button", { name: "找還沒看過的地方" });
  await expect(again).toBeInViewport();
  await again.click();
  await expect(page.getByText("找到 1 張臉，都遮起來了。不用遮的點一下。")).toBeVisible({ timeout: 100_000 });
  await expect(title(page)).toHaveText("›馬賽克：臉、車牌（遮 3 張臉）");
  await nav(page, "匯出").click();
  await expect(card.getByTestId("export-check-summary")).toBeVisible();
  await expect(row(/臉/)).toHaveCount(0);
});

test("找臉的程式下載失敗：說怎麼辦，專案不動，網路好了再按一次就好；做到一半按取消也不動", async ({ page, media, people, errors }) => {
  test.setTimeout(180_000);
  await page.route("**/*.tflite", (route) => route.abort());
  await start(page, people.stand);
  const panel = await openMosaic(page);
  const find = panel.getByRole("button", { name: "把臉找出來，都遮起來" });
  await find.click();
  await expect(page.getByText(/下載.*失敗|沒有下載成功|下載不下來/).first()).toBeVisible({ timeout: 60_000 });
  await finished(page);
  await expect(undoButton(page, "臉打上馬賽克")).toHaveCount(0);
  // 瀏覽器自己會把被擋掉的下載印成紅字。
  expect(errors.splice(0).every((line) => line.includes("Failed to load resource"))).toBe(true);

  await page.unroute("**/*.tflite");
  await find.click();
  await panel.getByTestId("mosaic-progress").getByRole("button", { name: "取消" }).click();
  await finished(page);
  await expect(panel.getByTestId("mosaic-faces")).toHaveCount(0);
  await expect(find).toBeVisible();
  await find.click();
  await expect(page.getByText("找到 1 張臉，都遮起來了。不用遮的點一下。")).toBeVisible({ timeout: 100_000 });
  await preview(page, media.dir, "retried", (file) => expectHidden(file, eyesOf(0.35), "再試一次之後"));
});

test("照片框起來就遮住；沒有臉的說沒有；320 px 寬也不會超出畫面", async ({ page, media, people }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page, media.red);
  await addPhoto(page, people.photo);
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  const panel = await openMosaic(page);
  await panel.getByRole("button", { name: "遮別的東西（車牌、門牌、地址）" }).click();
  const sheet = panel.getByTestId("spot-sheet");
  await expect(sheet).toBeVisible();
  const box = (await sheet.boundingBox())!;
  await sheet.click({ position: { x: 0.35 * box.width, y: 0.27 * box.height } });
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "遮住這裡" }).click();
  await expect(page.getByText("遮好了。", { exact: true })).toBeVisible();
  await preview(page, media.dir, "photo-spot", (file) => expectHidden(file, eyesOf(0.35), "照片框起來的地方"));
  await expectNoHorizontalOverflow(page);
  await undoButton(page, "遮住框起來的東西").click();

  await selectClip(page, 1);
  await openTool(page, "剪接");
  await page.getByRole("button", { name: "刪除並補位" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await openMosaic(page);
  await panel.getByRole("button", { name: "把臉找出來，都遮起來" }).click();
  await expect(page.getByText("看完了，沒有找到臉。")).toBeVisible({ timeout: 100_000 });
  await expect(panel).toContainText("整支看過了，沒有找到臉。");
  await expect(undoButton(page, "找過臉了")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
