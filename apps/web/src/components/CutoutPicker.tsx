import { useState } from "react";
import type { EditCommand } from "@cut/editor-core";
import { hexRgb, isScreenColor, KEY_RANGES, type ChromaKey, type ClipView, type KeyScreen, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { screenColorOf } from "../media/cutout";
import { behindChoiceOf, behindFrom, behindOptions, CUT_METHODS, cutMethodCommands, cutMethodOf, keyCommand, planBehindPhoto, type CutMethod } from "../media/cutoutChoice";
import { useMedia } from "../media/library";
import { readPicked, rememberMedia } from "../media/pickedFiles";
import { segmentOf, sourceTimeAt } from "../media/plan";
import { sampleMedia } from "../media/samples";
import { toast } from "../lib/toast";
import type { ClipPlace } from "./ClipPanel";
import { FilePickButton } from "./media";
import { Button, Choice, ColorField, FoldArrow, Help, RangeSlider } from "./ui";

const SCREEN_NAMES: Record<KeyScreen, string> = { green: "綠幕", blue: "藍幕" };
/** 抓布幕顏色時畫面縮到多小：要看得出布幕佔哪裡，不需要細節。 */
const SAMPLE_BOX = { width: 160, height: 160 };

/** 綠幕的微調：範圍比 Editkin 允許的窄，手指比較好調；超出的值照樣顯示。 */
const SLIDERS = [
  { key: "similarity", label: "去掉多少", min: 0, max: 0.3, step: 0.005 },
  { key: "softness", label: "邊緣柔和", min: KEY_RANGES.softness.min, max: 0.3, step: 0.005 },
  { key: "edgeBias", label: "邊緣往內（＋）、往外（－）", min: KEY_RANGES.edgeBias.min, max: KEY_RANGES.edgeBias.max, step: 0.005 },
  { key: "despill", label: "去掉沾到身上的布幕顏色", min: 0, max: 1, step: 0.02 },
] as const;

/** 去背（只留下人、綠幕、藍幕）和後面要放什麼。 */
export function CutoutPicker({ controller, view, clip, place, playhead }: { controller: SessionController; view: ProjectView; clip: ClipView; place: ClipPlace; playhead: number }) {
  const session = controller.session!;
  const media = useMedia(session.key);
  const [busy, setBusy] = useState<string | null>(null);
  const main = place === "main";
  const method = cutMethodOf(clip);
  const disabled = !clip.analysis.canMove || busy !== null;
  const run = (label: string, ...commands: EditCommand[]) => controller.edit({ type: "batch", label, commands });

  /** 播放頭那一格（不在這一段裡就看正中間）的布幕是什麼顏色；還沒連結影片、看不出來是 null。 */
  const findScreen = async (screen: KeyScreen): Promise<string | null> => {
    const linked = media.get(clip.assetId);
    if (!linked) return null;
    const inside = playhead >= clip.start && playhead < clip.end;
    const [sample] = await sampleMedia(linked, [sourceTimeAt(segmentOf(clip), inside ? playhead : (clip.start + clip.end) / 2, 1 / view.fps)], SAMPLE_BOX);
    return sample ? screenColorOf(sample.pixels, sample.width, sample.height, screen) : null;
  };

  /** 抓布幕的顏色，再交給 use；抓不到就講清楚接下來怎麼做。 */
  const withScreen = async (screen: KeyScreen, use: (color: string | null) => void) => {
    setBusy("看布幕的顏色中…");
    try {
      const color = await findScreen(screen);
      if (!color) toast(`這一格看不出${SCREEN_NAMES[screen]}在哪裡：把播放頭移到看得到布幕的地方，再按「從畫面抓布幕的顏色」。`, "info");
      use(color);
    } catch (error) {
      toast(`讀這一格畫面時出錯（${error instanceof Error ? error.message : String(error)}）。可以再試一次；一直失敗的話，到「專案」重新選擇影片。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const choose = (next: CutMethod) => {
    const label = next === "none" ? "不去背" : next === "person" ? "去背：只留下人" : `去背：去掉${SCREEN_NAMES[next]}`;
    if (next === "green" || next === "blue") void withScreen(next, (color) => run(label, ...cutMethodCommands(clip, next, main, color)));
    else run(label, ...cutMethodCommands(clip, next, main));
  };

  const addPhoto = async (files: File[]) => {
    setBusy("讀取照片中…");
    try {
      const { usable, failed } = await readPicked(files, () => undefined);
      const picked = usable[0];
      const plan = picked ? planBehindPhoto(clip.id, { name: picked.file.name, info: picked.info }) : { ok: false as const, error: `「${failed[0]!.name}」讀不到：${failed[0]!.reason}` };
      if (!plan.ok) toast(plan.error, "error");
      else if (controller.edit(plan.command)) rememberMedia(session.key, [[plan.assetId, picked!]]);
    } catch (error) {
      toast(`加照片時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  if (clip.side) return <p className="rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300">並排的片段不能去背：先到「並排」拆開，去背之後的人才有地方放。</p>;

  return (
    <div className="space-y-3" data-testid="cutout-picker">
      <Choice panel label="去背" value={method} disabled={disabled} options={CUT_METHODS} onChange={choose} />
      {method === "person" ? <p className="text-xs text-slate-400">第一次用要下載約 11 MB（之後不用）；在這支手機上算，畫面不會上傳。輸出會比較久。</p> : null}
      {method === "none" ? null : (
        <>
          <Choice
            panel
            label="後面放"
            value={behindChoiceOf(clip.behind)}
            disabled={disabled}
            options={behindOptions(view.assets, clip, method, main)}
            onChange={(choice) => run("去背後面放的東西", { type: "set_clip_own", clipId: clip.id, patch: { behind: behindFrom(choice) } })}
          />
          {behindChoiceOf(clip.behind) === "color" ? (
            <ColorField label="後面的顏色" value={clip.behind as string} disabled={disabled} onCommit={(color) => run("去背後面的顏色", { type: "set_clip_own", clipId: clip.id, patch: { behind: color as `#${string}` } })} />
          ) : null}
          <FilePickButton accept="image/*" multiple={false} what="照片" disabled={disabled} onFiles={addPhoto} testId="behind-photo-input" className="w-full">從相簿選照片放在後面</FilePickButton>
        </>
      )}
      {busy ? <p className="text-sm text-slate-400" role="status">{busy}</p> : null}
      {clip.chroma ? (
        <KeyTools
          key={clip.chroma.screen}
          chroma={clip.chroma}
          disabled={disabled}
          onFind={() => void withScreen(clip.chroma!.screen, (color) => {
            if (color && color !== clip.chroma!.screenColor) run("布幕的顏色", keyCommand(clip.id, { ...clip.chroma!, screenColor: color }));
          })}
          onChange={(label, patch) => run(label, keyCommand(clip.id, { ...clip.chroma!, ...patch }))}
        />
      ) : null}
      <Help summary="去背怎麼用效果最好？">
        <p>只留下人：背景越單純、光線越亮，邊緣越乾淨；細髮絲、半透明的東西、手上拿的物品可能會被去掉。畫面裡有好幾個人會全部留下。</p>
        <p>綠幕、藍幕：布幕要平整、燈光均勻，人不要穿跟布幕一樣的顏色。邊緣有綠邊就把「去掉多少」調大一點；人變透明就調小。</p>
        <p>想讓人出現在另一支影片前面：主畫面放那支影片，把人的影片從「疊加」加成子母畫面，選起來去背、「後面放」選「不放」。</p>
        <p>綠幕、藍幕的設定存成電腦版 Editkin 0.15 的綠幕格式；「只留下人」和「後面放」是掌鏡自己的設定，電腦版打開不會有。</p>
      </Help>
    </div>
  );
}

function KeyTools({ chroma, disabled, onFind, onChange }: { chroma: ChromaKey; disabled: boolean; onFind: () => void; onChange: (label: string, patch: Partial<ChromaKey>) => void }) {
  const name = SCREEN_NAMES[chroma.screen];
  return (
    <details className="rounded-xl bg-slate-800/50 px-3 text-sm" data-testid="key-adjust">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <FoldArrow />
        微調{name}（布幕顏色、邊緣…）
      </summary>
      <div className="space-y-3 pb-3">
        <ColorField
          label="布幕的顏色"
          value={chroma.screenColor}
          disabled={disabled}
          onCommit={(color) => {
            if (isScreenColor(chroma.screen, hexRgb(color))) onChange("布幕的顏色", { screenColor: color });
            else toast(`這個顏色不夠${chroma.screen === "green" ? "綠" : "藍"}，分不出哪裡是布幕。`, "error");
          }}
        />
        <Button className="w-full" disabled={disabled} onClick={onFind}>從畫面抓布幕的顏色</Button>
        {SLIDERS.map(({ key, label, min, max, step }) => (
          <RangeSlider
            key={key}
            label={label}
            value={chroma[key]}
            min={min}
            max={max}
            step={step}
            format={(value) => String(Math.round(value * 1000) / 10)}
            disabled={disabled}
            onCommit={(value) => {
              const next = Math.min(KEY_RANGES[key].max, Math.max(KEY_RANGES[key].min, value));
              if (Math.abs(next - chroma[key]) > 1e-9) onChange(`${name}：${label.replace(/（.*/, "")}`, { [key]: next });
            }}
          />
        ))}
      </div>
    </details>
  );
}
