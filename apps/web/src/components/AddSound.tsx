import { useEffect, useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { planSound, SOUND_VOLUMES, soundTimes, type SoundPlace, type SoundPlan } from "../media/addSound";
import { decodeSound, wakeAudio } from "../media/audioOut";
import { bundledSound } from "../media/bundledSounds";
import { linkMedia } from "../media/library";
import { SOUND_GROUPS, soundEffect } from "../media/sounds";
import { toast } from "../lib/toast";
import { Button, Choice, Section } from "./ui";

/** 沒有全部加上去的原因。 */
function leftOut({ already, crowded, outside }: SoundPlan): string {
  return [
    already ? `${already} 個地方已經有這個音效了` : "",
    crowded ? `${crowded} 個地方同時的音效太多，放不下` : "",
    outside ? `${outside} 個地方在影片結束之後` : "",
  ].filter(Boolean).join("；");
}

/** 加內建音效：選一個、試聽、放在播放頭，或一次放在每個轉場、每張字卡出現的地方。 */
export function AddSound({ controller, view, playhead }: { controller: SessionController; view: ProjectView; playhead: number }) {
  const [groupId, setGroupId] = useState(SOUND_GROUPS[0]!.id);
  const group = SOUND_GROUPS.find((item) => item.id === groupId)!;
  const [picked, setPicked] = useState(group.sounds[0]!.id);
  // 換了分類：先選那一類的第一個。
  const soundId = group.sounds.some((sound) => sound.id === picked) ? picked : group.sounds[0]!.id;
  const [place, setPlace] = useState<SoundPlace>("playhead");
  const [volume, setVolume] = useState<number>(0.6);
  const [busy, setBusy] = useState(false);
  // 第一次用這個音效要先下載：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };

  const context = useRef<AudioContext | null>(null);
  const sounding = useRef<AudioBufferSourceNode | null>(null);
  useEffect(() => () => void context.current?.close().catch(() => undefined), []);

  const listen = async () => {
    // 先在點擊當下準備好，下載完才播：等下載完再準備，iPhone 就不承認是使用者要聽的。
    context.current = wakeAudio(context.current);
    const output = context.current;
    if (!output) {
      toast("這個瀏覽器不能試聽，加上去之後按播放聽聽看。", "info");
      return;
    }
    setBusy(true);
    try {
      const buffer = await decodeSound(output, (await bundledSound(soundId)).file);
      sounding.current?.stop();
      const source = output.createBufferSource();
      const gain = output.createGain();
      source.buffer = buffer;
      gain.gain.value = volume;
      source.connect(gain).connect(output.destination);
      source.start();
      sounding.current = source;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const sound = soundEffect(soundId)!;
    setBusy(true);
    try {
      const linked = await bundledSound(sound.id);
      const { view: current, playhead: head } = latest.current;
      const plan = planSound(current, sound, { times: soundTimes(current, place, head), volume, fileSeconds: linked.info.duration });
      const rest = leftOut(plan);
      if (!plan.command) {
        toast(`沒有加上音效：${rest || "找不到可以放的地方"}。`, "error");
        return;
      }
      if (!controller.edit(plan.command)) return;
      linkMedia(controller.session!.key, [[plan.assetId, linked]]);
      const where = place === "playhead" ? "在播放頭" : `在 ${plan.clipIds.length} 個${place === "transitions" ? "轉場" : "字卡、貼圖出現的地方"}`;
      toast(`已${where}加上「${sound.label}」。${rest ? `${rest}。` : ""}`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setBusy(false);
    }
  };

  const count = (where: SoundPlace) => soundTimes(view, where, playhead).length;
  const places = ([
    { value: "transitions", label: "每個轉場", count: count("transitions") },
    { value: "titles", label: "每張字卡、貼圖出現時", count: count("titles") },
  ] as const).map(({ value, label, count: total }) => ({ value, label: total ? `${label}（${total} 個）` : `${label}（還沒有）`, disabled: total === 0 }));
  const disabled = busy || !view.editable.timeline;
  return (
    <Section title="音效：咻、叮、掌聲…" testId="add-sound" busy={busy}>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="哪一類" value={groupId} disabled={busy} onChange={setGroupId} options={SOUND_GROUPS.map(({ id, label }) => ({ value: id, label }))} />
        <Choice label="音效" value={soundId} disabled={busy} onChange={setPicked} options={group.sounds.map(({ id, label }) => ({ value: id, label }))} />
        <Choice label="放在哪裡" value={place} disabled={disabled} onChange={setPlace} options={[{ value: "playhead", label: `播放頭 ${formatClock(playhead)}` }, ...places]} />
        <Choice label="音量" value={volume} disabled={busy} onChange={setVolume} options={SOUND_VOLUMES} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={busy} onClick={listen}>▶ 試聽</Button>
        <Button tone="primary" disabled={disabled || (place !== "playhead" && !count(place))} onClick={add}>加上音效</Button>
      </div>
      <p className="text-xs text-slate-400">最大聲的那一刻會對準你選的地方。全部是免費、可以商用的音效（CC0），第一次用到才下載。</p>
    </Section>
  );
}
