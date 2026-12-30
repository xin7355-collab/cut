import type { EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView, VoiceKind } from "@cut/project-adapter";
import { soundRole } from "./plan";

/** 變聲：哪些片段可以變、整支一起變（規則，Node 可測）。聲音怎麼變在 voiceChange.ts。 */

/** 影片、旁白有人聲可以變；照片沒有聲音，音樂、音效不變。 */
export function hasVoice(view: ProjectView, clip: ClipView): boolean {
  const asset = view.assetById.get(clip.assetId);
  return asset !== undefined && asset.kind !== "image" && soundRole(asset) === "voice";
}

/** 整支影片有人聲的片段。疊在上面的影片也算：調大聲之後，輸出聽得到，漏掉就會有一段是原本的聲音。 */
export const voicedClips = (view: ProjectView): ClipView[] => view.tracks.flatMap(({ clips }) => clips).filter((clip) => hasVoice(view, clip));

/** 這些片段都變成 voice（null 是原本的聲音）。locked：在電腦上鎖住、變不了的有幾段。 */
export function changeVoices(clips: readonly ClipView[], voice: VoiceKind | null): { commands: EditCommand[]; locked: number } {
  const open = clips.filter(({ analysis }) => analysis.canMove);
  return {
    commands: open.filter((clip) => clip.voice !== voice).map(({ id }) => ({ type: "set_clip_own", clipId: id, patch: { voice } })),
    locked: clips.length - open.length,
  };
}
