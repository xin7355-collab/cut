export type SaveResult = "shared" | "downloaded" | "cancelled";

/**
 * 把檔案交給 iPhone 的分享選單（可選「儲存到檔案」、AirDrop、雲端硬碟）。
 * 必須在點擊事件裡同步呼叫（中間不能 await），否則 Safari 會因為「不是使用者操作」拒絕分享。
 * 刻意不帶 title：iOS 同時收到 title 與檔案時，常常只送出文字、把檔案丟掉。
 */
export async function saveFile(text: string, fileName: string): Promise<SaveResult> {
  return shareFiles([new File([text], fileName, { type: "application/json" })]);
}

/**
 * 好幾個檔案一起交給分享選單的總大小上限。Safari 打開選單前會把每個檔案整個讀進記憶體、再複製一份
 * （WebKit 的 ShareDataReader.cpp），太大的話網頁會被系統關掉；超過就一個一個分享。
 */
export const SHARE_TOGETHER_BYTES = 200 * 1024 * 1024;

/** 影片也走同一條路：iPhone 分享選單裡選「儲存影片」就存進相簿。 */
export async function shareFiles(files: File[]): Promise<SaveResult> {
  if (typeof navigator.canShare === "function" && navigator.canShare({ files })) {
    try {
      await navigator.share({ files });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
      // 其他錯誤（例如權限）退回下載，不讓使用者卡住。
    }
  }
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  return "downloaded";
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
