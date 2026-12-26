import type { Page } from "@playwright/test";
import { ownOf, parseEditkinText, serializeEditkin } from "@cut/project-adapter";
import { chooseBackdrop, clipButtons, expect, expectNoHorizontalOverflow, nav, openTool, selectClip } from "./helpers";
import { areaColor, downloadVideo, exportVideo, makePhoto, makeVideo, test } from "./media";

type Rgb = [number, number, number];

/** 720p 橫的輸出：直的（9:16）畫面在正中間，寬 405，左右各空出 437。 */
const LEFT = { x: 60, width: 240 };
const MIDDLE = { x: 520, width: 240 };
const RIGHT = { x: 980, width: 240 };
/** 模糊的背景比原本暗一點。 */
const SHADE = 0.75;

const GREEN: Rgb = [32, 160, 64];
const ORANGE: Rgb = [200, 112, 32];
const NAVY: Rgb = [48, 80, 144];
const hex = (color: Rgb) => `0x${color.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
const dim = (color: Rgb, amount: number) => color.map((value) => Math.round(value * amount)) as Rgb;

function expectColor(actual: Rgb, wanted: Rgb, tolerance: number, what: string) {
  const distance = Math.max(...actual.map((value, index) => Math.abs(value - wanted[index]!)));
  expect(distance, `${what}（實際 ${actual}、應為 ${wanted}）`).toBeLessThanOrEqual(tolerance);
}

/** 輸出的影片上，第幾秒、哪一直條、從上面數下來幾成的地方。 */
const exported = (file: string, seconds: number, { x, width }: typeof LEFT, y = 0.5): Rgb => areaColor(file, seconds, { x, y: Math.round(720 * y) - 30, width, height: 60 });

/** 預覽（畫布）上左邊、中間、右邊的顏色；沒有用畫布畫是 null。 */
const previewed = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="preview-stage"]');
  if (!canvas?.width) return null;
  const at = (x: number) => [...canvas.getContext("2d")!.getImageData(Math.round(canvas.width * x), Math.round(canvas.height / 2), 1, 1).data].slice(0, 3);
  return { left: at(0.1), middle: at(0.5), right: at(0.9) };
}) as Promise<{ left: Rgb; middle: Rgb; right: Rgb } | null>;

async function expectPreview(page: Page, picture: Rgb, side: Rgb, what: string) {
  await expect(async () => {
    const colors = (await previewed(page))!;
    expectColor(colors.middle, picture, 14, `預覽：${what}中間`);
    expectColor(colors.left, side, 14, `預覽：${what}左邊`);
    expectColor(colors.right, side, 14, `預覽：${what}右邊`);
  }).toPass({ timeout: 10_000 });
}

/** 播放頭從現在的地方移到第幾秒。 */
async function go(page: Page, seconds: number) {
  const timecode = page.getByTestId("timecode");
  const now = Number((await timecode.textContent())!.split(":")[1]);
  for (let index = 0; index < Math.abs(seconds - now); index += 1) await page.getByRole("button", { name: seconds > now ? "往後 1 秒" : "往前 1 秒" }).click();
  await expect(timecode).toHaveText(`00:${String(seconds).padStart(2, "0")}:00`);
}

async function start(page: Page, video: string, photos: string[], more: string[] = []) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);
  // 全部剛好蓋滿：照樣用 <video> 播，不用畫布（省電）。
  await expect(page.getByTestId("preview-stage")).toHaveCount(0);
  const panel = page.getByTestId("add-media");
  await panel.getByLabel("每張照片顯示").selectOption("2");
  await panel.getByTestId("add-photo-input").setInputFiles(photos);
  await expect(clipButtons(page)).toHaveCount(1 + photos.length);
  if (more.length) await panel.getByTestId("add-video-input").setInputFiles(more);
  await expect(clipButtons(page)).toHaveCount(1 + photos.length + more.length);
}

/** 重新打開網頁，從「最近專案」打開剛剛做的。 */
async function reopen(page: Page, clips: number) {
  await page.goto("./");
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  await expect(clipButtons(page)).toHaveCount(clips);
}

test("橫的影片裡放直的照片、直的影片：兩邊自動是模糊的同一個畫面，不是黑的；橫的那段照樣滿版，預覽和輸出一樣", async ({ page, media }) => {
  test.setTimeout(180_000);
  const wide = makeVideo(media.dir, "wide.mp4", { color: hex(NAVY), tone: 440, seconds: 2 });
  // 兩張不同的照片接在一起：各自是自己的顏色，不能沿用前一張的背景。
  const photos = [makePhoto(media.dir, "green.png", hex(GREEN), 540, 960), makePhoto(media.dir, "orange.png", hex(ORANGE), 540, 960)];
  // 直的影片上半紫、下半黃：放大到蓋滿後，兩邊看到的是正中間那一段，上面偏紫、下面偏黃。
  const tall = makeVideo(media.dir, "tall.mp4", { color: "0x7030A0", tone: 660, seconds: 2, width: 360, height: 640, draw: "drawbox=x=0:y=ih/2:w=iw:h=ih/2:color=0xD0C030:t=fill" });
  await start(page, wide, photos, [tall]);

  await go(page, 1);
  await expectPreview(page, NAVY, NAVY, "橫的影片");
  await go(page, 3);
  await expectPreview(page, GREEN, dim(GREEN, SHADE), "第一張照片");
  await go(page, 5);
  await expectPreview(page, ORANGE, dim(ORANGE, SHADE), "第二張照片");
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const [seconds, picture, side, what] of [[1, NAVY, NAVY, "橫的影片"], [3, GREEN, dim(GREEN, SHADE), "第一張照片"], [5, ORANGE, dim(ORANGE, SHADE), "第二張照片"]] as const) {
    expectColor(exported(file, seconds, MIDDLE), picture, 10, `輸出：${what}中間`);
    for (const [name, place] of [["左邊", LEFT], ["右邊", RIGHT]] as const) expectColor(exported(file, seconds, place), side, 10, `輸出：${what}${name}`);
  }
  expectColor(exported(file, 7, MIDDLE, 0.1), [112, 48, 160], 14, "直的影片上面照樣清楚");
  for (const place of [LEFT, RIGHT]) {
    const [top, bottom] = [exported(file, 7, place, 0.1), exported(file, 7, place, 0.9)];
    expect(top[2] - top[1], `直的影片兩邊的上面偏紫（實際 ${top}）`).toBeGreaterThan(40);
    expect(bottom[0] - bottom[2], `直的影片兩邊的下面偏黃（實際 ${bottom}）`).toBeGreaterThan(60);
  }
  // 真的有弄模糊：紫和黃的交界，中間的畫面是一刀切，兩邊是慢慢變過去的，離交界 12 像素的地方兩個顏色還混在一起。
  const step = (place: typeof LEFT, away: number) => {
    const [above, below] = [360 - away, 360 + away].map((y) => areaColor(file, 7, { ...place, y: y - 4, height: 8 }));
    return below![1] - above![1];
  };
  expect(step(MIDDLE, 12) / step(MIDDLE, 200), "中間的交界照樣清楚").toBeGreaterThan(0.9);
  for (const place of [LEFT, RIGHT]) expect(step(place, 12) / step(place, 200), "兩邊的交界是糊的").toBeLessThan(0.5);
});

test("空的地方跟著那一段一起調淡、套濾鏡；點那一段就能換成黑色，重新整理後還是黑的，復原回到模糊", async ({ page, media }) => {
  test.setTimeout(180_000);
  const wide = makeVideo(media.dir, "wide.mp4", { color: hex(NAVY), tone: 440, seconds: 2 });
  await start(page, wide, [makePhoto(media.dir, "green.png", hex(GREEN), 540, 960), makePhoto(media.dir, "orange.png", hex(ORANGE), 540, 960)]);

  // 第一張調淡一半：連旁邊一起變暗。各自變淡的話，後面那層會透出來，看起來幾乎沒變。
  await go(page, 3);
  await selectClip(page, 1);
  await openTool(page, "畫面");
  const picker = page.getByTestId("frame-picker");
  await page.getByTestId("frame-adjust").locator("summary").click();
  await picker.getByLabel("不透明度").fill("50");
  await expectPreview(page, dim(GREEN, 0.5), dim(GREEN, SHADE * 0.5), "調淡一半的照片");
  // 第二張換成黑白：旁邊也是黑白的。
  await go(page, 5);
  await selectClip(page, 2);
  await openTool(page, "濾鏡");
  await page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true }).selectOption({ label: "黑白" });
  await expect(async () => {
    const { left, middle } = (await previewed(page))!;
    for (const color of [left, middle]) expect(Math.max(...color) - Math.min(...color), `黑白（實際 ${color}）`).toBeLessThan(6);
    expect(left[0] / middle[0], "旁邊也暗一點").toBeCloseTo(SHADE, 1);
  }).toPass({ timeout: 10_000 });

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  expectColor(exported(file, 3, MIDDLE), dim(GREEN, 0.5), 10, "輸出：調淡一半的照片");
  expectColor(exported(file, 3, LEFT), dim(GREEN, SHADE * 0.5), 10, "輸出：旁邊一起變暗");
  const gray = exported(file, 5, LEFT);
  expect(Math.max(...gray) - Math.min(...gray), `輸出：旁邊也是黑白的（實際 ${gray}）`).toBeLessThan(8);
  expect(gray[0], "不是黑的").toBeGreaterThan(40);

  // 橫的那段沒有空的地方，不用問；直的那段就在擺法下面。
  await nav(page, "時間軸").click();
  await selectClip(page, 0);
  await openTool(page, "畫面");
  const choice = picker.getByLabel("空的地方放什麼（整支影片一起換）");
  await expect(picker.getByLabel("這段的擺法")).toBeVisible();
  await expect(choice).toHaveCount(0);
  await selectClip(page, 1);
  await expect(choice).toHaveValue("blur");
  await choice.selectOption({ label: "黑色" });
  await expect(page.getByRole("button", { name: "復原：背景：黑色" })).toBeVisible();
  await expect(page.getByTestId("preview-stage")).toHaveCount(0);

  await nav(page, "專案").click();
  await expect(page.getByRole("listitem").filter({ hasText: "手機剪輯" })).toContainText("4 個修改");
  await reopen(page, 3);
  await selectClip(page, 1);
  await openTool(page, "畫面");
  await expect(choice).toHaveValue("black");
  await expect(page.getByTestId("preview-stage")).toHaveCount(0);
  await page.getByRole("button", { name: "復原：背景：黑色" }).click();
  await expect(choice).toHaveValue("blur");
  await expect(page.getByTestId("preview-stage")).toBeVisible();
});

test("播放時不做白工（省電）：照片整段只畫幾次、影片一格只取一次圖；影片照樣一直動，換到下一段馬上換", async ({ page, media }) => {
  test.setTimeout(120_000);
  const wide = makeVideo(media.dir, "wide.mp4", { color: hex(NAVY), tone: 440, seconds: 2 });
  const photos = [makePhoto(media.dir, "green.png", hex(GREEN), 540, 960), makePhoto(media.dir, "orange.png", hex(ORANGE), 540, 960)];
  // 直的影片會動：畫布沒跟著畫的話，看到的會一直是同一個顏色。
  const tall = makeVideo(media.dir, "tall.mp4", { color: "0x7030A0", tone: 660, seconds: 2, width: 360, height: 640, draw: "hue=h=180*t" });
  await start(page, wide, photos, [tall]);
  // 第二張照片從 4.5 秒剪開、後半段換成黑白：前後是同一張照片，只比「是不是同一張」的話，後半段會有一陣子還是彩色的。
  await go(page, 4);
  for (let index = 0; index < 15; index += 1) await page.getByRole("button", { name: "往後 1 格" }).click();
  await selectClip(page, 2);
  await openTool(page, "剪接");
  await page.getByRole("button", { name: "在播放頭分割" }).click();
  await expect(clipButtons(page)).toHaveCount(5);
  await selectClip(page, 3);
  await openTool(page, "濾鏡");
  await page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true }).selectOption({ label: "黑白" });
  for (let index = 0; index < 5; index += 1) await page.getByRole("button", { name: "往前 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");

  await page.evaluate(() => {
    const seen = { photo: 0, taken: 0, painted: 0, colors: [] as string[], late: [] as string[], back: [] as string[] };
    Object.assign(window, { __seen: seen });
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      Reflect.apply(draw, this, args);
      const canvas = this.canvas as HTMLCanvasElement;
      const photo = document.querySelector('[data-testid="preview-photo"]') !== null;
      const { videoWidth, videoHeight } = document.querySelector<HTMLVideoElement>('[data-testid="preview-video"]')!;
      const tall = !photo && videoHeight > videoWidth;
      if (tall && args[0] instanceof HTMLVideoElement) seen.taken += 1;
      if (canvas.dataset?.testid !== "preview-stage") return;
      if (photo) seen.photo += 1;
      if (tall) seen.painted += 1;
      // 第一張照片（2～4 秒）剛畫好，畫布就被手機清掉（網頁放到背景會這樣）：最慢一秒後要自己補回來。
      if (photo && seen.photo === 1) setTimeout(() => this.clearRect(0, 0, canvas.width, canvas.height), 100);
    };
    setInterval(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="preview-stage"]')!;
      const ctx = canvas.getContext("2d")!;
      const at = (x: number) => [...ctx.getImageData(Math.round(canvas.width * x), Math.round(canvas.height / 2), 1, 1).data].slice(0, 3).join(",");
      const now = `${at(0.5)} ${at(0.1)}`;
      if (seen.colors.at(-1) !== now) seen.colors.push(now);
      // 播放頭先畫畫面才更新秒數：秒數已經過了 4.6 秒，畫面一定要是黑白的了。
      const clock = document.querySelector('[data-testid="timecode"]')!.textContent!;
      if (clock >= "00:04:18" && clock < "00:05:24") seen.late.push(at(0.5));
      if (clock >= "00:03:15" && clock < "00:03:26") seen.back.push(at(0.5));
    }, 50);
  });
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect(page.getByRole("button", { name: "暫停預覽" })).toBeVisible();
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeVisible({ timeout: 40_000 });

  const seen = await page.evaluate(() => (window as unknown as { __seen: { photo: number; taken: number; painted: number; colors: string[]; late: string[]; back: string[] } }).__seen);
  const colors = seen.colors.map((pair) => pair.split(" ").map((color) => color.split(",").map(Number) as Rgb));
  const near = (actual: Rgb, wanted: Rgb) => Math.max(...actual.map((value, index) => Math.abs(value - wanted[index]!))) <= 14;
  for (const [picture, side, what] of [[NAVY, NAVY, "橫的影片"], [GREEN, dim(GREEN, SHADE), "第一張照片"], [ORANGE, dim(ORANGE, SHADE), "第二張照片"]] as const) {
    expect(colors.some(([middle, left]) => near(middle!, picture) && near(left!, side)), `播放時看得到${what}（實際 ${seen.colors.slice(0, 12).join(" | ")}）`).toBe(true);
  }
  const spread = seen.late.map((color) => color.split(",").map(Number)).map((color) => Math.max(...color) - Math.min(...color));
  expect(spread.length, "後半段有看到").toBeGreaterThan(0);
  expect(Math.max(...spread), `同一張照片的後半段一開始就是黑白的（實際 ${seen.late.slice(0, 6).join(" | ")}）`).toBeLessThan(8);
  expect(seen.back.length, "清掉之後有看到").toBeGreaterThan(0);
  for (const color of seen.back) expectColor(color.split(",").map(Number) as Rgb, GREEN, 14, "畫布被清掉的照片補回來了");
  expect(seen.colors.length, "直的影片一直在變色").toBeGreaterThan(8);
  // 每畫一次貼兩張（背景、前面）。兩張照片一共 4 秒，每次更新螢幕都重畫的話有好幾百次。
  expect(seen.photo, "照片那 4 秒貼了幾次").toBeLessThan(40);
  expect(seen.photo).toBeGreaterThan(0);
  // 直的影片也是一格貼兩張，但是兩張共用同一份：從影片取圖很慢，一格只取一次。
  expect(seen.taken, "直的影片取了幾次圖").toBeGreaterThan(8);
  expect(seen.taken, `每一格只從影片取一次（貼了 ${seen.painted} 張）`).toBeLessThanOrEqual(seen.painted / 2 + 1);
});

/** 手機裡存的這個專案（IndexedDB）；給 text 就把內容換成它。 */
const stored = (page: Page, text?: string) => page.evaluate((text) => new Promise<{ currentText: string; log: unknown[] } | undefined>((resolve, reject) => {
  const open = indexedDB.open("cut-relay");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction("states", "readwrite");
    const states = tx.objectStore("states");
    const all = states.getAll();
    all.onsuccess = () => {
      if (text !== undefined) states.put({ ...all.result[0], currentText: text });
    };
    tx.oncomplete = () => {
      open.result.close();
      resolve(all.result[0]);
    };
    tx.onerror = () => reject(tx.error);
  };
}), text);

test("以前做到一半的專案（沒有這個設定）：打開就是模糊的，復原紀錄都還在", async ({ page, media }) => {
  const wide = makeVideo(media.dir, "wide.mp4", { color: hex(NAVY), tone: 440, seconds: 2 });
  await start(page, wide, [makePhoto(media.dir, "green.png", hex(GREEN), 540, 960)]);
  await nav(page, "專案").click();
  await expect(page.getByTestId("media-notice").getByTestId("media-copy-note")).toContainText("已存一份在這支手機");
  await expect.poll(async () => (await stored(page))?.log.length).toBe(1);

  // 換到同一個網站的別的檔案（掌鏡沒開著，不會又存一次），把存著的內容改成 0.20.0 的樣子。
  await page.goto("./favicon.svg");
  const parsed = parseEditkinText((await stored(page))!.currentText);
  if (!parsed.ok) throw new Error(parsed.message);
  expect(ownOf(parsed.doc)).toEqual({ backdrop: "blur" });
  const { cut: _, ...before } = parsed.doc;
  await stored(page, serializeEditkin(before, parsed.formatting));

  await reopen(page, 2);
  await go(page, 3);
  await expectPreview(page, GREEN, dim(GREEN, SHADE), "以前加的照片");
  await page.getByRole("button", { name: "復原：加入照片" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await page.getByRole("button", { name: "重做：加入照片" }).click();
  await expect(clipButtons(page)).toHaveCount(2);

  // 換成白色再換回模糊：兩個地方（整支、這一段）是同一個設定。
  await chooseBackdrop(page, "白色");
  await go(page, 3);
  await expectPreview(page, GREEN, [255, 255, 255], "白色的");
  await chooseBackdrop(page, "模糊的同一個畫面");
  await expectPreview(page, GREEN, dim(GREEN, SHADE), "換回模糊的");
});
