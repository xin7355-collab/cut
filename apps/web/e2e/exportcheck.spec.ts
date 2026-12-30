import type { Page } from "@playwright/test";
import { makeFootage, SCENE, shake } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, fixture, nav, openCaptionTool, openProjectTool, openSample, openSoundTool, openTool, selectClip } from "./helpers";
import { areaColor, averageColor, band, downloadVideo, exportVideo, makeMusic, makePhoto, makeSoundVideo, makeVideo, maxGreen, probe, samples, test } from "./media";

/** 輸出前先檢查：問題是自己放進去的，找到的位置、修好之後輸出的影片都算得出來。 */

const card = (page: Page) => page.getByTestId("export-check");
const rows = (page: Page) => card(page).getByRole("list", { name: "要注意的地方" }).getByRole("listitem");
const total = (page: Page, clock: string) => expect(page.getByText(`/ ${clock}`)).toBeVisible();

async function open(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

/** 直的影片：3 秒紅、3 秒綠、3 秒藍。 */
const tall = (dir: string) => (["red", "green", "blue"] as const).map((color, index) => makeVideo(dir, `tall-${color}.mp4`, { color, tone: 440 * (index + 1), seconds: 3, width: 360, height: 640 }));

test("打開匯出頁就看得到：中間的黑畫面、照片停太久、字幕被按鈕擋住、音樂比影片長；看得到在哪、一次全部修好，輸出的影片真的好了", async ({ page, media }) => {
  test.setTimeout(240_000);
  await open(page, ...tall(media.dir));
  const adding = page.getByTestId("add-media");
  await adding.getByTestId("add-photo-input").setInputFiles([makePhoto(media.dir, "tall.png", "yellow", 360, 640)]);
  await expect(clipButtons(page)).toHaveCount(4);
  await selectClip(page, 3);
  await openTool(page, "速度");
  await page.getByLabel("停留多久").selectOption("10");
  await total(page, "00:19:00");
  const song = await openSoundTool(page, "add-music");
  await song.getByTestId("add-music-input").setInputFiles([makeMusic(media.dir, "long.m4a", 1000, 30)]);
  await expect(page.getByRole("button", { name: /^片段：long\.m4a/ })).toBeVisible();

  // 字幕故意放到最下面（App 的按鈕那裡）。
  await nav(page, "字幕").click();
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await openCaptionTool(page, "樣式");
  await page.getByRole("slider", { name: "與上下邊緣距離" }).fill("40");

  // 中間那段拿掉、不補位；照片複製一份再把最後那份刪掉補位：音樂還是原來那麼長。
  await nav(page, "時間軸").click();
  await selectClip(page, 1);
  await openTool(page, "剪接");
  await page.getByTestId("cut-tools").getByText("一格一格移、刪掉但留空隙").click();
  await page.getByRole("button", { name: "刪除（留空隙）" }).click();

  await nav(page, "匯出").click();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("找到 3 個要注意的地方。");
  await expect(rows(page)).toHaveText([/字幕會被 App 的按鈕擋住/, /0:03\.0 起有 3\.0 秒沒有畫面/, /停了 10\.0 秒/]);
  await expectNoHorizontalOverflow(page);

  // 看：直接到時間軸的那一秒，回來結果還在。
  await rows(page).nth(1).getByRole("button", { name: /^看：/ }).click();
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[34]:/);
  await expect(page.getByText("看完按下面的「匯出」回來，檢查的結果還在。")).toBeVisible();
  await nav(page, "匯出").click();
  await expect(rows(page)).toHaveCount(3);

  // 先修一個，剩下的一次修好；各自一步，可以復原。
  await rows(page).nth(1).getByRole("button", { name: /^往前補：/ }).click();
  await expect(rows(page)).toHaveCount(2);
  await card(page).getByRole("button", { name: "幫我修好 2 個（可復原）" }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(card(page).getByTestId("export-check-summary")).toHaveText(/^馬上看得出來的都沒問題/);
  await page.getByRole("button", { name: "復原：修好輸出前檢查找到的問題" }).click();
  await expect(rows(page)).toHaveCount(2);
  await card(page).getByRole("button", { name: "幫我修好 2 個（可復原）" }).click();
  await expect(rows(page)).toHaveCount(0);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 紅 3 秒、藍 3 秒、照片 10 秒：音樂跟著收短，後面沒有多出黑的。
  expect(probe(file).duration).toBeGreaterThan(15.9);
  expect(probe(file).duration).toBeLessThan(16.2);
  for (const [seconds, channel, name] of [[1, 0, "紅"], [3.5, 2, "藍"], [5.8, 2, "藍"], [15.8, 0, "黃"]] as const) {
    expect(averageColor(file, seconds)[channel], `第 ${seconds} 秒是${name}的，不是黑的`).toBeGreaterThan(150);
  }
  // 字幕（白字）從最下面移到按鈕上面。紅色的底：綠色只有字才有。
  const { height } = probe(file).streams.find((stream) => stream.codec_type === "video")!;
  const strip = (from: number, to: number) => maxGreen(file, 1, { x: 100, y: Math.round(from * height!), width: 520, height: Math.round((to - from) * height!) });
  expect(strip(0.84, 1), "App 的按鈕那裡沒有字").toBeLessThan(80);
  expect(strip(0.6, 0.82), "字幕在按鈕上面").toBeGreaterThan(180);
});

test("仔細檢查：全黑的、拍重複的、忽然沒聲音的都找得到；修好後自動再檢查一次；改過專案要重看時，看過的影片不用重看", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 數一數開了幾個影片解碼器：「不用重看」要真的沒有再解一次。
  await page.addInitScript(() => {
    const counted = window as unknown as { decoders: number };
    counted.decoders = 0;
    window.VideoDecoder = class extends VideoDecoder {
      constructor(init: VideoDecoderInit) {
        super(init);
        counted.decoders += 1;
      }
    };
  });
  const decoders = () => page.evaluate(() => (window as unknown as { decoders: number }).decoders);
  const pocket = makeFootage(media.dir, "pocket.mp4", { seconds: 7, move: shake(8), draw: "eq=brightness=-0.9:enable='gte(t,4)'" });
  const good = makeFootage(media.dir, "good.mp4", { seconds: 4, move: shake(8), place: 3 });
  const again = makeFootage(media.dir, "again.mp4", { seconds: 3, move: { x: "30+6*sin(t)", y: "10" }, place: 3 });
  await open(page, pocket, good, again);
  await nav(page, "匯出").click();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("馬上看得出來的都沒問題。再按一下，把整支看過、聽過一遍。");
  await card(page).getByRole("button", { name: "仔細檢查：看一遍、聽一遍" }).click();
  await expect(card(page).getByRole("progressbar", { name: "檢查的進度" })).toBeVisible();
  await expect(rows(page)).toHaveText([/整支都沒有聲音/, /0:0[34]\.[901] 起有 [23]\.[09] 秒幾乎全黑/, /第 3 段和第 2 段幾乎一樣/], { timeout: 90_000 });
  await expect(card(page).getByTestId("export-check-missed")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // 拍重複的要自己決定：不會被「一次修好」剪掉，只剩一個有把握的就不用那顆按鈕。
  await expect(card(page).getByRole("button", { name: /^幫我修好/ })).toHaveCount(0);
  await rows(page).nth(1).getByRole("button", { name: /^剪掉：/ }).click();
  await expect(rows(page)).toHaveText([/整支都沒有聲音/, /第 3 段和第 2 段幾乎一樣/], { timeout: 30_000 });
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("找到 2 個要注意的地方。");
  await rows(page).nth(1).getByRole("button", { name: /^剪掉第 3 段/ }).click();
  await expect(rows(page)).toHaveText([/整支都沒有聲音/], { timeout: 30_000 });

  // 去加聲音：直接帶到「聲音」那一組工具，看得到。
  await rows(page).getByRole("button", { name: /^去加聲音/ }).click();
  await expect(page.getByTestId("add-music").locator("summary").first()).toBeInViewport();
  const song = await openSoundTool(page, "add-music");
  await song.getByTestId("add-music-input").setInputFiles([makeMusic(media.dir, "short.m4a", 1000, 5)]);
  await expect(page.getByRole("button", { name: /^片段：short\.m4a/ }), "比影片短：自動接到片尾").toHaveCount(2);
  await nav(page, "匯出").click();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("專案改過了，再檢查一次比較保險（看過的影片不用重看）。");
  const before = await decoders();
  expect(before, "第一次要解影片來看").toBeGreaterThan(0);
  await card(page).getByRole("button", { name: "再檢查一次" }).click();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("✅ 看過、聽過一遍，沒有找到問題。", { timeout: 30_000 });
  expect(await decoders(), "第二次只聽聲音，影片沒有再解一次").toBe(before);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  expect(probe(file).duration).toBeGreaterThan(7.7);
  expect(probe(file).duration).toBeLessThan(8.3);
  const area = { x: SCENE.width / 2 - 200, y: 100, width: 400, height: 200 };
  for (const seconds of [0.5, 3.5, 4.5, 7.5]) expect(Math.max(...areaColor(file, seconds, area)), `第 ${seconds} 秒看得到東西`).toBeGreaterThan(40);
});

test("聲音：選原音又很小聲、音樂蓋過旁白，按一下就調好；輸出的檔案裡講話真的比音樂大", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 假的麥克風：一直有 600 Hz 的小聲講話（和音樂的 400 Hz 分得開，耳朵聽起來又一樣敏感）。
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const gain = context.createGain();
      gain.gain.value = 0.03;
      const oscillator = context.createOscillator();
      oscillator.frequency.value = 600;
      oscillator.connect(gain).connect(out);
      oscillator.start();
      return out.stream;
    };
  });
  await open(page, makeSoundVideo(media.dir, "calm.mp4", Float32Array.from({ length: 48_000 * 6 }, (_, index) => 0.002 * Math.sin((2 * Math.PI * 1000 * index) / 48_000))));

  await nav(page, "匯出").click();
  await page.getByLabel("聲音處理").selectOption("original");
  await card(page).getByRole("button", { name: "仔細檢查：看一遍、聽一遍" }).click();
  await expect(rows(page).first()).toHaveText(/整支很小聲/, { timeout: 60_000 });
  await rows(page).first().getByRole("button", { name: /^改成拉平音量/ }).click();
  await expect(page.getByLabel("聲音處理")).toHaveValue("level");
  await expect(card(page).getByText(/整支很小聲/)).toHaveCount(0);

  await nav(page, "時間軸").click();
  const recorder = await openSoundTool(page, "record-voice");
  await recorder.getByRole("button", { name: /^● 從/ }).click();
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[45]:/, { timeout: 30_000 });
  await page.getByRole("button", { name: "■ 停止錄音" }).click();
  await expect(page.getByRole("button", { name: /^片段：旁白/ })).toBeVisible({ timeout: 20_000 });
  const song = await openSoundTool(page, "add-music");
  await song.getByTestId("add-music-input").setInputFiles([makeMusic(media.dir, "loud.m4a", 400, 10)]);
  await page.getByRole("button", { name: /^片段：loud\.m4a/ }).click();
  await page.getByRole("slider", { name: "音量" }).fill("200");

  await nav(page, "匯出").click();
  await card(page).getByRole("button", { name: "再檢查一次" }).click();
  const drowned = rows(page).filter({ hasText: "音樂蓋過講話" });
  await expect(drowned).toHaveText(/音量從 200% 調到 \d+%/, { timeout: 60_000 });
  await drowned.getByRole("button", { name: /^音樂調小/ }).click();
  await expect(card(page).getByRole("progressbar")).toHaveCount(0, { timeout: 60_000 });
  await expect(card(page).getByText("音樂蓋過講話")).toHaveCount(0);

  await exportVideo(page, "720p");
  const sound = samples(await downloadVideo(page));
  const louder = 20 * Math.log10(band(sound, 1.5, 3.5, 600) / band(sound, 1.5, 3.5, 400));
  expect(louder, "講話比音樂大 12 dB 左右").toBeGreaterThan(10.5);
  expect(louder, "音樂還聽得到").toBeLessThan(14);
});

test("可以取消；影片沒連結時說清楚、不會說「沒問題」；只能檢視的專案不能修", async ({ page, media }) => {
  test.setTimeout(120_000);
  await open(page, media.long);
  await nav(page, "匯出").click();
  await card(page).getByRole("button", { name: "仔細檢查：看一遍、聽一遍" }).click();
  await card(page).getByRole("button", { name: "取消" }).click();
  await expect(card(page).getByRole("progressbar")).toHaveCount(0);
  await expect(card(page).getByRole("button", { name: "仔細檢查：看一遍、聽一遍" })).toBeEnabled();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText(/^馬上看得出來的都沒問題/);

  await openSample(page);
  await nav(page, "匯出").click();
  await expect(card(page).getByRole("button", { name: "仔細檢查：看一遍、聽一遍" })).toBeDisabled();
  await expect(card(page).getByTestId("export-check-summary")).toHaveText("馬上看得出來的都沒問題。影片連結好之後，可以再把整支看過、聽過一遍。");

  // 認不出版本的電腦專案只能檢視：照樣列出來，但是不能改。
  const project = JSON.parse(await fixture("vertical-23976.editkin.json")) as { schemaVersion?: number; tracks: { id: string; clips: { timelineStart: number }[] }[] };
  delete project.schemaVersion;
  project.tracks.find(({ id }) => id === "video-main")!.clips[1]!.timelineStart += 2;
  await nav(page, "專案").click();
  await page.getByTestId("file-input").setInputFiles({ name: "直的.editkin.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)) });
  await nav(page, "匯出").click();
  await expect(rows(page)).toHaveText([/字幕會被 App 的按鈕擋住/, /0:10\.1 起有 2\.0 秒沒有畫面/]);
  await expect(card(page)).toContainText("⛔ 找不到可辨識的 schemaVersion，只能檢視。");
  await expect(rows(page).getByRole("button"), "只能看，不能改").toHaveText(["看", "看"]);
});
