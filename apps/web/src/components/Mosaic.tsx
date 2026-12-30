import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, MOSAIC_GROW, type MosaicLook, type MosaicStyle, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import type { useMedia } from "../media/library";
import type { ToolPlace } from "../media/preflight";
import {
  amountOf, doubtfulPlaces, dropItem, faceJobs, facesSought, hiddenFaces, hideFaces, keepFaces, keepSpot, mosaicItems, mosaicUsed, picturesAt, settleDoubt, showOnly, spotSpan, unseenPictures, whereToLook,
  type Hidden, type MosaicItem, type ShownPicture,
} from "../media/mosaicEdit";
import { cropPictures } from "../media/mosaicPictures";
import { followSpot, scanFaces } from "../media/mosaicScan";
import { sampleMedia, type Sample } from "../media/samples";
import { startFrame, type Frame } from "../media/spotFrame";
import { useVisionStatus } from "../media/vision";
import { formatLength } from "../lib/format";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { SpotFrame } from "./SpotFrame";
import { Button, CheckField, Choice, Help, RangeSlider, Section } from "./ui";

const LOOKS: readonly { value: MosaicLook; label: string }[] = [{ value: "blocks", label: "馬賽克" }, { value: "blur", label: "模糊" }, { value: "solid", label: "塗滿" }];
const WHO: readonly { value: Hidden; label: string }[] = [
  { value: "all", label: "全部都遮" }, { value: "others", label: "最大的那張臉不遮，其他都遮" }, { value: "none", label: "都不遮" },
];
/** 一次列幾張臉、幾個要自己看的地方：全部列出來手機要滑很久。 */
const FACES_AT_ONCE = 12;
const DOUBTS_AT_ONCE = 6;
/** 框東西時看的那一格多大（長邊幾像素）：要放大看，字才讀得出來。 */
const STILL_SIZE = 960;
/** 播放頭停下來這麼久（毫秒）才讀那一格：滑時間軸、播放的時候不用一直讀。 */
const SETTLE_MS = 250;

function FaceProgress({ percent, onCancel }: { percent: number; onCancel: () => void }) {
  const status = useVisionStatus("face");
  const loading = status.state === "loading";
  const shown = loading ? Math.floor(status.fraction * 100) : percent;
  return (
    <ScanProgress
      label={loading ? `下載找臉的程式 ${shown}%（第一次約 12 MB，之後不用）` : `一格一格找臉 ${shown}%`}
      name="找臉的進度"
      percent={shown}
      testId="mosaic-progress"
      onCancel={onCancel}
    />
  );
}

/** 每一張臉、每一個框起來的東西的小圖；還沒讀好的先沒有。 */
function usePictures(items: readonly MosaicItem[], media: ReturnType<typeof useMedia>): ReadonlyMap<string, string> {
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>(new Map());
  const wanted = useRef(items);
  wanted.current = items;
  const keys = items.map(({ key }) => key).join();
  useEffect(() => {
    const task = new AbortController();
    // 讀不出來的就沒有小圖，還是可以照第幾張點：不用跳出錯誤。
    cropPictures(wanted.current, media, task.signal, (key, url) => setPictures((before) => new Map(before).set(key, url))).catch(() => undefined);
    return () => task.abort();
  }, [keys, media]);
  return pictures;
}

/** 框東西用的那一格；讀不出來是 "failed"。 */
function useStill(picture: ShownPicture | undefined, media: ReturnType<typeof useMedia>): Sample | "failed" | null {
  const [still, setStill] = useState<{ of: string; sample: Sample | "failed" } | null>(null);
  const linked = picture && media.get(picture.asset.id);
  const of = picture ? `${picture.asset.id}|${picture.at}` : "";
  const at = picture?.at ?? 0;
  useEffect(() => {
    if (!linked) return;
    let live = true;
    const timer = setTimeout(() => {
      sampleMedia(linked, [at], { width: STILL_SIZE, height: STILL_SIZE }).then(([sample]) => sample ?? "failed" as const, () => "failed" as const).then((sample) => {
        if (live) setStill({ of, sample });
      });
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [linked, of, at]);
  return linked ? (still?.of === of ? still.sample : null) : "failed";
}

interface MosaicProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (time: number) => void;
  /** 播放頭移到這裡、看得到預覽。 */
  onShow: (time: number) => void;
  /** 遮了東西：預覽停在上面，捲到這個元素；收掉是 null。 */
  onReview: (target: HTMLElement | null) => void;
  /** 從「匯出」的檢查帶過來的：一開始就打開；doubts 是直接到可能沒遮好的清單。 */
  arrive: ToolPlace | null;
}

/** 馬賽克：找出每一張臉、框住車牌，遮起來跟著走。 */
export function Mosaic({ controller, view, playhead, setPlayhead, onShow, onReview, arrive }: MosaicProps) {
  const { media, latest, scan, cancel, percent } = useScan(controller, view);
  const [faces, spots, doubts] = useMemo(() => [mosaicItems(view, "face"), mosaicItems(view, "spot"), doubtfulPlaces(view)], [view]);
  const sought = facesSought(view);
  const jobs = useMemo(() => faceJobs(view), [view]);
  const [finding, setFinding] = useState<"faces" | "spot">("faces");
  const [more, setMore] = useState(FACES_AT_ONCE);
  const [framing, setFraming] = useState(false);
  const [doubtsShown, setDoubtsShown] = useState(DOUBTS_AT_ONCE);
  const pictures = usePictures([...faces.slice(0, more), ...spots], media);
  const { mosaicStyle: style } = view;
  const editable = view.editable.timeline;
  const used = mosaicUsed(view);
  const hidden = faces.filter(({ track }) => !track.off).length;

  const [open, setOpen] = useState(arrive === "mosaic" || arrive === "doubts");
  const [start, list] = [useRef<HTMLParagraphElement>(null), useRef<HTMLDivElement>(null)];
  const straightToList = useRef(arrive === "doubts");
  const listing = doubts.length > 0 && !framing;
  // 點哪一張臉、換哪種遮法、遮多大，都要看著預覽才知道。框東西的時候有自己的一張圖，不用。
  const reviewing = open && !framing && (faces.length > 0 || spots.length > 0);
  useEffect(() => {
    if (!reviewing) return;
    // 平常停在這個工具的開頭：先決定誰要遮，再看哪裡可能沒遮好。
    onReview(straightToList.current ? list.current : start.current);
    straightToList.current = false;
    return () => onReview(null);
  }, [reviewing, onReview]);

  const restyle = (patch: Partial<MosaicStyle>, label: string) => controller.edit({ type: "batch", label, commands: [{ type: "set_project_own", patch: { mosaic: { ...style, ...patch } } }] });

  const findFaces = () => {
    if (!jobs.some(({ asset }) => media.has(asset.id))) {
      toast("影片還沒連結：先在「專案」頁選手機裡的影片。", "info");
      return;
    }
    setFinding("faces");
    void scan({
      kind: "vision", what: "找臉", amount: amountOf(jobs),
      work: ({ media: library, signal, onProgress }) => scanFaces(jobs, library, { signal, onProgress }),
      use: ({ found, unlinked, unreadable }) => {
        const commands = keepFaces(latest.current.view, found);
        const count = found.reduce((sum, item) => sum + item.faces.length, 0);
        const left = [
          unlinked.length ? `${unlinked.length} 個還沒連結，沒有看：${unlinked.join("、")}` : "",
          unreadable.length ? `${unreadable.length} 個這支手機解不開，沒有看：${unreadable.join("、")}` : "",
        ].filter(Boolean).map((text) => `${text}。`).join("");
        if (!commands.length) toast(left || "沒有可以看的畫面。", "error");
        else if (controller.edit({ type: "batch", label: count ? "臉打上馬賽克" : "找過臉了", commands })) {
          toast(`${count ? `找到 ${count} 張臉，都遮起來了。不用遮的點一下。` : "看完了，沒有找到臉。"}${left}`, left ? "info" : "success");
        }
      },
    });
  };

  const toggle = (item: MosaicItem) => {
    const shown = new Set(faces.filter(({ track }) => track.off).map(({ key }) => key));
    if (!shown.delete(item.key)) shown.add(item.key);
    controller.edit({ type: "batch", label: item.track.off ? "遮住這張臉" : "這張臉不遮", commands: showOnly(faces, shown) });
    const at = whereToLook(view, item);
    if (at !== null) setPlayhead(at);
  };

  const cover = (picture: ShownPicture, frame: Frame) => {
    const linked = media.get(picture.asset.id);
    if (!linked) return;
    const span = spotSpan(view, picture.asset, picture.at);
    setFinding("spot");
    void scan({
      kind: "footage", what: "跟著框起來的東西", amount: formatLength(span.to - span.from),
      work: ({ signal, onProgress }) => followSpot(linked, { ...frame, time: picture.at }, span, { signal, onProgress }),
      use: (found) => {
        const command = found && keepSpot(latest.current.view, picture.asset.id, found);
        if (!command) toast("這支手機解不開這支影片的畫面，沒辦法跟。", "error");
        else if (controller.edit({ type: "batch", label: "遮住框起來的東西", commands: [command] })) {
          setFraming(false);
          toast(picture.asset.kind === "image" ? "遮好了。" : "遮好了，會跟著一起移動。從頭播一次，看看有沒有跟對。", "success");
        }
      },
    });
  };

  const totals = [hidden ? `${hidden} 張臉` : "", spots.length ? `${spots.length} 個東西` : ""].filter(Boolean).join("、");
  return (
    <Section title={`馬賽克：臉、車牌${totals ? `（遮 ${totals}）` : ""}`} testId="mosaic" busy={percent !== null} startOpen={open} onToggle={setOpen}>
      <p ref={start}>把臉、車牌、門牌遮起來，畫面在動、鏡頭在晃也會跟著走。</p>
      {percent === null ? null : finding === "faces" ? <FaceProgress percent={percent} onCancel={cancel} /> : <ScanProgress label={`一格一格跟著它 ${percent}%`} name="跟著走的進度" percent={percent} testId="mosaic-progress" onCancel={cancel} />}

      {sought && jobs.length ? <p className="text-amber-200" data-testid="mosaic-unseen">後來加進來、拉長的 {amountOf(unseenPictures(view))}還沒找過臉。</p> : null}
      {percent === null && jobs.length ? <Button tone={framing ? "neutral" : "primary"} className="w-full" disabled={!editable} onClick={findFaces}>{sought ? "找還沒看過的地方" : "把臉找出來，都遮起來"}</Button> : null}
      {sought && !jobs.length && !faces.length ? <p>整支看過了，沒有找到臉。</p> : null}
      {faces.length ? (
        <div className="space-y-3" data-testid="mosaic-faces">
          <WhoToHide faces={faces} disabled={!editable} onChange={(who) => controller.edit({ type: "batch", label: `馬賽克：${WHO.find(({ value }) => value === who)!.label}`, commands: hideFaces(faces, who) })} />
          <div role="group" aria-label="找到的臉：點一下換遮或不遮" className="grid grid-cols-4 gap-2 sm:grid-cols-6">
            {faces.slice(0, more).map((item, index) => {
              const picture = pictures.get(item.key);
              return (
                <button key={item.key} type="button" disabled={!editable} aria-pressed={!item.track.off} aria-label={`第 ${index + 1} 張臉${item.track.off ? "，沒有遮" : "，遮住了"}`} onClick={() => toggle(item)} className={`overflow-hidden rounded-lg border-2 bg-black text-xs ${item.track.off ? "border-transparent text-slate-300" : "border-amber-400 text-amber-200"}`}>
                  <span className="block aspect-square overflow-hidden">
                    {picture ? <img src={picture} alt="" className={`h-full w-full ${item.track.off ? "" : "blur-sm"}`} /> : <span className="flex h-full items-center justify-center text-slate-500">{index + 1}</span>}
                  </span>
                  <span className="block py-1">{item.track.off ? "不遮" : "遮住"}</span>
                </button>
              );
            })}
          </div>
          {faces.length > more ? <Button className="w-full" onClick={() => setMore(more + FACES_AT_ONCE)}>還有 {faces.length - more} 張臉</Button> : null}
          <Choice label="臉怎麼遮" value={style.face} options={LOOKS} disabled={!editable} onChange={(face) => restyle({ face }, "臉怎麼遮")} />
        </div>
      ) : null}

      {framing ? <Framing view={view} media={media} playhead={playhead} busy={percent !== null} onCover={cover} onClose={() => setFraming(false)} /> : <Button className="w-full" disabled={!editable || percent !== null || !media.size} onClick={() => setFraming(true)}>遮別的東西（車牌、門牌、地址）</Button>}
      {spots.length ? (
        <div className="space-y-3" data-testid="mosaic-spots">
          <ul className="divide-y divide-slate-800 rounded-xl bg-slate-900/70 px-3" aria-label="框起來遮住的東西">
            {spots.map((item, index) => {
              const at = whereToLook(view, item);
              const picture = pictures.get(item.key);
              return (
                <li key={item.key} className="flex items-center gap-2 py-2">
                  {picture ? <img src={picture} alt="" className="h-11 w-11 shrink-0 rounded" /> : <span className="h-11 w-11 shrink-0 rounded bg-black" />}
                  <span className="min-w-0 flex-1 text-slate-100">第 {index + 1} 個{item.asset.kind === "image" ? "" : `・${formatLength(item.seconds)}`}</span>
                  {at !== null ? <Button aria-label={`看第 ${index + 1} 個`} onClick={() => onShow(at)}>看</Button> : null}
                  <Button aria-label={`第 ${index + 1} 個不要遮了`} disabled={!editable} onClick={() => controller.edit({ type: "batch", label: "不要遮這個了", commands: [dropItem(item)] })}>拿掉</Button>
                </li>
              );
            })}
          </ul>
          <Choice label="框起來的東西怎麼遮" value={style.spot} options={LOOKS} disabled={!editable} onChange={(spot) => restyle({ spot }, "框起來的東西怎麼遮")} />
        </div>
      ) : null}
      {used ? <RangeSlider label="遮多大" value={style.grow} min={MOSAIC_GROW.min} max={MOSAIC_GROW.max} step={0.1} format={(value) => `${Math.round(value * 100)}%`} disabled={!editable} onCommit={(grow) => restyle({ grow }, "馬賽克多大")} /> : null}

      {listing ? (
        <div ref={list} className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="mosaic-doubts">
          <p className="text-amber-200">有 {doubts.length} 個地方可能沒遮好（被擋住、轉過頭去），請自己看一下：</p>
          <ul className="space-y-2" aria-label="可能沒遮好的地方">
            {doubts.slice(0, doubtsShown).map((doubt) => (
              <li key={doubt.from} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-slate-100">{formatClock(doubt.from)} 起 {formatLength(doubt.to - doubt.from)}</span>
                <Button aria-label={`看 ${formatClock(doubt.from)}`} onClick={() => onShow(doubt.from)}>看</Button>
                <Button aria-label={`${formatClock(doubt.from)} 沒問題`} disabled={!editable} onClick={() => controller.edit({ type: "batch", label: "看過了，馬賽克沒問題", commands: settleDoubt(doubt) })}>沒問題</Button>
              </li>
            ))}
          </ul>
          {doubts.length > doubtsShown ? <Button className="w-full" onClick={() => setDoubtsShown(doubtsShown + DOUBTS_AT_ONCE)}>還有 {doubts.length - doubtsShown} 個地方</Button> : null}
          <p className="text-xs">真的沒遮到：播放頭停在那裡，按「遮別的東西」把它框起來。</p>
        </div>
      ) : null}
      {used ? <p className="text-amber-200">⚠️ AI 會漏。上傳前把整支看一遍；露出來的地方，播放頭停在那裡，按「遮別的東西」框起來。</p> : null}
      <Help summary="哪些臉找得到？遮了就安全嗎？">
        <p>正面、側面、遠遠的小臉多半找得到；背對鏡頭、只露出一半、很暗很糊的常常找不到。它只看哪裡有臉，不會認出是誰，也不會存下誰長什麼樣子。</p>
        <p>同一個人走出畫面再回來，會算成另一張臉。照片裡的臉也會遮。</p>
        <p>車牌、地址這種有字的，用「塗滿」最保險：模糊和馬賽克的字，有機會被別人猜回來。</p>
        <p>只有輸出的影片是遮好的。手機裡原本的影片沒有改；時間軸上的小圖、存成專案檔到電腦用 Editkin 打開，也都看得到沒有遮的臉。</p>
        <p>只在這支手機上看，不會上傳。第一次要下載約 12 MB 的程式，之後不用。</p>
      </Help>
    </Section>
  );
}

function WhoToHide({ faces, disabled, onChange }: { faces: readonly MosaicItem[]; disabled: boolean; onChange: (who: Exclude<Hidden, "custom">) => void }) {
  const who = useMemo(() => hiddenFaces(faces), [faces]);
  const options = who === "custom" ? [...WHO, { value: "custom" as const, label: "自己點的", disabled: true }] : WHO;
  return <Choice label="誰的臉要遮" value={who} options={options} disabled={disabled} onChange={(value) => (value === "custom" ? undefined : onChange(value))} />;
}

interface FramingProps {
  view: ProjectView;
  media: ReturnType<typeof useMedia>;
  playhead: number;
  busy: boolean;
  onCover: (picture: ShownPicture, frame: Frame) => void;
  onClose: () => void;
}

/** 在播放頭這一格把要遮的東西框起來。 */
function Framing({ view, media, playhead, busy, onCover, onClose }: FramingProps) {
  const shown = useMemo(() => picturesAt(view, playhead), [view, playhead]);
  const [key, setKey] = useState("");
  const picture = shown.find((item) => item.key === key) ?? shown.find(({ asset }) => media.has(asset.id)) ?? shown[0];
  const still = useStill(picture, media);
  /** 框過的留著：播放頭移一下、換一格再框，不用從頭拉大小。 */
  const [frame, setFrame] = useState<Frame | null>(null);
  const [close, setClose] = useState(false);
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const current = still && still !== "failed" ? frame ?? startFrame(still) : null;
  return (
    <div className="space-y-3 rounded-xl bg-slate-900/70 p-3" data-testid="mosaic-framing">
      <p ref={heading} tabIndex={-1} className="text-slate-100">把播放頭移到看得最清楚的那一格，在下面點它，再拉四個角把它整個框住。</p>
      {shown.length > 1 ? <Choice label="哪個畫面" value={picture!.key} options={shown.map((item) => ({ value: item.key, label: item.name }))} disabled={busy} onChange={(next) => {
        setKey(next);
        setFrame(null);
      }} /> : null}
      {!picture ? <p className="text-amber-200">播放頭這裡沒有畫面。</p> : still === "failed" ? <p className="text-amber-200">{media.has(picture.asset.id) ? "這一格讀不出來：播放頭移一下再試。" : "這一段的影片還沒連結：先在「專案」頁選手機裡的影片。"}</p> : still && current ? (
        <>
          <SpotFrame still={still} frame={current} close={close} disabled={busy} onChange={setFrame} />
          <CheckField label="放大看（東西很小的時候）" checked={close} disabled={busy} onChange={setClose} />
          <Button tone="primary" className="w-full" disabled={busy} onClick={() => onCover(picture, current)}>{picture.asset.kind === "image" ? "遮住這裡" : "跟著它，一路遮住"}</Button>
        </>
      ) : <p role="status">讀取 {formatClock(playhead)} 這一格…</p>}
      <Button tone="ghost" className="w-full" disabled={busy} onClick={onClose}>先不要</Button>
    </div>
  );
}
