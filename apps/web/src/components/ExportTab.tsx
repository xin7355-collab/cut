import type { ComponentProps } from "react";
import { clipsEditkinRejects } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { mosaicUsed } from "../media/mosaicEdit";
import { exportSession, hasChanges, needsExport } from "../state/session";
import { saveFile } from "../lib/share";
import { toast } from "../lib/toast";
import { PostText } from "./PostText";
import { Button, Card, Help, Stat } from "./ui";
import { VideoExport } from "./VideoExport";

interface ExportTabProps extends Pick<ComponentProps<typeof VideoExport>, "onShow" | "onTool"> {
  controller: SessionController;
}

export function ExportTab({ controller, onShow, onTool }: ExportTabProps) {
  const session = controller.session!;
  const view = controller.view!;
  const phone = session.origin === "phone";
  const changed = hasChanges(session);
  const pending = needsExport(session);
  const revision = session.history.present.revision;
  const preview = exportSession(session);
  // 手機建立的專案本身就是新作品：沒改過也能存成專案檔。
  const canSave = changed || phone;
  const timed = view.tracks.some((track) => track.clips.some((clip) => clip.timing));
  const voiced = view.tracks.some((track) => track.clips.some((clip) => clip.voice));
  const rejected = clipsEditkinRejects(session.history.present).length;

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
    const question = phone ? "把專案改回剛選好影片時的樣子？" : "把專案還原成剛開啟時的樣子？";
    if (!window.confirm(`${question}\n（可以按上方的「復原」再改回來）`)) return;
    controller.reset();
  };

  return (
    <Card className="space-y-4">
      <VideoExport controller={controller} view={view} onShow={onShow} onTool={onTool} />
      <PostText controller={controller} view={view} />
      <hr className="border-slate-800" />
      <section className="space-y-4" aria-labelledby="project-export-title">
        <div>
          <h2 id="project-export-title" className="text-lg font-semibold">{phone ? "存成專案檔（選用）" : "存回電腦"}</h2>
          <p className="text-sm text-slate-400">
            {phone ? "之後有電腦時，可以用 Editkin 打開這個檔案接著剪。" : "存成新檔，用電腦上的 Editkin 打開後匯出 MP4。"}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Stat label="修改" value={`${session.log.length} 個`} />
          <Stat label="版本號" value={typeof revision === "number" ? `${revision} → ${revision + 1}` : "—"} />
        </div>
        <div className="rounded-xl bg-slate-800/50 p-3 text-sm">
          <div className="text-xs text-slate-400">新檔名</div>
          <div className="break-all font-medium" data-testid="export-name">{preview.fileName}</div>
        </div>
        {timed ? (
          <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-100" data-testid="speed-warning">
            {rejected
              ? `有 ${rejected} 段放慢或定格後比原本的影片長：電腦版 Editkin 會說檔案有問題、打不開。要在電腦上接著剪，請先把這幾段的速度改回 1 倍；要保留效果，請用上面的「輸出影片」。`
              : "變速、倒轉只有掌鏡看得懂：電腦版 Editkin 打開會變回原速、片段後面的影片會不一樣。要保留效果，請用上面的「輸出影片」。"}
          </p>
        ) : null}
        {mosaicUsed(view) ? (
          <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-100" data-testid="mosaic-warning">馬賽克只有掌鏡看得到：電腦版 Editkin 打開、輸出的影片都沒有遮。要遮好的影片，請用上面的「輸出影片」。</p>
        ) : null}
        {voiced ? (
          <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-100" data-testid="voice-warning">變聲只有掌鏡聽得到：電腦版 Editkin 打開、輸出的影片都是原本的聲音。不想讓人認出聲音的話，請用上面的「輸出影片」。</p>
        ) : null}
        <Button tone={phone ? "neutral" : "primary"} className="w-full" disabled={!canSave} onClick={save}>
          {canSave && session.exported?.doc === session.history.present ? "再存一份" : phone ? "儲存專案檔" : "儲存修改後的專案檔"}
        </Button>
        {!canSave ? <p className="text-sm text-slate-400">還沒有修改，不需要存檔。</p>
          : session.exported?.doc === session.history.present ? <p className="text-sm text-emerald-300">✅ 目前的修改已存出：{session.exported.fileName}</p>
          : pending && !phone ? <p className="text-sm text-amber-300">有修改還沒存出：存出後才帶得回電腦。</p>
          : phone ? <p className="text-sm text-slate-400">不存也沒關係：修改會自動存在這支手機上。</p>
          : null}
        {session.log.length ? (
          <Help summary={`看修改紀錄（${session.log.length}）`}>
            <ol className="list-decimal space-y-1 pl-5">
              {[...session.log].reverse().slice(0, 50).map((entry, index) => (
                <li key={`${entry.at}-${index}`}>{entry.label}<span className="ml-2 text-xs text-slate-400">{new Date(entry.at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}</span></li>
              ))}
            </ol>
          </Help>
        ) : null}
        <Help summary={phone ? "在電腦上接著剪" : "回到電腦的步驟"}>
          {phone ? (
            <>
              <p>專案檔是 Editkin 0.15 的格式，只記剪輯內容，不含影片本身。</p>
              <p>在電腦上用 Editkin 打開後，用重新連結素材指到同樣的影片檔（檔名相同）。和 Editkin 新版（0.34）的相容性還沒實測，影片請另外保留。</p>
            </>
          ) : (
            <>
              <ol className="list-decimal space-y-1 pl-5">
                <li>按上面的按鈕，選「儲存到檔案」，存到 iCloud 雲碟（或 Google 雲端硬碟）。</li>
                <li>到電腦上打開 Editkin，用「開啟專案」選這個新檔（檔名有「接力」字樣）。</li>
                <li>確認沒問題後，在 Editkin 匯出 MP4。</li>
              </ol>
              <p>新檔不會蓋掉電腦上的原檔。影片素材仍用電腦上原本的位置；換了電腦的話，Editkin 會請你重新連結素材。</p>
              <p>手機只改字幕、片段位置與長度；調色、特效、新版功能等設定一個字都不動。</p>
            </>
          )}
        </Help>
        <div className={`grid gap-2 ${phone ? "grid-cols-1" : "grid-cols-2"}`}>
          {phone ? null : <Button onClick={backup}>另存原始檔</Button>}
          <Button tone="danger" disabled={!changed} onClick={reset}>{phone ? "回到剛選好影片時" : "還原到原始檔"}</Button>
        </div>
      </section>
    </Card>
  );
}
