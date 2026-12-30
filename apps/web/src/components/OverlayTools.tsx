import { useRef, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import type { Selection, Span } from "../state/selection";
import { planOverlay } from "../media/addOverlay";
import type { Cover } from "../media/hideTitle";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { addSticker, addTitle, STICKERS, TITLE_TEMPLATES, type AddedTitle } from "../media/titleStyles";
import { measureText } from "../media/titles";
import { toast } from "../lib/toast";
import { FindingPerson, useFindPerson, warnTooHidden } from "./HideTitle";
import { FilePickButton } from "./media";
import { Button, Choice, Help, Section } from "./ui";

const TYPED = "typed";

/**
 * 疊在畫面上面的東西：標題字卡、貼圖、圖片（Logo、浮水印）、子母畫面。
 * 加上去就選起來、預覽停在看得到它的那一刻，接著在面板或直接在預覽上拖著調。
 */
export function OverlayTools({ controller, view, playhead, linked, onAdded }: {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  /** 主畫面有連結影片：圖片、影片要存在這支手機，電腦專案沒連結影片時不能加。 */
  linked: boolean;
  onAdded: (selection: Selection, span: Span) => void;
}) {
  const disabled = !view.editable.timeline;
  return (
    <div className="space-y-2">
      <AddTitle controller={controller} view={view} playhead={playhead} disabled={disabled} onAdded={onAdded} />
      <AddSticker controller={controller} view={view} playhead={playhead} disabled={disabled} onAdded={onAdded} />
      {linked ? <AddPicture controller={controller} view={view} playhead={playhead} disabled={disabled} onAdded={onAdded} /> : null}
      {disabled ? <p className="text-sm text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
    </div>
  );
}

interface AddProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  disabled: boolean;
  onAdded: (selection: Selection, span: Span) => void;
}

function addGraphic({ controller, onAdded }: AddProps, { command, id, span }: AddedTitle): boolean {
  if (!controller.edit(command)) return false;
  onAdded({ kind: "graphic", id }, span);
  return true;
}

function AddTitle(props: AddProps) {
  const { view, playhead, disabled } = props;
  const [template, setTemplate] = useState(TITLE_TEMPLATES[0]!.id);
  const [words, setWords] = useState("");
  const { find, finding } = useFindPerson(props.controller, view, playhead);
  const chosen = TITLE_TEMPLATES.find((item) => item.id === template)!;
  const off = disabled || finding;
  const add = (target: ProjectView, cover: Cover | null = null) => {
    const added = addTitle(target, chosen, words, { playhead, cover, measure: measureText });
    if (!addGraphic(props, added)) return;
    setWords("");
    warnTooHidden(cover, added.box, target);
  };
  return (
    <Section title="標題字卡、價格、聯絡資訊、文字浮水印" testId="add-title" busy={finding}>
      <Choice label="範本" value={template} disabled={off} onChange={setTemplate} options={TITLE_TEMPLATES.map(({ id, label }) => ({ value: id, label }))} />
      <label className="block">
        <span className="mb-1 block text-xs text-slate-400">文字（可以換行；留空就用範例的字）</span>
        <textarea value={words} placeholder={chosen.text} disabled={off} rows={2} onChange={(event) => setWords(event.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-base disabled:opacity-50" aria-label="新字卡的文字" />
      </label>
      <Button
        tone="primary"
        className="w-full"
        disabled={off}
        onClick={() => {
          if (chosen.under) void find(({ cover, view: now }) => add(now, cover));
          else add(view);
        }}
      >
        {chosen.when === "playhead" ? "在播放頭加上字卡" : chosen.when === "ending" ? "在片尾加上字卡" : "加上文字浮水印"}
      </Button>
      {finding ? <FindingPerson /> : null}
      <p className="text-xs text-slate-400">{chosen.under ? "字在背景和人中間，人會擋住一點點字：先把播放頭移到看得到人的地方。字少、字大最好看。" : "加上去之後可以改字、顏色、大小、動畫，也可以直接在上面的預覽按住拖動。"}</p>
    </Section>
  );
}

function AddSticker(props: AddProps) {
  const { view, playhead, disabled } = props;
  const [sticker, setSticker] = useState(STICKERS[0]!.value);
  const [typed, setTyped] = useState("");
  const emoji = sticker === TYPED ? typed.trim() : sticker;
  return (
    <Section title="貼圖" testId="add-sticker">
      <Choice label="哪一個" value={sticker} disabled={disabled} onChange={setSticker} options={[...STICKERS, { value: TYPED, label: "自己打（用鍵盤的表情符號）" }]} />
      {sticker === TYPED ? (
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">按鍵盤上的 🌐 或 😀 切到表情符號</span>
          <input value={typed} maxLength={16} disabled={disabled} onChange={(event) => setTyped(event.target.value)} className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-2 text-base" aria-label="自己打的貼圖" />
        </label>
      ) : null}
      <Button tone="primary" className="w-full" disabled={disabled || !emoji} onClick={() => addGraphic(props, addSticker(view, emoji, { playhead, measure: measureText }))}>在播放頭加上貼圖</Button>
    </Section>
  );
}

function AddPicture({ controller, view, playhead, disabled, onAdded }: AddProps) {
  const session = controller.session!;
  const [length, setLength] = useState<"short" | "whole">("short");
  const [busy, setBusy] = useState<string | null>(null);
  // 讀檔要幾秒：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };

  const add = async (files: File[], what: string) => {
    setBusy(`準備讀取${what}…`);
    try {
      const { usable, failed } = await readPicked(files.slice(0, 1), () => setBusy(`讀取${what}…`));
      const picked = usable[0];
      if (!picked) {
        toast(`讀不到這個檔案。${describeProblems(failed)}`, "error");
        return;
      }
      const plan = planOverlay(latest.current.view, { name: picked.file.name, info: picked.info }, { playhead: latest.current.playhead, whole: length === "whole" });
      if (!plan.ok) {
        toast(plan.error, "error");
        return;
      }
      // 失敗時 controller 會顯示原因；沒加成功就不連結、不存副本。
      if (!controller.edit(plan.command)) return;
      rememberMedia(session.key, [[plan.assetId, picked]]);
      onAdded({ kind: "clip", id: plan.clipId }, plan.span);
    } catch (error) {
      toast(`加入${what}時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const off = disabled || busy !== null;
  return (
    <Section title="圖片、Logo 浮水印、子母畫面" testId="add-overlay" busy={busy !== null}>
      <Choice label="圖片顯示多久" value={length} disabled={off} onChange={setLength} options={[{ value: "short", label: "從播放頭開始 4 秒" }, { value: "whole", label: "整支影片都顯示（Logo、浮水印）" }]} />
      <div className="grid grid-cols-2 gap-2">
        <FilePickButton accept="image/*" what="圖片" multiple={false} disabled={off} onFiles={(files) => add(files, "圖片")} testId="overlay-image-input">＋ 疊圖片</FilePickButton>
        <FilePickButton accept="video/*" what="影片" multiple={false} disabled={off} onFiles={(files) => add(files, "影片")} testId="overlay-video-input">＋ 疊影片</FilePickButton>
      </div>
      {busy ? <p className="text-slate-400" role="status">{busy}</p> : null}
      <Help summary="子母畫面、去背的 Logo">
        <p>疊影片：從播放頭開始，另一支影片縮小放在角落（子母畫面），大小、位置、圓角或圓形都可以改。加進來時是靜音的，要聲音再調大。</p>
        <p>Logo 用去背的 PNG 最好看：背景透明的地方會看得到底下的影片。</p>
        <p>同一時間最多疊兩支影片，再多 iPhone 會解不動。檔案只在這支手機上處理、不會上傳。</p>
      </Help>
    </Section>
  );
}
