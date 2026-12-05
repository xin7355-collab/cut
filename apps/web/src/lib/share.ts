export type SaveResult = "shared" | "downloaded" | "cancelled";

/**
 * 把檔案交給 iPhone 的分享選單（可選「儲存到檔案」、AirDrop、雲端硬碟）。
 * 必須在點擊事件裡同步呼叫（中間不能 await），否則 Safari 會因為「不是使用者操作」拒絕分享。
 * 刻意不帶 title：iOS 同時收到 title 與檔案時，常常只送出文字、把檔案丟掉。
 */
export async function saveFile(text: string, fileName: string): Promise<SaveResult> {
  return shareFile(new File([text], fileName, { type: "application/json" }));
}

/** 影片也走同一條路：iPhone 分享選單裡選「儲存影片」就存進相簿。 */
export async function shareFile(file: File): Promise<SaveResult> {
  const fileName = file.name;
  if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
      // 其他錯誤（例如權限）退回下載，不讓使用者卡住。
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
