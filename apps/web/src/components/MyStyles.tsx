import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { db, type SavedStyle } from "../state/storage";
import { describeStyle, PART_LABELS, styleCommands, styleOf, type StylePart } from "../media/myStyle";
import { toast } from "../lib/toast";
import { Button, Section } from "./ui";

const PARTS: readonly StylePart[] = ["caption", "color", "transition"];

/** 把現在的字幕樣式、濾鏡、轉場存成一組，之後（別的專案也可以）一次套用。 */
export function MyStyles({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const styles = useLiveQuery(() => db.styles.toArray().then((all) => all.sort((a, b) => b.createdAt - a.createdAt)), [], [] as SavedStyle[]);
  const current = useMemo(() => styleOf(view), [view]);
  const [name, setName] = useState("");
  const [skip, setSkip] = useState<ReadonlySet<StylePart>>(new Set());

  const save = async () => {
    const title = name.trim() || `我的風格 ${styles.length + 1}`;
    try {
      await db.styles.put({ ...current, id: globalThis.crypto.randomUUID(), name: title, createdAt: Date.now() });
      setName("");
      toast(`已存成「${title}」：${describeStyle(current)}。`, "success");
    } catch {
      toast("存不了：手機空間不足，或正在用私密瀏覽。", "error");
    }
  };

  const apply = (style: SavedStyle) => {
    const wanted = new Set(PARTS.filter((part) => style[part] && !skip.has(part)));
    const { command, skipped } = styleCommands(view, style.name, style, wanted);
    if (!command) {
      toast("沒有可以套用的東西：上面的勾都拿掉了，或這個專案不能改。", "info");
      return;
    }
    if (controller.edit(command)) toast(`已套用「${style.name}」${skipped ? `；${skipped} 段鎖住了或有動畫，沒有改` : ""}。`, "success");
  };

  const remove = (style: SavedStyle) => {
    if (!window.confirm(`刪掉「${style.name}」這個風格？\n（已經套用過的影片不會變）`)) return;
    void db.styles.delete(style.id);
  };

  const toggle = (part: StylePart) => {
    const next = new Set(skip);
    if (!next.delete(part)) next.add(part);
    setSkip(next);
  };

  return (
    <Section title="我的風格（字幕樣式＋濾鏡＋轉場）" testId="my-styles">
      {styles.length ? (
        <>
          <fieldset className="flex flex-wrap gap-x-4">
            <legend className="text-xs text-slate-400">套用哪些</legend>
            {PARTS.map((part) => (
              <label key={part} className="flex min-h-11 items-center gap-2">
                <input type="checkbox" className="h-5 w-5 accent-amber-400" checked={!skip.has(part)} onChange={() => toggle(part)} />{PART_LABELS[part]}
              </label>
            ))}
          </fieldset>
          <ul className="divide-y divide-slate-800" aria-label="存過的風格">
            {styles.map((style) => (
              <li key={style.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-slate-100">{style.name}</div>
                  <div className="text-xs text-slate-400">{describeStyle(style)}</div>
                </div>
                <Button aria-label={`套用 ${style.name}`} onClick={() => apply(style)}>套用</Button>
                <Button tone="ghost" aria-label={`刪除 ${style.name}`} onClick={() => remove(style)}>刪除</Button>
              </li>
            ))}
          </ul>
        </>
      ) : <p>把這支影片的字幕樣式（含逐字變色）、濾鏡、轉場記下來，下一支影片一次套用。</p>}
      <div className="space-y-2 border-t border-slate-700/60 pt-3">
        <p>這支影片現在：{describeStyle(current)}。</p>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder={`我的風格 ${styles.length + 1}`} maxLength={30} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-base text-slate-100" aria-label="風格名稱" />
        <Button className="w-full" disabled={PARTS.every((part) => !current[part])} onClick={() => void save()}>存成我的風格</Button>
      </div>
    </Section>
  );
}
