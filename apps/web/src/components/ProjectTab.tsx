import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  buildInventory, createPhoneProject, defaultPhoneProjectName, entityLabel, formatClock, PROJECT_MAX_BYTES, safeFileStem, shapeReport, usableFrames,
  type ProjectView,
} from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { needsReview, type Session } from "../state/session";
import { db, deleteProject, type ProjectMeta } from "../state/storage";
import { forgetMedia, linkMedia, type MediaInfo } from "../media/library";
import { deleteMediaCopies, saveMediaCopies, useCopyUsage } from "../media/mediaCopies";
import { forgetPostDraft } from "../media/postText";
import { formatBytes } from "../lib/format";
import { copyText } from "../lib/share";
import { startupCrashReport } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { FilePickButton, MediaNotice } from "./media";
import { Button, Card, Help, Stat } from "./ui";

const STATUS_TEXT = {
  known: "與 Editkin 0.15 相同的格式",
  newer: "比 Editkin 0.15 新的格式：手機只改看得懂的部分，其他原封保留",
  legacy: "Editkin 舊版格式：手機只改看得懂的部分",
  unknown: "看不出版本：只能檢視，不能修改",
} as const;

function formatDate(time: number): string {
  return new Date(time).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ProjectTab({ controller, onStart }: { controller: SessionController; onStart: () => void }) {
  const { session, view } = controller;
  const [busy, setBusy] = useState(false);
  // 不設上限：清單只讀小小的 meta 表；藏起來的舊專案仍佔空間，使用者卻看不到、刪不掉。
  const projects = useLiveQuery(() => db.projects.orderBy("updatedAt").reverse().toArray(), [], [] as ProjectMeta[]);
  const copies = useCopyUsage();

  // 格式有疑慮時先停在這頁看相容性說明，沒問題就直接進時間軸。
  const proceed = (opened: Session | null) => {
    if (opened && !needsReview(opened)) onStart();
  };

  const openFile = async ([file]: File[]) => {
    if (!file) return;
    // 先看大小再讀：選錯成影片檔時，整個讀進來會讓 iPhone 記憶體爆掉。
    if (file.size > PROJECT_MAX_BYTES) {
      toast(`「${file.name}」有 ${formatBytes(file.size)}，不像 Editkin 專案檔（.editkin.json）。請改選專案檔。`, "error");
      return;
    }
    setBusy(true);
    try {
      proceed(await controller.openText(file.name, await file.text()));
    } catch (error) {
      toast(`讀不到這個檔案：${error instanceof Error ? error.message : String(error)}。請確認檔案已下載到手機（iCloud 雲碟的檔案要先點開下載）。`, "error");
    } finally {
      setBusy(false);
    }
  };

  const openSample = async () => {
    setBusy(true);
    try {
      const { default: text } = await import("../../../../tests/fixtures/penghu-trip.editkin.json?raw");
      proceed(await controller.openText("澎湖旅遊紀錄（範例）.editkin.json", text));
    } finally {
      setBusy(false);
    }
  };

  const resume = async (key: string) => {
    setBusy(true);
    try {
      if (await controller.resume(key)) onStart();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (meta: ProjectMeta) => {
    const detail = meta.origin === "phone" ? "（相簿裡的影片不會被刪掉）" : "（不影響電腦或雲端上的原始檔案）";
    const stored = copies.bySession.get(meta.key);
    const copyNote = stored ? `\n存在這支手機的影片副本（${formatBytes(stored)}）也會一起刪掉。` : "";
    if (!window.confirm(`從這台手機移除「${meta.name}」的修改紀錄？\n${detail}${copyNote}`)) return;
    if (session?.key === meta.key) controller.close();
    forgetMedia(meta.key);
    forgetPostDraft(meta.key);
    await deleteProject(meta.key);
    await deleteMediaCopies(meta.key, false).catch((error: unknown) => {
      // 專案已經刪掉了：副本沒刪成的，下次打開 App 時會自動收掉，不會一直佔空間。
      toast(`專案已移除，但影片副本沒刪成（${error instanceof Error ? error.message : String(error)}）：下次打開 App 時會自動清掉。`, "info");
    });
  };

  return (
    <div className="space-y-4">
      {session && view ? <CurrentProject controller={controller} view={view} onStart={onStart} /> : null}
      <NewPhoneProject controller={controller} onStart={onStart} />
      <Card>
        <h2 className="mb-1 text-lg font-semibold">{session ? "開啟其他專案" : "開啟 Editkin 專案"}</h2>
        <p className="mb-3 text-sm text-slate-400">選電腦上 Editkin 存的 <code className="text-slate-300">.editkin.json</code> 專案檔（先存到 iCloud 雲碟或傳到手機）。</p>
        <div className="grid grid-cols-1 gap-2">
          <FilePickButton accept=".json,application/json" what="專案檔" multiple={false} tone="primary" disabled={busy} onFiles={openFile} testId="file-input">
            {busy ? "讀取中…" : "選擇專案檔"}
          </FilePickButton>
          <Button disabled={busy} onClick={() => void openSample()}>用範例專案試試看</Button>
        </div>
        {projects.length ? (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-300">這台手機上改過的專案</h3>
            <ul className="divide-y divide-slate-800 overflow-hidden rounded-xl bg-slate-800/40">
              {projects.map((meta) => (
                <li key={meta.key} className="flex items-center gap-2 px-3 py-2">
                  <button type="button" className="min-h-11 flex-1 text-left" onClick={() => void resume(meta.key)} disabled={busy}>
                    <div className="font-medium">{meta.name}{session?.key === meta.key ? <span className="ml-2 text-xs text-amber-400">編輯中</span> : null}</div>
                    <div className="text-xs text-slate-400">
                      {formatDate(meta.updatedAt)}・{meta.editCount} 個修改・{formatBytes(meta.bytes)}
                      {copies.bySession.get(meta.key) ? `・影片副本 ${formatBytes(copies.bySession.get(meta.key)!)}` : ""}
                    </div>
                  </button>
                  <Button tone="ghost" aria-label={`移除 ${meta.name}`} onClick={() => void remove(meta)}>移除</Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Help summary="手機改完怎麼回到電腦？">
          <p>在「匯出」存成新檔（檔名會加上「接力」字樣，不會蓋掉原檔），到電腦上用 Editkin 的「開啟專案」打開它，再匯出 MP4。</p>
          <p>影片素材在電腦裡，所以手機上預設沒有畫面；如果同樣的影片也在這支手機上，打開專案後可以連結它們，就能預覽、直接在手機輸出 MP4。</p>
          <p>目前只對照 Editkin 0.15 公開原始碼的格式驗證過；0.34 能不能直接打開還沒實測，電腦上的原檔請先留著。</p>
        </Help>
        <CrashRecord />
        <StorageNote controller={controller} />
      </Card>
    </div>
  );
}

/** 這次打開時發現上次網頁沒有正常結束（lib/stepGuard.ts）：通知會消失，這裡一直留到下次重新整理，方便複製給開發者。 */
function CrashRecord() {
  const report = startupCrashReport();
  if (!report) return null;
  const copy = () => void copyText(report).then((ok) => toast(ok ? "已複製：回報問題時貼上（不含檔名和影片內容）。" : "這個瀏覽器不允許複製：長按上面的文字選取後複製。", ok ? "success" : "error"));
  return (
    <div className="mt-3">
      <Help summary="上次網頁沒有正常結束的紀錄">
        <p>回報「會跳掉」的問題時，把這段貼給開發者：只有版本、手機瀏覽器、當時在做什麼，不含檔名和影片內容。</p>
        <pre className="select-text whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-2 text-xs text-slate-300" data-testid="crash-report">{report}</pre>
        <Button onClick={copy}>複製診斷資訊</Button>
      </Help>
    </div>
  );
}

function CurrentProject({ controller, view, onStart }: { controller: SessionController; view: ProjectView; onStart: () => void }) {
  const session = controller.session!;
  const original = session.original;
  const inventory = useMemo(() => buildInventory(original.doc), [original.doc]);
  const clips = view.tracks.flatMap((track) => track.clips);
  const limited = clips.filter((clip) => !clip.analysis.canRetime).length;
  const unknownEntities = inventory.entities.filter((entity) => entity.unknown.length);

  const copyReport = async () => {
    const ok = await copyText(shapeReport(original, inventory));
    toast(ok ? "已複製格式報告（只有欄位名稱與數量，沒有任何內容）。" : "這個瀏覽器不允許複製，請改用 Safari。", ok ? "success" : "error");
  };

  return (
    <Card>
      <div className="mb-3">
        <div className="text-xs text-slate-400">目前專案</div>
        <ProjectName controller={controller} name={view.name} />
        <div className="text-sm text-slate-400">{view.width}×{view.height}・{Number(view.fps.toFixed(3))} fps・{formatClock(view.duration)}</div>
      </div>
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <Stat label="片段" value={clips.length} />
        <Stat label="字幕" value={view.captions.length} />
        <Stat label="已修改" value={session.log.length} />
      </div>
      {session.origin === "phone" ? (
        <div className="mb-3 space-y-2 text-sm">
          <p className="text-slate-300">📱 在這支手機上用影片建立（Editkin 0.15 格式）</p>
          <MediaNotice sessionKey={session.key} view={view} />
        </div>
      ) : (
      <div className="mb-3 space-y-1 text-sm" data-testid="compat">
        <p>{original.schemaStatus === "unknown" ? "⛔" : original.schemaStatus === "known" ? "✅" : "⚠️"} 格式：{STATUS_TEXT[original.schemaStatus]}（schemaVersion {original.schemaVersion ?? "無"}）</p>
        <p>{original.roundTripExact ? "✅ 原檔可以一字不差地還原" : `⚠️ 原檔排版和 Editkin 標準寫法不同（第 ${original.roundTripDifference?.line ?? "?"} 行起）；存檔後內容相同，空白換行可能不同`}</p>
        <p>{inventory.unknownTotal ? `⚠️ 有 ${inventory.unknownTotal} 種新版欄位，全部原封保留` : "✅ 沒有不認識的欄位"}</p>
        {limited ? <p>🔒 {limited} 個片段有動畫、鎖定或新版設定：只能移動或刪除，不能切開</p> : null}
        {view.editable.reasons.map((reason) => <p key={reason}>⛔ {reason}</p>)}
        {original.warnings.map((warning) => <p key={warning}>⚠️ {warning}</p>)}
      </div>
      )}
      <div className="grid grid-cols-1 gap-2">
        <Button tone="primary" onClick={onStart}>開始剪輯</Button>
        <Button tone="ghost" onClick={controller.close}>關閉這個專案</Button>
      </div>
      <CopiesHelp sessionKey={session.key} />
      {unknownEntities.length ? (
        <div className="mt-3">
          <Help summary="新版欄位是哪些？">
            {unknownEntities.map((entity) => (
              <p key={entity.entity}>{entityLabel(entity.entity)}：{entity.unknown.map((stat) => stat.key).join("、")}</p>
            ))}
          </Help>
        </div>
      ) : null}
      {session.origin === "file" && clips.length ? (
        <div className="mt-3">
          <Help summary="影片也在這支手機上？">
            <p>選同樣的影片（照檔名自動配對）就能預覽畫面、直接在手機輸出 MP4。影片只在這支手機上處理，不會上傳。</p>
            <MediaNotice sessionKey={session.key} view={view} />
          </Help>
        </div>
      ) : null}
      {session.origin === "file" ? (
      <div className="mt-3">
        <Help summary="幫忙確認 Editkin 新版格式">
          <p>格式報告只有欄位名稱、型別和數量，<strong>沒有</strong>字幕文字、檔名、路徑或任何數值，可以放心傳給開發者，用來確認 Editkin 新版（0.31 以後）的檔案結構。</p>
          <Button onClick={() => void copyReport()}>複製格式報告</Button>
        </Help>
      </div>
      ) : null}
    </Card>
  );
}

/** 專案名稱：輸出的影片、封面照片的檔名也用它，所以要改得到。 */
function ProjectName({ controller, name }: { controller: SessionController; name: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 text-xl font-semibold [overflow-wrap:anywhere]" data-testid="project-name">{name}</h2>
        <Button tone="ghost" onClick={() => setDraft(name)}>改名</Button>
      </div>
    );
  }
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        // 改名失敗（空白）時留在輸入框，讓使用者接著改。
        if (draft.trim() === name || controller.edit({ type: "rename_project", name: draft })) setDraft(null);
      }}
    >
      <input value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus maxLength={80} className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 text-base" aria-label="專案名稱" />
      <Button type="submit" tone="primary">好</Button>
      <Button tone="ghost" onClick={() => setDraft(null)}>取消</Button>
    </form>
  );
}

/** 影片副本佔多少空間、怎麼只刪副本（專案留著）。沒有副本時不顯示。 */
function CopiesHelp({ sessionKey }: { sessionKey: string }) {
  const stored = useCopyUsage().bySession.get(sessionKey) ?? 0;
  const [busy, setBusy] = useState(false);
  if (!stored) return null;
  const drop = async () => {
    if (!window.confirm(`刪掉存在這支手機裡的影片副本（${formatBytes(stored)}）？\n相簿裡的原始影片不受影響；之後要預覽或輸出時，要重新選一次影片。`)) return;
    setBusy(true);
    try {
      await deleteMediaCopies(sessionKey, true);
      toast("已刪掉這個專案的影片副本。", "success");
    } catch (error) {
      toast(`刪不掉影片副本：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3">
      <Help summary={`影片副本佔了 ${formatBytes(stored)}`}>
        <p>選過的影片在這個網站裡多存了一份，重新整理或關掉 App 後才不用重選；相簿裡的原檔不受影響。同一支影片用在好幾個專案只存一份。</p>
        <p>移除專案時副本會一起刪掉。只想省空間、專案留著：按下面的按鈕，之後要預覽或輸出時再重選影片。</p>
        <Button tone="ghost" className="w-full" disabled={busy} onClick={() => void drop()}>{busy ? "刪除中…" : "只刪影片副本"}</Button>
      </Help>
    </div>
  );
}

interface Problem {
  name: string;
  reason: string;
}

/** 從相簿選影片 → 逐支讀取 → 建立 Editkin 格式的新專案 → 直接進時間軸。不能用的影片講清楚是哪幾支、為什麼。 */
function NewPhoneProject({ controller, onStart }: { controller: SessionController; onStart: () => void }) {
  const [progress, setProgress] = useState<string | null>(null);

  const create = async (files: File[]) => {
    setProgress("準備讀取影片…");
    try {
      const { probeFiles, undecodableHint } = await import("../media/probe");
      const outcomes = await probeFiles(files, (done, total) => setProgress(`讀取影片 ${Math.min(done + 1, total)}／${total}…`));
      const usable: Array<{ file: File; info: MediaInfo }> = [];
      const problems: Problem[] = [];
      for (const outcome of outcomes) {
        const name = outcome.file.name;
        if ("error" in outcome) problems.push({ name, reason: outcome.error });
        else if (outcome.info.kind === "image") problems.push({ name, reason: "這是照片：先用影片建立專案，再到「時間軸」的「加入」加照片。" });
        else if (outcome.info.kind !== "video") problems.push({ name, reason: "這是聲音檔，不是影片。" });
        else if (!outcome.info.videoDecodable) problems.push({ name, reason: undecodableHint(outcome.info.videoCodec) });
        else if (usableFrames(outcome.info.duration) < 1) problems.push({ name, reason: "影片太短（不到 1/30 秒）。" });
        else usable.push(outcome);
      }
      const describe = (list: Problem[]) => list.length === 1
        ? `「${list[0]!.name}」不能用：${list[0]!.reason}`
        : `${list.length} 支不能用：${list.map((problem) => problem.name).join("、")}。第一支的原因：${list[0]!.reason}`;
      if (!usable.length) {
        toast(`沒有可以用的影片。${describe(problems)}`, "error");
        return;
      }
      const now = new Date();
      const name = defaultPhoneProjectName(now);
      const project = createPhoneProject(usable.map(({ file, info }) => ({ name: file.name, duration: info.duration, width: info.width, height: info.height })), { name, now });
      const opened = await controller.openText(`${safeFileStem(name)}.editkin.json`, project.text, "phone");
      if (!opened) return;
      const entries = project.assetIds.map((assetId, index) => [assetId, usable[index]!] as const);
      linkMedia(opened.key, entries);
      // 背景存一份在手機的網站空間：重新整理或關掉 App 後不用重選。
      saveMediaCopies(opened.key, entries);
      onStart();
      if (problems.length) toast(`已加入 ${usable.length} 支影片。${describe(problems)}`, "error");
      else toast(`已加入 ${usable.length} 支影片，照選的順序排好了。`, "success");
    } catch (error) {
      toast(`建立專案失敗：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setProgress(null);
    }
  };

  return (
    <Card>
      <h2 className="mb-1 text-lg font-semibold">用手機裡的影片剪輯</h2>
      <p className="mb-3 text-sm text-slate-400">從相簿選影片（可以一次選好幾支，照選的順序排），剪好直接在手機輸出 MP4、存回相簿。不用電腦，影片也不會上傳。</p>
      <FilePickButton accept="video/*" what="影片" tone="primary" className="w-full" disabled={progress !== null} onFiles={create} testId="video-input">
        {progress ?? "選擇影片"}
      </FilePickButton>
      <div className="mt-3">
        <Help summary="需要什麼手機？要多久？">
          <p>iPhone 的 Safari，iOS 26 以上可以輸出有聲音的影片；iOS 16.4～18 只能輸出沒有聲音的影片（那些版本的瀏覽器還不能編碼聲音）。</p>
          <p>影片是在手機上一格一格處理的，長度越長、畫質越高越久；還沒有在實機量過速度，輸出時畫面會顯示預估剩餘時間。</p>
          <p>選的影片會在這個網站裡存一份（只在這支手機，不上傳），重新整理或關掉 App 後不用重選。會多佔一份手機空間：移除專案時一起刪掉，也可以在專案頁只刪副本。</p>
          <p>選檔、讀取、存副本的時候螢幕會保持亮著（加到主畫面的 App 要 iOS 18.4 以上）。萬一存到一半被打斷（關掉 App、手機空間滿了），存好的部分會留著：重新選同一支影片，會從中斷的地方接著存。</p>
          <p>私密瀏覽或手機空間不夠時存不了，那時重新整理後要重選一次（會照檔名自動配對）。</p>
        </Help>
      </div>
    </Card>
  );
}

function StorageNote({ controller }: { controller: SessionController }) {
  return (
    <p className="mt-3 text-xs leading-relaxed text-slate-400">
      {controller.storageOk ? "修改會自動存在這台手機上" : "⚠️ 這台手機目前存不了資料，請盡快匯出"}
      {controller.persisted === false ? "（瀏覽器可能在空間不足時清掉；加入主畫面可降低機率）" : ""}
      ・版本 {__APP_VERSION__}・
      <a href={`${import.meta.env.BASE_URL}third-party-licenses.txt`} target="_blank" rel="noopener" className="inline-block py-2 underline underline-offset-2">第三方授權</a>
    </p>
  );
}
