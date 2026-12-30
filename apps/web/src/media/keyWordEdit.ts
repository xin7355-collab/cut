import type { EditCommand } from "@cut/editor-core";
import type { CaptionView, ProjectView } from "@cut/project-adapter";
import { markedSpans } from "./captionMarks";
import { pickKeyWords } from "./keyWords";

/** 有重點字的是哪幾句；字改過、對不到的不算。 */
export const markedCaptions = (view: ProjectView) => view.captions.filter(({ text, marks }) => markedSpans(text, marks).length > 0);

/** 幫還沒有重點字的句子挑；已經有的不動（可能是自己點的）。captions 是挑到的那幾句；都沒有挑到是 null。 */
export function pickCommand(view: ProjectView): { command: EditCommand; captions: CaptionView[] } | null {
  const own = new Set(markedCaptions(view));
  const words = pickKeyWords(view.captions.map(({ text }) => text));
  const picked = view.captions.flatMap((caption, index) => (words[index]!.length && !own.has(caption) ? [{ caption, marks: words[index]! }] : []));
  if (!picked.length) return null;
  const commands = picked.map(({ caption, marks }): EditCommand => ({ type: "set_caption_own", captionId: caption.id, patch: { marks } }));
  return { command: { type: "batch", label: "自動挑重點字", commands }, captions: picked.map(({ caption }) => caption) };
}

/** 重點字全部拿掉（顏色、大小的設定留著）；本來就沒有是 null。 */
export function clearCommand(view: ProjectView): EditCommand | null {
  const commands = view.captions.filter(({ marks }) => marks.length).map(({ id }): EditCommand => ({ type: "set_caption_own", captionId: id, patch: { marks: null } }));
  return commands.length ? { type: "batch", label: "拿掉重點字", commands } : null;
}
