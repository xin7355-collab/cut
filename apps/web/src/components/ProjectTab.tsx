import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  buildInventory, entityLabel, formatClock, PROJECT_MAX_BYTES, shapeReport, type ProjectView,
} from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { needsReview, type Session } from "../state/session";
import { db, deleteProject, type ProjectMeta } from "../state/storage";
import { copyText } from "../lib/share";
import { toast } from "../lib/toast";
import { Button, Card, Help, Stat } from "./ui";

const STATUS_TEXT = {
  known: "與 Editkin 0.15 相同的格式",
  newer: "比 Editkin 0.15 新的格式：手機只改看得懂的部分，其他原封保留",
  legacy: "Editkin 舊版格式：手機只改看得懂的部分",
  unknown: "看不出版本：只能檢視，不能修改",
} as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(time: number): string {
  return new Date(time).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ProjectTab({ controller, onStart }: { controller: SessionController; onStart: () => void }) {
  const { session, view } = controller;
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // 不設上限：清單只讀小小的 meta 表；藏起來的舊專案仍佔空間，使用者卻看不到、刪不掉。
  const projects = useLiveQuery(() => db.projects.orderBy("updatedAt").reverse().toArray(), [], [] as ProjectMeta[]);

  // 格式有疑慮時先停在這頁看相容性說明，沒問題就直接進時間軸。
  const proceed = (opened: Session | null) => {
    if (opened && !needsReview(opened)) onStart();
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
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
    if (!window.confirm(`從這台手機移除「${meta.name}」的修改紀錄？\n（不影響電腦或雲端上的原始檔案）`)) return;
    if (session?.key === meta.key) controller.close();
    await deleteProject(meta.key);
  };

  return (
    <div className="space-y-4">
      {session && view ? <CurrentProject controller={controller} view={view} onStart={onStart} /> : null}
      <Card>
        <h2 className="mb-1 text-lg font-semibold">{session ? "開啟其他專案" : "開啟 Editkin 專案"}</h2>
        <p className="mb-3 text-sm text-slate-400">選電腦上 Editkin 存的 <code className="text-slate-300">.editkin.json</code> 專案檔（先存到 iCloud 雲碟或傳到手機）。</p>
        <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" onChange={onFile} data-testid="file-input" />
        <div className="grid grid-cols-1 gap-2">
          <Button tone="primary" disabled={busy} onClick={() => fileInput.current?.click()}>{busy ? "讀取中…" : "選擇專案檔"}</Button>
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
                    <div className="text-xs text-slate-400">{formatDate(meta.updatedAt)}・{meta.editCount} 個修改・{formatBytes(meta.bytes)}</div>
                  </button>
                  <Button tone="ghost" aria-label={`移除 ${meta.name}`} onClick={() => void remove(meta)}>移除</Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Help summary="手機改完怎麼回到電腦？">
          <p>在「匯出」存成新檔（檔名會加上「接力」字樣，不會蓋掉原檔），到電腦上用 Editkin 的「開啟專案」打開它，再匯出 MP4。</p>
          <p>手機上沒有影片畫面（素材都在電腦裡），所以這裡是改字幕、切片段、排順序的「剪輯台」，不是播放器。</p>
          <p>目前只對照 Editkin 0.15 公開原始碼的格式驗證過；0.34 能不能直接打開還沒實測，電腦上的原檔請先留著。</p>
        </Help>
        <StorageNote controller={controller} />
      </Card>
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
        <h2 className="text-xl font-semibold" data-testid="project-name">{view.name}</h2>
        <div className="text-sm text-slate-400">{view.width}×{view.height}・{Number(view.fps.toFixed(3))} fps・{formatClock(view.duration)}</div>
      </div>
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <Stat label="片段" value={clips.length} />
        <Stat label="字幕" value={view.captions.length} />
        <Stat label="已修改" value={session.log.length} />
      </div>
      <div className="mb-3 space-y-1 text-sm" data-testid="compat">
        <p>{original.schemaStatus === "unknown" ? "⛔" : original.schemaStatus === "known" ? "✅" : "⚠️"} 格式：{STATUS_TEXT[original.schemaStatus]}（schemaVersion {original.schemaVersion ?? "無"}）</p>
        <p>{original.roundTripExact ? "✅ 原檔可以一字不差地還原" : `⚠️ 原檔排版和 Editkin 標準寫法不同（第 ${original.roundTripDifference?.line ?? "?"} 行起）；存檔後內容相同，空白換行可能不同`}</p>
        <p>{inventory.unknownTotal ? `⚠️ 有 ${inventory.unknownTotal} 種新版欄位，全部原封保留` : "✅ 沒有不認識的欄位"}</p>
        {limited ? <p>🔒 {limited} 個片段有動畫、鎖定或新版設定：只能移動或刪除，不能切開</p> : null}
        {view.editable.reasons.map((reason) => <p key={reason}>⛔ {reason}</p>)}
        {original.warnings.map((warning) => <p key={warning}>⚠️ {warning}</p>)}
      </div>
      <div className="grid grid-cols-1 gap-2">
        <Button tone="primary" onClick={onStart}>開始剪輯</Button>
        <Button tone="ghost" onClick={controller.close}>關閉這個專案</Button>
      </div>
      {unknownEntities.length ? (
        <div className="mt-3">
          <Help summary="新版欄位是哪些？">
            {unknownEntities.map((entity) => (
              <p key={entity.entity}>{entityLabel(entity.entity)}：{entity.unknown.map((stat) => stat.key).join("、")}</p>
            ))}
          </Help>
        </div>
      ) : null}
      <div className="mt-3">
        <Help summary="幫忙確認 Editkin 新版格式">
          <p>格式報告只有欄位名稱、型別和數量，<strong>沒有</strong>字幕文字、檔名、路徑或任何數值，可以放心傳給開發者，用來確認 Editkin 新版（0.31 以後）的檔案結構。</p>
          <Button onClick={() => void copyReport()}>複製格式報告</Button>
        </Help>
      </div>
    </Card>
  );
}

function StorageNote({ controller }: { controller: SessionController }) {
  return (
    <p className="mt-3 text-xs leading-relaxed text-slate-500">
      {controller.storageOk ? "修改會自動存在這台手機上" : "⚠️ 這台手機目前存不了資料，請盡快匯出"}
      {controller.persisted === false ? "（瀏覽器可能在空間不足時清掉；加入主畫面可降低機率）" : ""}
      ・版本 {__APP_VERSION__}
    </p>
  );
}
