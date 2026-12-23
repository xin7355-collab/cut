import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, seekSeconds, selectClip } from "./helpers";
import { areaColor, band, downloadVideo, exportVideo, makePhoto, makeTalkVideo, makeVideo, maxGreen, probe, samples, test, type Area } from "./media";

type Rgb = [number, number, number];

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];

function expectColor(actual: Rgb, expected: Rgb, tolerance: number, what: string) {
  const distance = Math.max(...actual.map((value, index) => Math.abs(value - expected[index]!)));
  expect(distance, `${what}（實際 ${actual}、應為 ${expected}）`).toBeLessThanOrEqual(tolerance);
}

/** 輸出畫面上以 (x, y) 為中心的一小塊；座標是 0～1。 */
function spot(file: string, seconds: number, x: number, y: number, half = 6): Rgb {
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video") ?? {};
  const area: Area = { x: Math.round(width * x) - half, y: Math.round(height * y) - half, width: half * 2, height: half * 2 };
  return areaColor(file, seconds, area);
}

const titlePanel = (page: Page) => page.getByTestId("title-panel");
const undoButton = (page: Page, label: string) => page.getByRole("button", { name: `復原：${label}`, exact: true });
const graphics = (page: Page) => page.getByRole("button", { name: /^(字卡|貼圖)：/ });
const handle = (page: Page) => page.getByTestId("preview-handle");

async function start(page: Page, files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

/** 打開「疊加」裡的一張卡（已經打開就不動）。 */
async function openAdd(page: Page, testId: "add-title" | "add-sticker" | "add-overlay") {
  await openProjectTool(page, "疊加");
  const section = page.getByTestId(testId);
  if ((await section.getAttribute("open")) === null) await section.locator("summary").first().click();
  return section;
}

async function addTitle(page: Page, template: string, words = "") {
  const section = await openAdd(page, "add-title");
  await section.getByLabel("範本").selectOption({ label: template });
  await section.getByLabel("新字卡的文字").fill(words);
  await section.getByRole("button", { name: /加上/ }).click();
  await expect(titlePanel(page)).toBeVisible();
}

/** 預覽上的某一層有沒有畫東西（不透明的像素數）。 */
const painted = (page: Page, testId: "preview-titles" | "preview-overlays") => page.getByTestId(testId).evaluate((canvas: HTMLCanvasElement) => {
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let index = 3; index < data.length; index += 4) if (data[index]! > 128) count += 1;
  return count;
});

/** 在匯出頁存出專案檔，存到指定的路徑。 */
async function saveProject(page: Page, path: string) {
  await nav(page, "匯出").click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存專案檔" }).click();
  await (await download).saveAs(path);
}

test("標題字卡：加上去馬上看得到，改字、換樣式、拖位置、複製、刪除、復原；輸出的影片上真的有字", async ({ page, media }) => {
  test.setTimeout(180_000);
  await start(page, [media.blue]);
  await addTitle(page, "一般文字", "澎湖三日遊");
  await expect(undoButton(page, "加字卡：一般文字")).toBeVisible();
  await expect(titlePanel(page)).toContainText("字卡：澎湖三日遊");
  // 還沒播放就看得到：淡入的第一格是全透明的，停著時要畫完成的樣子，不然使用者以為沒加成功。
  await expect.poll(() => painted(page, "preview-titles")).toBeGreaterThan(200);

  const words = titlePanel(page).getByLabel("字卡文字");
  await words.fill("馬公\n老街");
  await words.blur();
  await expect(undoButton(page, "字卡：改字")).toBeVisible();
  // 清空不能存（Editkin 會打不開檔案）：說明並還原。
  await words.fill("  ");
  await words.blur();
  await expect(page.getByText("字卡不能是空的；不要的話按「刪除」。")).toBeVisible();
  await expect(words).toHaveValue("馬公\n老街");

  await titlePanel(page).getByLabel("樣式").selectOption({ label: "白字紅底" });
  await expect(undoButton(page, "字卡：樣式：白字紅底")).toBeVisible();
  await expect(titlePanel(page).getByText("底色", { exact: true })).toBeVisible();

  // 放到左下，再直接在預覽上按住拖走。
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  await titlePanel(page).getByLabel("放在哪裡").selectOption({ label: "左下" });
  await expect(undoButton(page, "字卡：位置")).toBeVisible();
  const from = (await handle(page).boundingBox())!;
  const center = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 30, center.y - 30, { steps: 6 });
  await page.mouse.up();
  await expect(undoButton(page, "移動字卡")).toBeVisible();
  await expect(titlePanel(page).getByLabel("放在哪裡")).toHaveValue("custom");
  const to = (await handle(page).boundingBox())!;
  expect(Math.hypot(to.x - from.x - 30, to.y - from.y + 30), "外框跟著手指走").toBeLessThan(3);
  await expectNoHorizontalOverflow(page);

  await titlePanel(page).getByRole("button", { name: "複製一個" }).click();
  await expect(graphics(page)).toHaveCount(2);
  await titlePanel(page).getByRole("button", { name: "刪除" }).click();
  await expect(graphics(page)).toHaveCount(1);
  await page.getByRole("button", { name: /^復原：刪除/ }).click();
  await expect(graphics(page)).toHaveCount(2);
  await undoButton(page, "複製字卡").click();
  await expect(graphics(page)).toHaveCount(1);

  // 放回正中間、只顯示到 2 秒：輸出後中間是紅底白字，其他地方還是藍的；2 秒之後就沒有。
  await graphics(page).click();
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  await titlePanel(page).getByLabel("放在哪裡").selectOption({ label: "正中間" });
  await titlePanel(page).getByRole("tab", { name: "時間" }).click();
  await seekSeconds(page, 2);
  await titlePanel(page).getByRole("button", { name: "結束設為播放頭" }).click();
  await expect(undoButton(page, "字卡：時間")).toBeVisible();
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 字級是短邊的 7%（約 50 像素）、兩行兩個字：正中間 100×100 都在紅底裡面。
  const middle: Area = { x: 590, y: 310, width: 100, height: 100 };
  expect(maxGreen(file, 1, middle), "白字").toBeGreaterThan(200);
  const [red, , blue] = areaColor(file, 1, middle);
  expect(red - blue, "紅底蓋住藍色的影片").toBeGreaterThan(80);
  expectColor(spot(file, 1, 0.05, 0.05), BLUE, 40, "字卡以外的地方");
  expectColor(areaColor(file, 2.5, middle), BLUE, 40, "時間到了就沒有字卡");
});

test("疊加：貼圖、透明 Logo、圓形子母畫面都畫在主畫面上面，透明的地方看得到影片；子母畫面打開聲音會混進輸出", async ({ page, media }) => {
  test.setTimeout(240_000);
  // Logo：左半綠色、右半全透明。
  const logo = join(media.dir, "logo.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x00ff00:s=200x200", "-vf", "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,100),255,0)'", "-frames:v", "1", logo]);
  await start(page, [media.blue]);

  const overlay = await openAdd(page, "add-overlay");
  await overlay.getByTestId("overlay-image-input").setInputFiles([logo]);
  const frame = page.getByTestId("overlay-frame");
  await expect(frame).toBeVisible();
  await expect(undoButton(page, "加圖片")).toBeVisible();
  await expect.poll(() => painted(page, "preview-overlays")).toBeGreaterThan(200);
  await expect(frame.getByLabel("放在哪裡")).toHaveValue("middle-center");
  await expectNoHorizontalOverflow(page);

  await (await openAdd(page, "add-overlay")).getByTestId("overlay-video-input").setInputFiles([media.red]);
  await expect(undoButton(page, "加子母畫面")).toBeVisible();
  await expect(frame.getByLabel("放在哪裡")).toHaveValue("bottom-right");
  await frame.getByLabel("形狀").selectOption({ label: "圓形" });
  await expect(undoButton(page, "疊加的形狀")).toBeVisible();
  await expect(frame.getByLabel("放在哪裡"), "變成圓形後還是靠著右下角").toHaveValue("bottom-right");
  // 預設靜音（通常是要主畫面的聲音）：打開之後輸出要聽得到。
  await openTool(page, "剪接");
  await page.getByRole("slider", { name: "音量" }).fill("100");

  await (await openAdd(page, "add-sticker")).getByRole("button", { name: "在播放頭加上貼圖" }).click();
  await expect(titlePanel(page)).toContainText("貼圖：👍");
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  await titlePanel(page).getByLabel("放在哪裡").selectOption({ label: "左上" });
  await titlePanel(page).getByRole("button", { name: "完成", exact: true }).click();
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p", { sound: "original" });
  const file = await downloadVideo(page);
  expect(probe(file).duration, "疊東西不會讓影片變長").toBeLessThan(3.1);
  expectColor(spot(file, 1, 0.45, 0.5), [0, 255, 0], 60, "Logo 的左半");
  expectColor(spot(file, 1, 0.55, 0.5), BLUE, 40, "Logo 透明的右半看得到影片");
  // 右下角的圓：寬是短邊的 45%（324 像素、16:9），圓的直徑是高 182。中間是紅的，外接方形的角落看得到影片。
  const circle = { right: 1280 * 0.95, bottom: 720 * 0.93, size: 0.45 * 720 * (9 / 16) };
  const at = (right: number, bottom: number): Area => ({ x: Math.round(circle.right - right * circle.size) - 5, y: Math.round(circle.bottom - bottom * circle.size) - 5, width: 10, height: 10 });
  expectColor(areaColor(file, 1, at(0.5, 0.5)), RED, 60, "圓的中間");
  expectColor(areaColor(file, 1, at(0.06, 0.06)), BLUE, 40, "圓外接方形的右下角");
  expectColor(areaColor(file, 1, at(0.94, 0.94)), BLUE, 40, "圓外接方形的左上角");
  const [r, g, b] = areaColor(file, 1, { x: 64, y: 36, width: 140, height: 140 });
  expect(b < 235 && r + g > 40, `左上角有貼圖（平均 ${[r, g, b]}）`).toBe(true);
  // 主畫面 880 Hz、子母畫面 440 Hz：兩個聲音都在，而且一樣大聲。
  const data = samples(file);
  const main = band(data, 0.5, 2.5, 880);
  const inset = band(data, 0.5, 2.5, 440);
  expect(inset / main, `子母畫面的聲音（${inset}）和主畫面（${main}）`).toBeGreaterThan(0.8);
  expect(inset / main).toBeLessThan(1.25);

  // 刪掉子母畫面：主畫面和其他疊加不受影響。
  await nav(page, "時間軸").click();
  await expect(clipButtons(page)).toHaveCount(3);
  await page.getByRole("button", { name: "片段：red.mp4" }).click();
  await openTool(page, "剪接");
  await page.getByTestId("cut-tools").getByRole("button", { name: "刪除", exact: true }).click();
  await expect(clipButtons(page)).toHaveCount(2);
});

test("黑邊換成模糊的同一個畫面、照片慢慢推近：直式輸出的上下不是黑的，方塊越來越大", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 橫的影片左紅右藍；照片正中間有一塊綠色（寬是照片的 1/4）。
  const video = makeVideo(media.dir, "backdrop.mp4", { color: "red", tone: 440, seconds: 2, draw: "drawbox=x=iw/2:y=0:w=iw/2:h=ih:color=blue:t=fill" });
  const photo = join(media.dir, "square.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x202020:s=800x450", "-vf", "drawbox=x=300:y=125:w=200:h=200:color=0x00ff00:t=fill", "-frames:v", "1", photo]);
  await start(page, [video]);
  await openProjectTool(page, "加入");
  const adding = page.getByTestId("add-media");
  await adding.getByText("加入影片、照片、背景音樂").click();
  await adding.getByLabel("每張照片顯示").selectOption("2");
  await adding.getByTestId("add-photo-input").setInputFiles([photo]);
  await expect(clipButtons(page)).toHaveCount(2);

  await openProjectTool(page, "整支");
  const zoom = page.getByTestId("slow-zoom");
  await zoom.locator("summary").first().click();
  await expect(zoom.getByLabel("哪些片段")).toHaveValue("photos");
  await zoom.getByLabel("怎麼動").selectOption({ label: "慢慢推近" });
  await zoom.getByLabel("動多少").selectOption("1.3");
  await zoom.getByRole("button", { name: "套用" }).click();
  await expect(page.getByText("已設定 1 段。")).toBeVisible();
  await expect(undoButton(page, "鏡頭慢慢動")).toBeVisible();
  await zoom.locator("summary").first().click();

  const canvas = page.getByTestId("canvas-picker");
  await canvas.locator("summary").click();
  await canvas.getByLabel("畫面比例", { exact: true }).selectOption("9:16");
  await canvas.getByLabel("上下、左右的黑邊換成").selectOption({ label: "同一個畫面放大、弄模糊" });
  await expect(undoButton(page, "背景：模糊")).toBeVisible();
  // 預覽也要換成畫布畫（<video> 加 CSS 畫不出模糊背景）。
  await expect(page.getByTestId("preview-stage")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video") ?? {};
  expect([width, height]).toEqual([720, 1280]);
  // 影片本身在中間（高 405）：上面 1/8 的地方是放大弄模糊的同一個畫面，左邊偏紅、右邊偏藍，不是黑邊。
  const left = spot(file, 1, 0.1, 0.125);
  const right = spot(file, 1, 0.9, 0.125);
  expect(left[0] - left[2], `左上偏紅（實際 ${left}）`).toBeGreaterThan(40);
  expect(right[2] - right[0], `右上偏藍（實際 ${right}）`).toBeGreaterThan(40);
  expectColor(spot(file, 1, 0.1, 0.5), RED, 40, "影片本身照樣清楚");
  // 弄模糊是縮小再放大：最邊邊的一圈不能混進別的顏色或變暗（右邊、下面最容易出錯）。
  for (const [x, y, inner] of [[0.996, 0.125, right], [0.9, 0.998, spot(file, 1, 0.9, 0.9)], [0.996, 0.998, spot(file, 1, 0.95, 0.9)], [0.004, 0.125, left]] as const) {
    expectColor(spot(file, 1, x, y, 2), inner, 24, `邊緣 (${x}, ${y})`);
  }

  // 照片寬 720：綠色方塊從 180 像素變成 234（1.3 倍），置中不變。
  const green = (seconds: number) => {
    const row = areaRow(file, seconds, height / 2, width);
    const lit = row.flatMap((value, index) => (value > 128 ? [index] : []));
    return { width: lit.length, center: (lit[0]! + lit.at(-1)!) / 2 };
  };
  const [before, after] = [green(2.05), green(3.93)];
  expect(Math.abs(before.width - 181), `一開始約 181（實際 ${before.width}）`).toBeLessThan(6);
  expect(Math.abs(after.width - 232), `最後約 232（實際 ${after.width}）`).toBeLessThan(6);
  expect(Math.abs(after.center - before.center), "從正中間推近").toBeLessThan(2);

  // 換成自己選的顏色：上下就是那個顏色；復原回模糊。
  await nav(page, "時間軸").click();
  await openProjectTool(page, "整支");
  if (!(await canvas.getByLabel("上下、左右的黑邊換成").isVisible())) await canvas.locator("summary").click();
  await canvas.getByLabel("上下、左右的黑邊換成").selectOption({ label: "白色" });
  await exportVideo(page, "720p");
  expectColor(spot(await downloadVideo(page), 1, 0.5, 0.1), [255, 255, 255], 12, "白色的背景");
});

/** 某一秒、某一列的綠色值（每個像素一個）。 */
function areaRow(file: string, seconds: number, y: number, width: number): number[] {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", `crop=${width}:2:0:${Math.round(y)}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return Array.from({ length: width }, (_, index) => raw[index * 3 + 1]!);
}

test("自動調亮度與色彩：太暗的影片調亮、已經剛好的不動；可以取消，濾鏡不受影響", async ({ page, media }) => {
  test.setTimeout(180_000);
  // 暗的：四條灰階（10～70），亮度剛好的：10～235。
  const bars = (levels: readonly number[]) => levels.map((level, index) => `drawbox=x=${index}*iw/4:y=0:w=iw/4:h=ih:color=0x${level.toString(16).padStart(2, "0").repeat(3)}:t=fill`).join(",");
  const dark = makeVideo(media.dir, "dark.mp4", { color: "black", tone: 440, seconds: 2, draw: bars([10, 30, 50, 70]) });
  const fine = makeVideo(media.dir, "fine.mp4", { color: "black", tone: 440, seconds: 2, draw: bars([40, 100, 130, 225]) });
  await start(page, [dark, fine]);
  await selectClip(page, 0);
  await openTool(page, "濾鏡");
  const tools = page.getByTestId("auto-color");
  await tools.getByRole("button", { name: "自動調亮度與色彩" }).click();
  await expect(tools.getByRole("button", { name: "取消這段的自動調整" })).toBeVisible();
  await expect(undoButton(page, "自動亮度與色彩")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await selectClip(page, 1);
  await tools.getByRole("button", { name: "自動調亮度與色彩" }).click();
  await expect(page.getByText("亮度和顏色本來就剛好，不用調。")).toBeVisible();

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 最亮的那條（70）調亮到 1.4 倍以上，順序還是由暗到亮，顏色沒有跑掉。
  const levels = [0.125, 0.375, 0.625, 0.875].map((x) => spot(file, 1, x, 0.5));
  expect(levels[3]![0], `調亮（實際 ${levels.join(" / ")}）`).toBeGreaterThan(98);
  for (const [index, level] of levels.entries()) {
    expect(Math.max(...level) - Math.min(...level), "灰色還是灰色").toBeLessThan(8);
    if (index) expect(level[0]).toBeGreaterThan(levels[index - 1]![0]);
  }
  expect(Math.abs(spot(file, 3, 0.375, 0.5)[0] - 100), "剛好的那支不變").toBeLessThan(8);

  await nav(page, "時間軸").click();
  await selectClip(page, 0);
  await openTool(page, "濾鏡");
  await tools.getByRole("button", { name: "取消這段的自動調整" }).click();
  await expect(tools.getByRole("button", { name: "自動調亮度與色彩" })).toBeVisible();
});

test("字卡跟著剪輯走：自動剪掉空白時往前移，整支都顯示的浮水印跟著片長變", async ({ page, media }) => {
  test.setTimeout(150_000);
  // 0～1 秒安靜、1～3 秒有聲音、3～4.5 秒安靜、4.5～6 秒有聲音。
  const talk = makeTalkVideo(media.dir, "talk-titles.mp4", 6, "'0.125*sin(2*PI*440*t)*(between(t,1,3)+between(t,4.5,6))'");
  await start(page, [talk]);
  await addTitle(page, "文字浮水印（整支都顯示）", "@掌鏡");
  await expect(titlePanel(page)).toContainText("00:00:00 → 00:06:00（整支都顯示）");
  await titlePanel(page).getByRole("button", { name: "完成", exact: true }).click();
  await seekSeconds(page, 5);
  await addTitle(page, "價格");
  // 剩 1 秒放不下 4 秒的字卡：往前挪到剛好放得下。
  await expect(titlePanel(page)).toContainText("00:02:00 → 00:06:00");
  await titlePanel(page).getByRole("tab", { name: "時間" }).click();
  await titlePanel(page).getByRole("button", { name: "開始設為播放頭" }).click();
  await expect(titlePanel(page)).toContainText("00:05:00 → 00:06:00");
  await titlePanel(page).getByRole("button", { name: "完成", exact: true }).click();

  await openProjectTool(page, "自動");
  const panel = page.getByTestId("silence-cut");
  await panel.getByText("自動剪掉沒講話的空白").click();
  await panel.getByRole("button", { name: "找出空白" }).click();
  await page.getByTestId("silence-result").getByRole("button", { name: "剪掉這 2 段空白（可復原）" }).click();
  await expect(page.getByText("/ 00:04:03")).toBeVisible();

  // 前面一共剪掉 1.9 秒（57 格）：5～6 秒的字卡變成 3:03～4:03。
  await page.getByRole("button", { name: /^字卡：只要/ }).click();
  await expect(titlePanel(page)).toContainText("00:03:03 → 00:04:03");
  await titlePanel(page).getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("button", { name: "字卡：@掌鏡" }).click();
  await expect(titlePanel(page)).toContainText("00:00:00 → 00:04:03（整支都顯示）");
  await titlePanel(page).getByRole("button", { name: "完成", exact: true }).click();
  // 一次復原全部：影片、字卡一起回來。
  await undoButton(page, "自動剪掉空白").click();
  await page.getByRole("button", { name: /^字卡：只要/ }).click();
  await expect(titlePanel(page)).toContainText("00:05:00 → 00:06:00");
});

test("帶到另一支手機：Logo 沒連結時先講清楚會少什麼，還是可以輸出；連結後就畫得出來", async ({ page, media, browser }) => {
  test.setTimeout(180_000);
  const logo = makePhoto(media.dir, "店名.png", "0x00ff00", 200, 200);
  await start(page, [media.red]);
  const overlay = await openAdd(page, "add-overlay");
  await overlay.getByLabel("圖片顯示多久").selectOption({ label: "整支影片都顯示（Logo、浮水印）" });
  await overlay.getByTestId("overlay-image-input").setInputFiles([logo]);
  await expect(undoButton(page, "加圖片浮水印")).toBeVisible();
  const project = join(media.dir, "帶走.editkin.json");
  await saveProject(page, project);

  const { viewport, userAgent, hasTouch, isMobile, deviceScaleFactor, baseURL } = test.info().project.use;
  const other = await browser.newContext({ viewport, userAgent, hasTouch, isMobile, deviceScaleFactor, baseURL: page.url().replace(/#.*$/, "") || baseURL, serviceWorkers: "block", acceptDownloads: true });
  try {
    const phone = await other.newPage();
    await phone.goto("./");
    await phone.getByTestId("file-input").setInputFiles([project]);
    await expect(clipButtons(phone)).toHaveCount(2);
    await nav(phone, "專案").click();
    const link = phone.getByTestId("link-media-input");
    if (!(await link.count())) await phone.getByText("影片也在這支手機上？").click();
    await link.setInputFiles([media.red]);
    await nav(phone, "匯出").click();
    await expect(phone.getByRole("list", { name: "輸出前要知道的事" })).toContainText("疊在上面的畫面還沒連結檔案，輸出時不會出現：店名.png。");
    await expect(phone.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();
    await nav(phone, "專案").click();
    await link.setInputFiles([logo]);
    await nav(phone, "匯出").click();
    await expect(phone.getByText("疊在上面的畫面還沒連結檔案")).toHaveCount(0);
    await exportVideo(phone, "720p");
    const file = await downloadVideo(phone);
    // 右上角（安全範圍內）：綠色的 Logo 蓋在紅色影片上，不透明度 85%。
    const [r, g, b] = spot(file, 1, 0.95 - (0.1 * 720) / 1280, 0.07 + 0.1);
    expect(g > 170 && r < 90 && b < 60, `Logo（實際 ${[r, g, b]}）`).toBe(true);
    expectColor(spot(file, 1, 0.1, 0.9), RED, 40, "其他地方");
  } finally {
    await other.close();
  }
});
