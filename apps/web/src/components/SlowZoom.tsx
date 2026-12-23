import { useState } from "react";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { DEFAULT_ZOOM, planSlowZoom, slowZoom, ZOOM_AMOUNTS, zoomable, zoomMoveOf } from "../media/slowZoom";
import { mainVideoTrack } from "../media/plan";
import { toast } from "../lib/toast";
import { Button, Choice, Section } from "./ui";

const amountsWith = (amount: number) => (ZOOM_AMOUNTS.some((item) => item.value === amount) ? ZOOM_AMOUNTS : [...ZOOM_AMOUNTS, { value: amount, label: `×${amount.toFixed(2)}` }]);

/** 主畫面的一段：鏡頭慢慢推近、拉遠。 */
export function SlowZoomChoice({ controller, clip }: { controller: SessionController; clip: ClipView }) {
  const { move, amount } = zoomMoveOf(clip.motion);
  // 還沒選推近或拉遠時先記著幅度，選了才一起存。
  const [draft, setDraft] = useState(DEFAULT_ZOOM);
  const disabled = !zoomable(clip);
  const strength = move === "none" ? draft : amount;
  const set = (next: "none" | "in" | "out", size: number) => controller.edit({
    type: "batch",
    label: next === "none" ? "鏡頭不要動" : next === "in" ? "慢慢推近" : "慢慢拉遠",
    commands: [{ type: "set_clip_own", clipId: clip.id, patch: { motion: next === "none" ? null : slowZoom(next, size) } }],
  });
  return (
    <div className="grid grid-cols-2 gap-2">
      <Choice
        panel
        label="鏡頭慢慢動"
        value={move}
        disabled={disabled}
        options={[{ value: "none", label: "不動" }, { value: "in", label: "慢慢推近" }, { value: "out", label: "慢慢拉遠" }, ...(move === "custom" ? [{ value: "custom" as const, label: "切開過的推近／拉遠", disabled: true }] : [])]}
        onChange={(next) => {
          if (next !== "custom") set(next, strength);
        }}
      />
      <Choice
        panel
        label="幅度"
        value={strength}
        disabled={disabled || move === "custom"}
        options={amountsWith(strength)}
        onChange={(next) => {
          setDraft(next);
          if (move === "in" || move === "out") set(move, next);
        }}
      />
    </div>
  );
}

/** 一次讓所有照片（或每一段）慢慢推近、拉遠：照片不會動，連續好幾張看起來像投影片。 */
export function SlowZoomAll({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const photos = (mainVideoTrack(view)?.clips ?? []).some((clip) => view.assetById.get(clip.assetId)?.kind === "image");
  // 還沒選過時跟著專案走：這張卡一直開著，中途加了照片，預設就要變成「只有照片」。
  const [chosen, setChosen] = useState<"photos" | "all" | null>(null);
  const who = chosen ?? (photos ? "photos" : "all");
  const [how, setHow] = useState<"turns" | "in" | "out" | "none">("turns");
  const [amount, setAmount] = useState(DEFAULT_ZOOM);
  const disabled = !view.editable.timeline;

  const apply = () => {
    const { commands, skipped } = planSlowZoom(view, who, how, amount);
    const left = skipped ? `${skipped} 段鎖住了或有電腦版的動畫，沒有改。` : "";
    if (!commands.length) {
      toast(left || (who === "photos" && !photos ? "主畫面上沒有照片。" : "每一段都已經是這樣了。"), "info");
      return;
    }
    if (controller.edit({ type: "batch", label: how === "none" ? "鏡頭都不要動" : "鏡頭慢慢動", commands })) toast(`已設定 ${commands.length} 段。${left}`, "success");
  };

  return (
    <Section title="鏡頭慢慢推近、拉遠" testId="slow-zoom">
      <p>照片不會動，慢慢推近、拉遠就不像投影片。單一片段點選之後在「畫面」調。</p>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="哪些片段" value={who} disabled={disabled} onChange={setChosen} options={[{ value: "photos", label: "只有照片" }, { value: "all", label: "每一段" }]} />
        <Choice label="怎麼動" value={how} disabled={disabled} onChange={setHow} options={[{ value: "turns", label: "推近、拉遠輪流" }, { value: "in", label: "慢慢推近" }, { value: "out", label: "慢慢拉遠" }, { value: "none", label: "都不要動" }]} />
      </div>
      {how === "none" ? null : <Choice label="動多少" value={amount} disabled={disabled} onChange={setAmount} options={ZOOM_AMOUNTS} />}
      <Button tone="primary" className="w-full" disabled={disabled} onClick={apply}>套用</Button>
    </Section>
  );
}
