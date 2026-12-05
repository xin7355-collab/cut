import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav } from "./helpers";
import { averageColor, downloadVideo, exportVideo, test } from "./media";

/** 網站空間（OPFS）media 資料夾裡的檔名：影片副本實際存在哪。 */
async function copyFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await root.getDirectoryHandle("media");
    } catch {
      return [];
    }
    const names: string[] = [];
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    return names.sort();
  });
}

/** 在「專案」頁用手機裡的影片建立新專案（建好會跳到時間軸），再回「專案」頁看副本的狀態。 */
async function createPhoneProject(page: Page, files: string[]) {
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
  await nav(page, "專案").click();
}

const copyNote = (page: Page) => page.getByTestId("media-notice").getByTestId("media-copy-note");

/** 打開專案後（在時間軸）：影片自動連結好，預覽有畫面；「專案」頁寫著都已連結。 */
async function expectAllLinked(page: Page, count: number) {
  await expect(page.getByTestId("preview-video")).toHaveAttribute("src", /^blob:/);
  await nav(page, "專案").click();
  await expect(page.getByTestId("media-notice")).toContainText(`${count} 支影片都已連結`);
}
const recentProjects = (page: Page) => page.getByRole("listitem").filter({ hasText: "手機剪輯" });

test("影片副本：選的影片存一份在手機，重新整理後打開專案不用重選、直接輸出；移除專案時副本一起刪", async ({ page, media }) => {
  test.setTimeout(150_000);
  await page.goto("./");
  await createPhoneProject(page, [media.red, media.blue]);
  await expect(copyNote(page)).toContainText("已存一份在這支手機");
  expect(await copyFiles(page)).toHaveLength(2);
  await expect(recentProjects(page)).toContainText("影片副本");
  await expect(page.getByText(/^› ?影片副本佔了/)).toBeVisible();

  await page.reload();
  await recentProjects(page).getByRole("button", { name: /^手機剪輯/ }).click();
  await expectAllLinked(page, 2);
  await expectNoHorizontalOverflow(page);

  // 從副本輸出：畫面顏色對，代表副本是完整的影片、讀得出每一格。
  const done = await exportVideo(page, "720p");
  await expect(done).toContainText("1280×720");
  const file = await downloadVideo(page);
  const [r1, g1, b1] = averageColor(file, 1);
  expect(r1 > 180 && g1 < 60 && b1 < 60, `第 1 秒是紅色（實際 ${[r1, g1, b1]}）`).toBe(true);
  const [r2, g2, b2] = averageColor(file, 4.5);
  expect(b2 > 180 && r2 < 60 && g2 < 60, `第 4.5 秒是藍色（實際 ${[r2, g2, b2]}）`).toBe(true);

  await nav(page, "專案").click();
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toMatch(/影片副本（[\d.]+ (?:B|KB|MB|GB)）也會一起刪掉/);
    void dialog.accept();
  });
  await page.getByRole("button", { name: /^移除 手機剪輯/ }).click();
  await expect(recentProjects(page)).toHaveCount(0);
  await expect.poll(() => copyFiles(page)).toEqual([]);
});

test("影片副本：同一支影片用在兩個專案只存一份；只刪其中一個的副本，另一個不受影響", async ({ page, media }) => {
  await page.goto("./");
  await createPhoneProject(page, [media.red]);
  await expect(copyNote(page)).toContainText("已存一份在這支手機");
  await createPhoneProject(page, [media.red]);
  await expect(copyNote(page)).toContainText("已存一份在這支手機");
  expect(await copyFiles(page), "同一支影片只存一份").toHaveLength(1);

  // 目前打開的是第二個專案：只刪它的副本。
  await page.getByText(/影片副本佔了/).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "只刪影片副本" }).click();
  await expect(page.getByText("已刪掉這個專案的影片副本。")).toBeVisible();
  expect(await copyFiles(page), "第一個專案還在用，檔案留著").toHaveLength(1);
  await expect(recentProjects(page)).toHaveCount(2);
  await expect(recentProjects(page).filter({ hasText: "影片副本" })).toHaveCount(1);

  // 重新整理：第二個（最新的，在最上面）要重選；第一個直接連結。
  await page.reload();
  await recentProjects(page).first().getByRole("button", { name: /^手機剪輯/ }).click();
  await expect(page.getByTestId("media-notice")).toContainText("已連結 0／1 支影片");
  await expect(copyNote(page)).toContainText("選好後會存一份在這支手機");
  await nav(page, "專案").click();
  await recentProjects(page).nth(1).getByRole("button", { name: /^手機剪輯/ }).click();
  await expectAllLinked(page, 1);
});

test("影片副本：手機的網站空間不夠時不存，說清楚原因；這次照樣能剪", async ({ page, media }) => {
  await page.addInitScript(() => {
    StorageManager.prototype.estimate = async () => ({ usage: 0, quota: 50 * 1024 * 1024 });
  });
  await page.goto("./");
  await createPhoneProject(page, [media.red]);
  const failed = page.getByTestId("media-notice").getByTestId("media-copy-failed");
  await expect(failed).toContainText("1 支沒存成：red.mp4");
  await expect(failed).toContainText("網站空間不夠");
  // 寫出要留給輸出影片的量，不然「還能用 50 MB、這支才幾 KB」看起來很矛盾。
  await expect(failed).toContainText("另外要留 256 MB 給輸出影片");
  await expect(failed).toContainText("重新整理後這支要重選");
  expect(await copyFiles(page)).toEqual([]);
  // 時間軸上也提醒一聲（細節在「專案」頁），影片這次照樣能預覽。
  await nav(page, "時間軸").click();
  await expect(page.getByTestId("media-copy-progress")).toContainText("1 支影片沒存成副本");
  await expect(page.getByTestId("preview-video")).toHaveAttribute("src", /^blob:/);
});

test("影片副本：上次寫到一半被關掉的檔、資料庫沒記到的檔，下次打開 App 自動清掉；存好的不動", async ({ page, media }) => {
  await page.goto("./");
  await createPhoneProject(page, [media.red]);
  await expect(copyNote(page)).toContainText("已存一份在這支手機");
  const kept = await copyFiles(page);
  expect(kept).toHaveLength(1);

  // 模擬上次寫到一半網頁就被關掉：資料庫記著「寫入中」（一分鐘沒更新），檔案只寫了一點；另外一個沒有紀錄的檔。
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("media", { create: true });
    for (const name of ["v1-999-deadbeef", "leftover"]) {
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await (handle as unknown as { createWritable(): Promise<WritableStreamDefaultWriter & { write(data: BufferSource): Promise<void>; close(): Promise<void> }> }).createWritable();
      await writable.write(new Uint8Array(10));
      await writable.close();
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("cut-media");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction("files", "readwrite");
        transaction.objectStore("files").put({ fileKey: "v1-999-deadbeef", name: "half.MOV", type: "video/quicktime", size: 999, status: "copying", updatedAt: Date.now() - 60_000 });
        transaction.oncomplete = () => {
          request.result.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  });
  expect(await copyFiles(page)).toHaveLength(3);
  await page.reload();
  await expect.poll(() => copyFiles(page), { timeout: 15_000 }).toEqual(kept);
  await recentProjects(page).getByRole("button", { name: /^手機剪輯/ }).click();
  await expectAllLinked(page, 1);
});
