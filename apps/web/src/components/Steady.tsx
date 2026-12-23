import { useState } from "react";
import type { EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { scanFootage } from "../media/footageScan";
import { mainVideoTrack } from "../media/plan";
import { STEADY_LEVELS } from "../media/steady";
import { steadyCommands, steadyFallsShort } from "../media/steadyEdit";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { Button, Choice, Help, Section } from "./ui";

const DEFAULT_LEVEL = 1.1;
const LEVELS = STEADY_LEVELS.map(({ value, label }) => ({ value: String(value), label }));

const WHY_NOT = {
  still: "本來就很穩，不用防手震（開了只會白白裁掉一圈）",
  unclear: "看不出鏡頭怎麼動（太暗、太糊，或人佔滿整個畫面）",
  long: "太長了，存不下：先切成幾段再開",
} as const;

/** 看這些片段的鏡頭怎麼晃、加上防手震。整支和單一片段共用。 */
function useSteady(controller: SessionController, view: ProjectView) {
  const { media, latest, scan, cancel, percent } = useScan(controller, view);
  const start = (clips: readonly ClipView[], zoom: number, report: (results: ReturnType<typeof steadyCommands>["results"]) => string) =>
    void scan({
      kind: "footage", what: "看鏡頭怎麼晃", amount: `${clips.length} 段`,
      work: ({ media: library, signal, onProgress }) => scanFootage(clips, library, { signal, onProgress }),
      use: (seen) => {
        const tracks = new Map([...seen].map(([id, { camera }]) => [id, camera]));
        const ids = new Set(clips.map(({ id }) => id));
        const current = latest.current.view.tracks.flatMap((track) => track.clips).filter((clip) => ids.has(clip.id) && clip.analysis.canMove);
        const { commands, results } = steadyCommands(current, tracks, zoom);
        const message = report(results);
        const done = [...results.values()].includes("done");
        if (!commands.length || controller.edit({ type: "batch", label: "防手震", commands })) toast(message, done ? "success" : "info");
      },
    });
  return { media, start, cancel, percent };
}

function CameraProgress({ percent, onCancel }: { percent: number; onCancel: () => void }) {
  return <ScanProgress label={`一格一格看鏡頭怎麼晃 ${percent}%`} name="防手震的進度" percent={percent} testId="steady-progress" onCancel={onCancel} />;
}

const without = (clips: readonly ClipView[]): EditCommand[] => clips.map((clip) => ({ type: "set_clip_own", clipId: clip.id, patch: { steady: null } }));

/** 單一片段（主畫面、子母畫面）：防手震的強度。照片不會晃，不顯示。 */
export function SteadyChoice({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const { media, start, cancel, percent } = useSteady(controller, view);
  if (view.assetById.get(clip.assetId)?.kind !== "video") return null;
  if (percent !== null) return <CameraProgress percent={percent} onCancel={cancel} />;
  const linked = media.has(clip.assetId);
  const value = clip.steady ? String(clip.steady.zoom) : "off";
  const run = (zoom: number) => start([clip], zoom, (results) => {
    const result = results.get(clip.id);
    if (!result) return "這支手機解不開這段影片，沒辦法防手震。";
    return result === "done" ? "這段會防手震了，畫面四周裁掉一點點。" : `這段${WHY_NOT[result]}，沒有改。`;
  });
  return (
    <div className="space-y-2" data-testid="steady-clip">
      <Choice
        panel
        label="防手震"
        value={value}
        disabled={!clip.analysis.canMove || (!linked && !clip.steady)}
        options={[{ value: "off", label: "關" }, ...LEVELS.map((level) => ({ ...level, disabled: !linked })), ...(clip.steady && !LEVELS.some((level) => level.value === value) ? [{ value, label: `放大 ×${clip.steady.zoom}` }] : [])]}
        onChange={(next) => {
          if (next === "off") controller.edit({ type: "batch", label: "不要防手震", commands: without([clip]) });
          else run(Number(next));
        }}
      />
      {steadyFallsShort(clip) && linked ? (
        <div className="space-y-2 rounded-xl bg-slate-800/50 p-3 text-sm">
          <p>這段拉長過，多出來的地方還沒防手震。</p>
          <Button className="w-full" disabled={!clip.analysis.canMove} onClick={() => run(clip.steady!.zoom)}>重新看一次</Button>
        </div>
      ) : null}
    </div>
  );
}

/** 整支：主畫面每一段影片都防手震。 */
export function SteadyAll({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const { media, start, cancel, percent } = useSteady(controller, view);
  const clips = (mainVideoTrack(view)?.clips ?? []).filter((clip) => view.assetById.get(clip.assetId)?.kind === "video");
  const steady = clips.filter((clip) => clip.steady);
  const [draft, setDraft] = useState<string | null>(null);
  const level = draft ?? (steady[0] && LEVELS.some(({ value }) => value === String(steady[0]!.steady!.zoom)) ? String(steady[0].steady!.zoom) : String(DEFAULT_LEVEL));
  if (!clips.length) return null;
  const disabled = !view.editable.timeline;

  const apply = () => {
    const open = clips.filter((clip) => clip.analysis.canMove);
    const targets = open.filter((clip) => media.has(clip.assetId));
    const unlinked = open.length - targets.length;
    const locked = clips.length - open.length;
    if (!targets.length) {
      toast(unlinked ? `${unlinked} 段還沒連結影片：先在「專案」頁選手機裡的影片。` : "主畫面上的影片都鎖住了，不能改。", "info");
      return;
    }
    start(targets, Number(level), (results) => {
      const count = (wanted: string) => [...results.values()].filter((result) => result === wanted).length;
      const done = count("done");
      const left = [
        ...(["still", "unclear", "long"] as const).map((key) => (count(key) ? `${count(key)} 段${WHY_NOT[key]}` : "")),
        targets.length > results.size ? `${targets.length - results.size} 段這支手機解不開` : "",
        unlinked ? `${unlinked} 段還沒連結影片` : "",
        locked ? `${locked} 段鎖住了` : "",
      ].filter(Boolean).join("；");
      return `${done ? `${done} 段會防手震了。` : "沒有改。"}${left ? `${left}。` : ""}`;
    });
  };

  return (
    <Section title={`防手震${steady.length ? `：${steady.length} 段` : ""}`} testId="steady-all" busy={percent !== null}>
      <p>拿著手機拍、邊走邊拍的影片會晃。手機一格一格看鏡頭怎麼動，再把畫面往回移：晃動不見了，四周裁掉一點點。</p>
      {percent !== null ? <CameraProgress percent={percent} onCancel={cancel} /> : (
        <>
          <Choice label="防手震的強度" value={level} disabled={disabled} options={LEVELS} onChange={setDraft} />
          <Button tone="primary" className="w-full" disabled={disabled} onClick={apply}>{steady.length ? "照這個強度重新套用" : "每一段都防手震"}</Button>
          {steady.length ? <Button className="w-full" disabled={disabled} onClick={() => controller.edit({ type: "batch", label: "都不要防手震", commands: without(steady.filter((clip) => clip.analysis.canMove)) })}>都不要防手震（恢復原本的畫面）</Button> : null}
        </>
      )}
      <Help summary="防手震做得到什麼、做不到什麼？">
        <p>做法是把畫面放大一點，用多出來的邊緣抵掉晃動：「輕」裁掉約 5%、「中」約 9%、「強」約 17%。故意轉鏡頭、跟著人走的地方，會變成平順地移動。</p>
        <p>做不到的：手抖到畫面糊掉的那幾格還是糊的；晃得比多出來的邊緣還大，只能減輕；很暗、一片白牆、人佔滿整個畫面時看不出鏡頭怎麼動，那一段不改。本來就很穩的（腳架、螢幕錄影）也不改。</p>
        <p>每一格都要看，影片越長等越久；看過的會記著，換強度不用重看。只在這支手機上算、不會上傳。</p>
        <p>預覽偶爾會比輸出的影片抖一點：預覽要跟上播放，輸出是一格一格對準的。這是掌鏡自己的設定，電腦版 Editkin 打開是原本的畫面。</p>
      </Help>
    </Section>
  );
}
