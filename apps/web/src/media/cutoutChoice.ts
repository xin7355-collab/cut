import type { AssetInput, EditCommand } from "@cut/editor-core";
import { chromaKeyJson, DEFAULT_KEYS, newMediaAsset, type AssetView, type Behind, type ChromaKey, type ClipView, type KeyScreen } from "@cut/project-adapter";
import type { PickedMedia } from "./addMedia";

/** 介面上的去背選項 ↔ 剪輯指令。純計算，Node 可測。 */

/** 人像用 AI 認人；綠幕、藍幕看布幕的顏色。 */
export type CutMethod = "none" | "person" | KeyScreen;

export const CUT_METHODS: ReadonlyArray<{ value: CutMethod; label: string }> = [
  { value: "none", label: "不去背" },
  { value: "person", label: "只留下人（AI 去背）" },
  { value: "green", label: "去掉綠幕" },
  { value: "blue", label: "去掉藍幕" },
];

export function cutMethodOf(clip: Pick<ClipView, "person" | "chroma">): CutMethod {
  return clip.person ? "person" : clip.chroma?.screen ?? "none";
}

/** 去背後第一次放的顏色：淺灰，深色、淺色的衣服都看得清楚。 */
export const FIRST_BEHIND: Behind = "#E2E8F0";

/** 換了去背的方式後，後面放什麼。原本選的盡量留著；主畫面後面沒有東西可以透出來，要先給一個。 */
function behindFor(method: CutMethod, current: Behind | null, main: boolean): Behind | null {
  if (method === "none") return null;
  // 「原本的背景弄模糊」要認得出人才做得到，綠幕沒有原本的背景。
  const kept = current === "blur" && method !== "person" ? null : current;
  return kept ?? (main ? (method === "person" ? "blur" : FIRST_BEHIND) : null);
}

/** 換去背的方式。screenColor：從畫面上抓到的布幕顏色，沒抓到用標準的綠、藍。 */
export function cutMethodCommands(clip: ClipView, method: CutMethod, main: boolean, screenColor: string | null = null): EditCommand[] {
  const key = method === "green" || method === "blue" ? { ...DEFAULT_KEYS[method], ...(screenColor ? { screenColor } : {}) } : null;
  return [
    ...(key ? [keyCommand(clip.id, key)] : clip.chroma ? [{ type: "set_clip_chroma_key" as const, clipId: clip.id }] : []),
    { type: "set_clip_own", clipId: clip.id, patch: { cutout: method === "person" ? "person" : null, behind: behindFor(method, clip.behind, main) } },
  ];
}

export function keyCommand(clipId: string, key: ChromaKey): EditCommand {
  return { type: "set_clip_chroma_key", clipId, settings: chromaKeyJson(key) };
}

const PHOTO = "photo:";

/** 「後面放什麼」目前是哪個選項。 */
export function behindChoiceOf(behind: Behind | null): string {
  if (behind === null) return "none";
  if (behind === "blur") return "blur";
  return typeof behind === "object" ? PHOTO + behind.asset : "color";
}

/** 選了某個選項要存的值。 */
export function behindFrom(choice: string): Behind | null {
  if (choice === "none") return null;
  if (choice === "blur") return "blur";
  return choice.startsWith(PHOTO) ? { asset: choice.slice(PHOTO.length) } : FIRST_BEHIND;
}

/** 「後面放什麼」有哪些可以選：專案裡有的照片都列出來（這段自己除外），不用再選一次檔案。 */
export function behindOptions(assets: readonly AssetView[], clip: Pick<ClipView, "assetId" | "behind">, method: CutMethod, main: boolean): Array<{ value: string; label: string }> {
  const used = typeof clip.behind === "object" ? clip.behind?.asset : undefined;
  const photos = assets.filter((asset) => asset.kind === "image" && !asset.isComposition && (asset.id !== clip.assetId || asset.id === used));
  return [
    ...(main ? [] : [{ value: "none", label: "不放（看得到下面的畫面）" }]),
    ...(method === "person" ? [{ value: "blur", label: "原本的背景，弄模糊" }] : []),
    { value: "color", label: "一個顏色" },
    ...photos.map((photo) => ({ value: PHOTO + photo.id, label: `照片：${photo.name}` })),
    ...(main ? [{ value: "none", label: "不放（黑色，或整支影片設定的背景）" }] : []),
  ];
}

export type BehindPhotoPlan = { ok: true; assetId: string; command: EditCommand } | { ok: false; error: string };

/** 從相簿選了一張照片放在後面：照片先加進專案，再設給這一段。 */
export function planBehindPhoto(clipId: string, { name, info }: PickedMedia, newId: () => string = () => globalThis.crypto.randomUUID()): BehindPhotoPlan {
  if (info.kind !== "image") return { ok: false, error: `「${name}」不是照片。要讓人出現在另一支影片前面：主畫面放那支影片，把人的影片用「疊加」的子母畫面疊上去，再去背。` };
  const assetId = `asset-${newId()}`;
  const asset = newMediaAsset({ id: assetId, name, kind: "image", duration: info.duration, width: info.width, height: info.height });
  return {
    ok: true,
    assetId,
    command: {
      type: "batch",
      label: "換背景：照片",
      commands: [{ type: "import_asset", asset: asset as unknown as AssetInput }, { type: "set_clip_own", clipId, patch: { behind: { asset: assetId } } }],
    },
  };
}
