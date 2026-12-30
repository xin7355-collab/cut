import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, openProjectTool, openSample, openSoundTool, seekSeconds, selectClip, touchDrag } from "./helpers";
import { averageColor, downloadVideo, exportVideo, LEVEL_PER_SECOND, makeMusic, makePhoto, makeRamp, makeSoundVideo, probe, test } from "./media";

const TILE = 40;

/** 片段上的縮圖：每一格中間的顏色，和那一格在片段裡的位置（像素）。 */
const tiles = (page: Page, index: number) => clipButtons(page).nth(index).getByTestId("clip-strip").evaluate((element, size) => {
  const canvas = element as HTMLCanvasElement;
  const ratio = canvas.width / canvas.clientWidth;
  const from = canvas.offsetLeft;
  const ctx = canvas.getContext("2d")!;
  return Array.from({ length: Math.floor(canvas.clientWidth / size) }, (_, tile) => {
    const [red, green, blue, alpha] = ctx.getImageData(Math.round((tile + 0.5) * size * ratio), Math.round((size / 2) * ratio), 1, 1).data;
    return { left: from + tile * size, color: [red!, green!, blue!] as const, alpha: alpha! };
  });
}, TILE);

/** 每一格都畫好了。 */
const allDrawn = (page: Page, index: number) => expect.poll(async () => (await tiles(page, index)).every((tile) => tile.alpha === 255), { message: `第 ${index + 1} 段的縮圖都畫好`, timeout: 20_000 }).toBe(true);

/** 一秒幾個像素。 */
const zoomOf = async (page: Page, index: number, seconds: number) => (await clipButtons(page).nth(index).evaluate((element) => element.getBoundingClientRect().width)) / seconds;

const spans = (page: Page) => clipButtons(page).evaluateAll((items) => items.map((item) => {
  const { left, right } = item.getBoundingClientRect();
  return [Math.round(left), Math.round(right)];
}));

/** 播放頭回到最前面。 */
const toStart = (page: Page) => expect(async () => {
  await page.getByRole("button", { name: "上一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00", { timeout: 200 });
}).toPass();

const previewTime = (page: Page) => page.getByTestId("preview-video").evaluate((element) => (element as HTMLVideoElement).currentTime);

test("時間軸的縮圖：每一格是那一刻的畫面；放大、分割、照片都對；聲音有波形", async ({ page, media }) => {
  const ramp = makeRamp(media.dir, "strip-ramp.mp4", 4);
  const photo = makePhoto(media.dir, "strip-green.jpg", "lime", 600, 800);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([ramp, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await openProjectTool(page, "加入");
  await page.getByTestId("add-photo-input").setInputFiles([photo]);
  await expect(clipButtons(page)).toHaveCount(3);

  /** 剛放大時先用差一點點的頂著，再換成剛好那一刻的，所以要等一下。 */
  const checkRamp = (index: number, sourceStart: number, seconds: number) => expect(async () => {
    const pps = await zoomOf(page, index, seconds);
    const list = await tiles(page, index);
    expect(list.length).toBeGreaterThan(3);
    for (const { left, color, alpha } of list) {
      // 格子對齊素材的時間：這一格左邊那一刻，不早於片段的開頭。
      const middle = sourceStart + (left + TILE / 2) / pps;
      const step = TILE / pps;
      const wanted = Math.max(sourceStart, Math.floor(middle / step + 1e-6) * step);
      expect(alpha, `第 ${left} 像素畫好了`).toBe(255);
      expect(Math.abs(color[1] / LEVEL_PER_SECOND - wanted), `第 ${left} 像素應該是素材第 ${wanted.toFixed(2)} 秒，實際約 ${(color[1] / LEVEL_PER_SECOND).toFixed(2)}`).toBeLessThan(0.12);
    }
  }).toPass({ timeout: 20_000 });
  await checkRamp(0, 0, 4);
  await page.getByRole("button", { name: "放大時間軸" }).click();
  await checkRamp(0, 0, 4);

  // 藍色影片、綠色照片：整段都是那個顏色，而且不寫檔名（會蓋住畫面）。
  await page.getByRole("button", { name: "縮小時間軸" }).click();
  await seekSeconds(page, 6);
  await allDrawn(page, 1);
  await allDrawn(page, 2);
  for (const { color } of await tiles(page, 1)) expect(color[2]).toBeGreaterThan(200);
  for (const { color } of await tiles(page, 2)) expect(color[1]).toBeGreaterThan(200);
  await expect(clipButtons(page).nth(1).getByText("blue.mov")).toBeHidden();
  await expect(clipButtons(page).nth(1)).toContainText("0:03.0");

  // 分割之後兩段各自接著畫：後面那段從第 1 秒開始，不會露出已經剪掉的畫面。
  await toStart(page);
  await seekSeconds(page, 1);
  await selectClip(page, 0);
  await page.getByRole("button", { name: "在播放頭分割" }).click();
  await expect(clipButtons(page)).toHaveCount(4);
  await checkRamp(1, 1, 3);
  await expectNoHorizontalOverflow(page);
});

test("聲音的波形：有聲音的地方高、安靜的地方幾乎沒有", async ({ page, media }) => {
  // 前 2 秒有聲音、後 2 秒安靜。
  const rate = 48_000;
  const data = Float32Array.from({ length: 4 * rate }, (_, index) => (index < 2 * rate ? 0.5 * Math.sin((2 * Math.PI * 440 * index) / rate) : 0));
  const half = makeSoundVideo(media.dir, "half.mp4", data);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  const tool = await openSoundTool(page, "add-music");
  await tool.getByTestId("add-music-input").setInputFiles([half]);
  await expect(clipButtons(page)).toHaveCount(4);
  const wave = clipButtons(page).nth(2).getByTestId("clip-strip");
  await expect(wave).toHaveAttribute("data-drawn", "", { timeout: 20_000 });
  const pps = await zoomOf(page, 2, 4);
  /** 每一直行多高（0～1）和它在音樂的第幾秒；兩根中間的空隙不算。 */
  const bars = await wave.evaluate((element, scale) => {
    const canvas = element as HTMLCanvasElement;
    const { data: pixels, width, height } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    return Array.from({ length: width }, (_, x) => ({
      at: (canvas.offsetLeft + (x * canvas.clientWidth) / width) / scale,
      tall: Array.from({ length: height }, (_unused, y) => pixels[(y * width + x) * 4 + 3]!).filter((alpha) => alpha > 100).length / height,
    })).filter((bar) => bar.tall > 0);
  }, pps);
  const between = (from: number, to: number) => {
    const list = bars.filter((bar) => bar.at >= from && bar.at <= to).map((bar) => bar.tall);
    expect(list.length, `第 ${from}～${to} 秒有畫`).toBeGreaterThan(10);
    return list;
  };
  const loud = between(0.1, 1.9);
  const quiet = between(2.1, 3.4);
  expect(Math.min(...loud), "有聲音的地方").toBeGreaterThan(0.5);
  expect(Math.max(...quiet), "安靜的地方").toBeLessThan(0.1);
  // 聲音沒有畫面可以看，名字要留著。
  await expect(clipButtons(page).nth(2)).toContainText("half.mp4");
});

test("手指拉頭尾：預覽跟著看、後面自動補上、一次復原；輸出的畫面和長度都對", async ({ page, media }) => {
  test.setTimeout(120_000);
  const ramp = makeRamp(media.dir, "drag-ramp.mp4", 4);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([ramp, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await selectClip(page, 0);
  const pps = await zoomOf(page, 0, 4);
  const timecode = page.getByTestId("timecode");
  const scroll = () => page.getByTestId("timeline-scroller").evaluate((element) => element.scrollLeft);

  // 拉開頭：片段的結尾和後面那段留在原地，開頭跟著手指；預覽是新的第一格。
  const before = await spans(page);
  const drop = await touchDrag(page, page.getByTestId("clip-handle-start"), pps);
  await expect(page.getByTestId("resize-text")).toHaveText("片段長度 3.0 秒（短了 1.0 秒）");
  const during = await spans(page);
  expect(during[0]![0]! - before[0]![0]!).toBeGreaterThan(pps - 6);
  expect(during[0]![1]).toBe(before[0]![1]);
  expect(during[1]).toEqual(before[1]);
  await expect.poll(async () => Math.abs((await previewTime(page)) - 1), { message: "預覽是素材第 1 秒" }).toBeLessThan(0.06);
  expect(await scroll(), "拉的時候時間軸不會跟著捲").toBe(0);
  await expect(page.getByRole("button", { name: "復原" }), "放開之前不算改過").toBeDisabled();
  await drop();
  await expect(page.getByTestId("resize-text")).toBeHidden();
  await expect(page.getByText("/ 00:06:00")).toBeVisible();
  await expect(page.getByRole("button", { name: "復原：調整長短" })).toBeVisible();

  // 跳到這段的結尾，往左拉 0.5 秒；停在新的最後一格。
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await expect(timecode).toHaveText("00:03:00");
  await (await touchDrag(page, page.getByTestId("clip-handle-end"), -pps / 2))();
  await expect(page.getByText("/ 00:05:15")).toBeVisible();
  await expect(timecode).toHaveText("00:02:14");
  const [first, second] = await spans(page);
  expect(Math.abs(second![0]! - first![1]!), "後面那段接上來").toBeLessThanOrEqual(1);

  // 拉過頭會停在素材的結尾，說得出原因；被系統打斷的不算數。
  const over = await touchDrag(page, page.getByTestId("clip-handle-end"), pps * 1.2);
  await expect(page.getByTestId("resize-text")).toHaveText("片段長度 3.0 秒（長了 0.5 秒，原本的檔案就到這裡）");
  await over(true);
  await expect(page.getByTestId("resize-text")).toBeHidden();
  await expect(page.getByText("/ 00:05:15")).toBeVisible();

  // 鍵盤（外接鍵盤、旁白）也能調：一次一格。
  await page.getByTestId("clip-handle-end").press("ArrowRight");
  await expect(page.getByText("/ 00:05:16")).toBeVisible();
  await page.getByRole("button", { name: "復原：調整長短" }).click();
  await expect(page.getByText("/ 00:05:15")).toBeVisible();

  // 輸出：素材第 1～3.5 秒，接著藍色。
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  expect(Math.abs(probe(file).duration - 5.5)).toBeLessThan(0.1);
  for (const [at, wanted] of [[0.1, 1.1], [1.2, 2.2], [2.4, 3.4]] as const) {
    expect(Math.abs(averageColor(file, at)[1] / LEVEL_PER_SECOND - wanted), `輸出第 ${at} 秒是素材第 ${wanted} 秒`).toBeLessThan(0.12);
  }
  expect(averageColor(file, 2.7)[2]).toBeGreaterThan(200);
});

test("拉照片可以停久一點，手指靠邊會自己捲；疊在別的軌道上的只動自己；音樂接到片尾的沒有把手", async ({ page, media }) => {
  const photo = makePhoto(media.dir, "hold.jpg", "orange", 600, 800);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "加入");
  await page.getByTestId("add-photo-input").setInputFiles([photo]);
  await expect(clipButtons(page)).toHaveCount(2);
  // 縮小到手指拉得到的範圍夠長。
  await page.getByRole("button", { name: "縮小時間軸" }).click();
  await page.getByRole("button", { name: "縮小時間軸" }).click();
  await selectClip(page, 1);
  const pps = await zoomOf(page, 1, 3);
  await seekSeconds(page, 6);
  await (await touchDrag(page, page.getByTestId("clip-handle-end"), pps * 0.8))();
  await expect(page.getByText("/ 00:06:24")).toBeVisible();

  // 拉到畫面邊邊停著不動：時間軸自己往那邊捲，片段繼續變長；往回拉才停。
  const handle = page.getByTestId("clip-handle-end");
  const { x, width } = (await handle.boundingBox())!;
  const seconds = async () => Number(/片段長度 ([\d.]+) 秒/.exec((await page.getByTestId("resize-text").textContent())!)![1]);
  const edge = await touchDrag(page, handle, page.viewportSize()!.width - 20 - (x + width / 2));
  const first = await seconds();
  await expect.poll(seconds, { message: "一直變長" }).toBeGreaterThan(first + 2);
  await edge(true);
  await expect(page.getByText("/ 00:06:24")).toBeVisible();

  // 音樂比影片短、沒有接到片尾：拉它的開頭，結尾和主畫面都不動。
  const tool = await openSoundTool(page, "add-music");
  await tool.getByTestId("add-music-input").setInputFiles([makeMusic(media.dir, "tune.m4a", 600, 4)]);
  await expect(clipButtons(page)).toHaveCount(4);
  await selectClip(page, 2);
  await expect(page.getByTestId("music-panel")).toBeVisible();
  await expect(page.getByTestId("clip-handle-start")).toHaveCount(0);
  await page.getByTestId("music-panel").getByRole("switch").or(page.getByTestId("music-panel").getByRole("checkbox")).first().click();
  await expect(clipButtons(page)).toHaveCount(3);
  await toStart(page);
  await seekSeconds(page, 1);
  await selectClip(page, 2);
  // 「已加入…」的訊息浮在畫面下方，剛好蓋住這一列。
  await page.getByRole("button", { name: "關閉訊息" }).click();
  const before = await spans(page);
  await (await touchDrag(page, page.getByTestId("clip-handle-start"), pps * 0.5))();
  await expect.poll(() => clipButtons(page).nth(2).evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBeLessThan(before[2]![1]! - before[2]![0]! - pps * 0.4);
  await expect(page.getByText("/ 00:06:24")).toBeVisible();
});

test("跳到結尾、整支播完：預覽停在最後一格，不是一片黑；再按播放從頭開始", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([makeRamp(media.dir, "end-ramp.mp4", 4)]);
  await expect(clipButtons(page)).toHaveCount(1);
  const video = page.getByTestId("preview-video");
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:04:00");
  await expect(video).toBeVisible();
  await expect.poll(async () => Math.abs((await previewTime(page)) - (4 - 1 / 30)), { message: "素材的最後一格" }).toBeLessThan(0.02);

  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => previewTime(page)).toBeLessThan(1);
  await expect(page.getByTestId("timecode"), "播到最後").toHaveText("00:04:00", { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeVisible();
  await expect(video).toBeVisible();
  await expect.poll(async () => Math.abs((await previewTime(page)) - (4 - 1 / 30))).toBeLessThan(0.02);
});

test("捲到下面再點片段：預覽停到上方時，時間軸會自己露出來，兩頭的把手都點得到", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await page.getByRole("button", { name: "關閉訊息" }).click();
  await seekSeconds(page, 1);
  // 片段剛好在頁首下面：預覽捲出去了，選了片段之後它會停回上方。
  const clip = clipButtons(page).first();
  await clip.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().top - 110));
  await expect.poll(async () => Math.round((await clip.boundingBox())!.y)).toBeLessThan(140);
  await page.touchscreen.tap(...(await clip.evaluate((element) => {
    const { left, right, top, height } = element.getBoundingClientRect();
    return [(Math.max(0, left) + Math.min(innerWidth, right)) / 2, top + height / 2] as const;
  })));
  await expect(clip).toHaveAttribute("aria-pressed", "true");
  const onTop = await page.getByTestId("clip-handle-start").evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
  expect(onTop, "把手沒有被預覽蓋住").toBe(true);
});

test("把有字幕的地方剪掉：後面的字幕跟著往前、說出拿掉幾句，按復原就回來；沒連結影片時照樣是色塊", async ({ page }) => {
  await openSample(page);
  // 第一段 5 秒（字幕在 0.5～3.5 秒），第二段的字幕從 5.5 秒開始。
  const pps = await zoomOf(page, 0, 5);
  const caption = (text: string) => page.getByRole("button", { name: `字幕：${text}` });
  const start = async (text: string) => (await caption(text).boundingBox())!.x - (await clipButtons(page).first().boundingBox())!.x;
  await expect(clipButtons(page).first()).toContainText("IMG_0001.MOV");
  await expect(clipButtons(page).first().getByTestId("clip-strip")).toHaveCount(0);
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:15");
  const before = await start("搭船出海去");
  await selectClip(page, 0);
  // 拉開頭 3.8 秒：第一句整句不見，後面每一樣都往前 3.8 秒。
  for (let step = 0; step < 4; step += 1) await (await touchDrag(page, page.getByTestId("clip-handle-start"), pps * 0.95))();
  await expect(caption("第一天抵達澎湖")).toHaveCount(0);
  await expect(page.getByText("剪掉的地方有 1 句字幕，一起拿掉了（按復原就回來）。")).toBeVisible();
  expect(Math.abs(before - (await start("搭船出海去")) - pps * 3.8)).toBeLessThan(pps * 0.2);
  await page.getByRole("button", { name: "復原：調整長短" }).click();
  await expect(caption("第一天抵達澎湖")).toHaveCount(1);
});

test("播放、匯出時不搶解碼：縮圖先停下來；停住才接著畫", async ({ page, media }) => {
  await page.addInitScript(() => {
    const counted = window as unknown as { decoders: number };
    counted.decoders = 0;
    const Original = VideoDecoder;
    window.VideoDecoder = new Proxy(Original, { construct: (target, args) => {
      counted.decoders += 1;
      return Reflect.construct(target, args) as VideoDecoder;
    } });
  });
  const decoders = () => page.evaluate(() => (window as unknown as { decoders: number }).decoders);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.long]);
  await expect(clipButtons(page)).toHaveCount(1);
  await allDrawn(page, 0);
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => previewTime(page)).toBeGreaterThan(0.3);
  const atPlay = await decoders();
  await page.getByRole("button", { name: "放大時間軸" }).click();
  await page.waitForTimeout(1500);
  expect(await decoders(), "播放中沒有另外開解碼器").toBe(atPlay);
  await page.getByRole("button", { name: "暫停預覽" }).click();
  await expect.poll(decoders, { message: "停住之後接著畫" }).toBeGreaterThan(atPlay);
  await allDrawn(page, 0);
});

test("上次畫縮圖時網頁被關掉：這次先不畫、講清楚，按再試一次才畫", async ({ page, media }) => {
  await page.goto("./");
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem("cut.steps", JSON.stringify([{ kind: "strip", bytes: 5e8, what: "影片", detail: "", at: now - 3000, seen: now - 1000, busy: now - 1000, version: "test" }]));
  });
  // 記錄是「上一次的網頁」留下的：先離開這一頁再寫，才不會被正常離開的收尾清掉。
  await page.goto("./");
  await expect(page.getByText(/上次畫時間軸的縮圖的時候，網頁沒有正常結束/)).toBeVisible();
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  const note = page.getByTestId("strips-held");
  await expect(note).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(clipButtons(page).first().getByTestId("clip-strip")).not.toHaveAttribute("data-drawn", "");
  await expect(clipButtons(page).first()).toContainText("red.mp4");
  await note.getByRole("button", { name: "再試一次" }).click();
  await expect(note).toBeHidden();
  await allDrawn(page, 0);
});
