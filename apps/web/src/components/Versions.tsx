import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { sessionText } from "../state/session";
import { db, deleteVersion, MAX_VERSIONS, saveVersion, versionText, type VersionMeta } from "../state/storage";
import { mainVideoTrack } from "../media/plan";
import { toast } from "../lib/toast";
import { Button, Section } from "./ui";

function when(time: number): string {
  return new Date(time).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 同一支影片存好幾個剪法（例如長版、短版、直式），隨時換回去。只存剪輯內容，影片不會多存一份。 */
export function Versions({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const session = controller.session!;
  const versions = useLiveQuery(
    () => db.versions.where("projectKey").equals(session.key).toArray().then((all) => all.sort((a, b) => b.createdAt - a.createdAt)),
    [session.key],
    [] as VersionMeta[],
  );
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const title = name.trim() || `版本 ${versions.length + 1}`;
    setBusy(true);
    try {
      const result = await saveVersion({
        projectKey: session.key, name: title, createdAt: Date.now(), duration: view.duration, clips: mainVideoTrack(view)?.clips.length ?? 0, captions: view.captions.length,
      }, sessionText(session));
      if (result.saved) {
        setName("");
        toast(`已存成「${title}」。之後怎麼改都能回到這裡。`, "success");
      } else {
        toast(result.reason === "same" ? `內容和「${result.name}」一模一樣，不用再存。` : `最多存 ${MAX_VERSIONS} 個版本：先刪掉不要的（最舊的是「${result.name}」）。`, "info");
      }
    } catch {
      toast("存不了版本：手機空間不足，或正在用私密瀏覽。", "error");
    } finally {
      setBusy(false);
    }
  };

  const open = async (version: VersionMeta) => {
    const text = await versionText(version.id).catch(() => null);
    if (text === null) {
      toast("這個版本的內容不見了（可能被瀏覽器清掉）。", "error");
      return;
    }
    if (controller.replace({ label: `回到版本「${version.name}」`, text, kind: "restore" })) toast(`已換成「${version.name}」。按上方的「復原」可以回到剛才的樣子。`, "success");
  };

  const remove = (version: VersionMeta) => {
    if (!window.confirm(`刪掉「${version.name}」這個版本？\n（現在畫面上的內容不會變）`)) return;
    void deleteVersion(version.id);
  };

  return (
    <Section title={`版本${versions.length ? `（存了 ${versions.length} 個）` : "：存下現在的剪法"}`} testId="versions">
      <p>想試不同剪法（長版、短版、直式）時先存一個版本，之後隨時換回去。只存剪輯內容，影片不會多佔一份空間。</p>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder={`版本 ${versions.length + 1}`} maxLength={30} className="min-h-11 min-w-0 rounded-xl bg-slate-900 px-3 text-base text-slate-100" aria-label="版本名稱" />
        <Button disabled={busy} onClick={() => void save()}>存成版本</Button>
      </div>
      {versions.length ? (
        <ul className="divide-y divide-slate-800" aria-label="存過的版本">
          {versions.map((version) => (
            <li key={version.id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-slate-100">{version.name}</div>
                <div className="text-xs text-slate-400">{when(version.createdAt)}・{formatClock(version.duration)}・{version.clips} 段・{version.captions} 句字幕</div>
              </div>
              <Button aria-label={`換成 ${version.name}`} onClick={() => void open(version)}>換成這個</Button>
              <Button tone="ghost" aria-label={`刪除 ${version.name}`} onClick={() => remove(version)}>刪除</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
