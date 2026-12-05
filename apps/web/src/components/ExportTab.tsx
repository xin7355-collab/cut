import type { SessionController } from "../state/useSession";
import { exportSession, hasChanges, needsExport } from "../state/session";
import { saveFile } from "../lib/share";
import { toast } from "../lib/toast";
import { Button, Card, Help, Stat } from "./ui";

export function ExportTab({ controller }: { controller: SessionController }) {
  const session = controller.session!;
  const changed = hasChanges(session);
  const pending = needsExport(session);
  const revision = session.history.present.revision;
  const preview = exportSession(session);

  // 必須在點擊當下同步準備好檔案再呼叫分享：中間有 await，Safari 會判定不是使用者操作而拒絕。
  const save = () => {
    const doc = session.history.present;
    const file = exportSession(session);
    void saveFile(file.text, file.fileName).then((result) => {
      if (result === "cancelled") return;
      controller.markExported(doc, file.fileName);
      toast(result === "shared" ? "已交給分享選單：選「儲存到檔案」存到 iCloud 雲碟。" : `已下載「${file.fileName}」。`, "success");
    });
  };

  const backup = () => {
    void saveFile(session.originalText, session.fileName).then((result) => {
      if (result !== "cancelled") toast("原始檔已交出（內容與當初開啟時完全相同）。", "success");
    });
  };

  const reset = () => {
    if (!window.confirm("把專案還原成剛開啟時的樣子？\n（可以按上方的「復原」再改回來）")) return;
    controller.reset();
  };

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">存回電腦</h2>
        <p className="text-sm text-slate-400">存成新檔，用電腦上的 Editkin 打開後匯出 MP4。</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Stat label="修改" value={`${session.log.length} 個`} />
        <Stat label="版本號" value={typeof revision === "number" ? `${revision} → ${revision + 1}` : "—"} />
      </div>
      <div className="rounded-xl bg-slate-800/50 p-3 text-sm">
        <div className="text-xs text-slate-400">新檔名</div>
        <div className="break-all font-medium" data-testid="export-name">{preview.fileName}</div>
      </div>
      <Button tone="primary" className="w-full" disabled={!changed} onClick={save}>{changed && !pending ? "再存一份" : "儲存修改後的專案檔"}</Button>
      {!changed ? <p className="text-sm text-slate-400">還沒有修改，不需要存檔。</p>
        : pending ? <p className="text-sm text-amber-300">有修改還沒存出：存出後才帶得回電腦。</p>
        : <p className="text-sm text-emerald-300">✅ 目前的修改已存出：{session.exported?.fileName}</p>}
      {session.log.length ? (
        <Help summary={`看修改紀錄（${session.log.length}）`}>
          <ol className="list-decimal space-y-1 pl-5">
            {[...session.log].reverse().slice(0, 50).map((entry, index) => (
              <li key={`${entry.at}-${index}`}>{entry.label}<span className="ml-2 text-xs text-slate-500">{new Date(entry.at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}</span></li>
            ))}
          </ol>
        </Help>
      ) : null}
      <Help summary="回到電腦的步驟">
        <ol className="list-decimal space-y-1 pl-5">
          <li>按上面的按鈕，選「儲存到檔案」，存到 iCloud 雲碟（或 Google 雲端硬碟）。</li>
          <li>到電腦上打開 Editkin，用「開啟專案」選這個新檔（檔名有「接力」字樣）。</li>
          <li>確認沒問題後，在 Editkin 匯出 MP4。</li>
        </ol>
        <p>新檔不會蓋掉電腦上的原檔。影片素材仍用電腦上原本的位置；換了電腦的話，Editkin 會請你重新連結素材。</p>
        <p>手機只改字幕、片段位置與長度；調色、特效、新版功能等設定一個字都不動。</p>
      </Help>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={backup}>另存原始檔</Button>
        <Button tone="danger" disabled={!changed} onClick={reset}>還原到原始檔</Button>
      </div>
    </Card>
  );
}
