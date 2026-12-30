import type { EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import type { Sighting } from "../media/follow";
import { followCommands, nextPerson, worthFollowing } from "../media/followEdit";
import { scanPeople } from "../media/followScan";
import type { useMedia } from "../media/library";
import { framable, mainVideoTrack, sourceSizeOf } from "../media/plan";
import { useVisionStatus } from "../media/vision";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { Button, Help, Section } from "./ui";

type Sightings = ReadonlyMap<string, readonly Sighting[]>;

/** 看這些片段裡人在哪裡。整支和單一片段共用。 */
function usePeopleScan(controller: SessionController, view: ProjectView) {
  const { scan, ...rest } = useScan(controller, view);
  return {
    ...rest,
    scan: (clips: readonly ClipView[], use: (seen: Sightings) => void) => scan({
      kind: "vision", what: "找人", amount: `${clips.length} 段`, use,
      work: ({ media, signal, onProgress }) => scanPeople(clips, media, { fps: view.fps, signal, onProgress }),
    }),
  };
}

/** 這一段填滿後會不會裁掉東西；還不知道畫面大小（沒連結影片）是 null。 */
function sizedClip(view: ProjectView, media: ReturnType<typeof useMedia>, clip: ClipView) {
  const source = sourceSizeOf(view, media, clip.assetId);
  return source && { clip, source, worth: worthFollowing(clip, source, view) };
}

function PeopleProgress({ percent, onCancel }: { percent: number; onCancel: () => void }) {
  const status = useVisionStatus("detect");
  const loading = status.state === "loading";
  const shown = loading ? Math.floor(status.fraction * 100) : percent;
  return (
    <ScanProgress
      label={loading ? `下載找人的程式 ${shown}%（第一次約 16 MB，之後不用）` : `看每一段的人在哪裡 ${shown}%`}
      name="找人的進度"
      percent={shown}
      testId="follow-progress"
      onCancel={onCancel}
    />
  );
}

const unfollow = (clips: readonly ClipView[]): EditCommand[] => clips.map((clip) => ({ type: "set_clip_own", clipId: clip.id, patch: { follow: null } }));

/** 整支：主畫面每一段都跟著人。 */
export function FollowAll({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const { media, latest, scan, cancel, percent } = usePeopleScan(controller, view);
  const clips = mainVideoTrack(view)?.clips ?? [];
  const following = clips.filter((clip) => clip.follow);
  const disabled = !view.editable.timeline;

  const start = () => {
    // 並排的不跟：每一格要露出哪裡，在「並排」自己調。
    const open = clips.filter((clip) => framable(clip) && !clip.side);
    const sized = open.flatMap((clip) => sizedClip(view, media, clip) ?? []);
    const targets = sized.filter(({ clip, worth }) => worth && media.has(clip.assetId)).map(({ clip }) => clip);
    const unlinked = open.filter((clip) => !media.has(clip.assetId)).length;
    if (!targets.length) {
      toast(unlinked ? `${unlinked} 段還沒連結影片：先在「專案」頁選手機裡的影片。` : sized.length ? "影片和畫面的比例一樣，沒有被裁掉的地方，不用跟。要做直式影片的話，先在上面把「畫面比例」改成直式。" : "沒有可以跟的片段：每一段都是並排的、鎖住了，或有動畫。", "info");
      return;
    }
    void scan(targets, (seen) => {
      const now = latest.current;
      const commands: EditCommand[] = [];
      let nobody = 0;
      let done = 0;
      for (const clip of (mainVideoTrack(now.view)?.clips ?? []).filter((item) => framable(item) && !item.side)) {
        const sightings = seen.get(clip.id);
        const source = sourceSizeOf(now.view, now.media, clip.assetId);
        if (!sightings || !source) continue;
        const edits = followCommands(clip, source, now.view, sightings);
        if (!edits) nobody += 1;
        else {
          done += 1;
          commands.push(...edits);
        }
      }
      const left = [
        nobody ? `${nobody} 段沒看到人，沒有改` : "",
        targets.length > seen.size ? `${targets.length - seen.size} 段的影片這支手機解不開` : "",
        unlinked ? `${unlinked} 段還沒連結影片` : "",
        clips.some((clip) => clip.side) ? `${clips.filter((clip) => clip.side).length} 段是並排的` : "",
        clips.some((clip) => !framable(clip)) ? `${clips.filter((clip) => !framable(clip)).length} 段鎖住了或有動畫` : "",
      ].filter(Boolean).join("；");
      if (!done) toast(`${left || "沒有看到人"}。`, "info");
      else if (!commands.length) toast(`${done} 段都已經跟著人了。${left ? `${left}。` : ""}`, "info");
      else if (controller.edit({ type: "batch", label: "畫面跟著人", commands })) toast(`${done} 段會跟著人。${left ? `${left}。` : ""}跟錯人的話，點那一段，在「畫面」按「換一個人跟」。`, "success");
    });
  };

  return (
    <Section title={`畫面自動跟著人${following.length ? `：${following.length} 段` : ""}`} testId="follow-all" busy={percent !== null}>
      <p>橫的影片剪成直式，人走到旁邊就被裁掉了。手機會看每一段的人在哪裡，把那一段放大到填滿、讓畫面一直對著人；沒看到人的片段不動。</p>
      {percent === null ? <Button tone="primary" className="w-full" disabled={disabled} onClick={start}>{following.length ? "重新找一次" : "讓畫面跟著人"}</Button> : <PeopleProgress percent={percent} onCancel={cancel} />}
      {following.length && percent === null ? <Button className="w-full" disabled={disabled} onClick={() => controller.edit({ type: "batch", label: "畫面不要跟著人", commands: unfollow(following) })}>都不要跟了（畫面對著中間）</Button> : null}
      <Help summary="怎麼決定跟誰、怎麼移？">
        <p>跟最大、最靠中間、出現最久的人；沒有人就跟貓、狗。站著講話時畫面不動，走開了才平順地跟過去；影片裡本來就換鏡頭的地方會直接跳過去。</p>
        <p>只在這支手機上看、不會上傳。第一次要下載約 16 MB 的程式，之後不用；十分鐘的影片大約看 600 格。</p>
        <p>這是掌鏡自己的設定：電腦版 Editkin 打開時，畫面會停在正中間、不會跟著移。</p>
      </Help>
    </Section>
  );
}

/** 單一片段（主畫面）：跟著人、換一個人、不要跟了。 */
export function FollowClip({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const { media, latest, scan, cancel, percent } = usePeopleScan(controller, view);
  const sized = sizedClip(view, media, clip);
  const disabled = !framable(clip) || !media.has(clip.assetId) || !sized?.worth;

  /** next：看完之後要跟第幾個人；null 是這一段沒有別人可以換。 */
  const run = (label: string, next: (current: ClipView, source: { width: number; height: number }, sightings: readonly Sighting[]) => number | null) =>
    void scan([clip], (seen) => {
      const now = latest.current;
      const current = mainVideoTrack(now.view)?.clips.find((item) => item.id === clip.id);
      const source = sourceSizeOf(now.view, now.media, clip.assetId);
      const sightings = seen.get(clip.id);
      if (!current || !source) return;
      if (!sightings) {
        toast("這支手機解不開這段影片，沒辦法找人。", "error");
        return;
      }
      const rank = next(current, source, sightings);
      const commands = rank === null ? null : followCommands(current, source, now.view, sightings, rank);
      if (rank === null) toast("這一段只看到一個人，沒有別人可以換。", "info");
      else if (!commands) toast("這一段沒看到人（或貓、狗），沒有改。", "info");
      else if (!commands.length) toast("已經跟著這個人了。", "info");
      else controller.edit({ type: "batch", label, commands });
    });

  if (percent !== null) return <PeopleProgress percent={percent} onCancel={cancel} />;
  if (!clip.follow) {
    return (
      <>
        <Button className="w-full" disabled={disabled} onClick={() => run("畫面跟著人", () => 0)}>畫面跟著人走（AI）</Button>
        {sized && !sized.worth ? <p className="text-xs text-slate-400">影片和畫面的比例一樣，沒有被裁掉的地方，不用跟著人。</p> : null}
      </>
    );
  }
  return (
    <div className="space-y-2 rounded-xl bg-slate-800/50 p-3" data-testid="follow-clip">
      <p className="text-sm">畫面會跟著人走。</p>
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={disabled} onClick={() => run("換一個人跟", nextPerson)}>換一個人跟</Button>
        <Button disabled={!framable(clip)} onClick={() => controller.edit({ type: "batch", label: "畫面不要跟著人", commands: unfollow([clip]) })}>不要跟了</Button>
      </div>
    </div>
  );
}
