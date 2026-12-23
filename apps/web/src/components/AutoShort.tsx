import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { serializeEditkin, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { adopt } from "../state/adopt";
import { shortHistory } from "../state/session";
import { savedStyles } from "../state/storage";
import { loadServiceSettings, type ServiceSettings } from "../media/aiService";
import { describeShort, makeShort, openingSong, ShortError, type ShortResult } from "../media/autoShort";
import { EDIT_STYLES } from "../media/editStyles";
import { formatName, PLACINGS } from "../media/formats";
import type { LinkedMedia } from "../media/library";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { CANVAS_FORMATS } from "../media/placement";
import { mainVideoTrack } from "../media/plan";
import { musicChoice, musicIn, NO_MUSIC, NO_STYLE, PICK_WAYS, SHORT_LENGTHS, shortStyleOf, songChosen, STYLE_MUSIC, type ShortPrefs } from "../media/shortPrefs";
import { shortTools } from "../media/shortTools";
import { songById, songChoice, songMegabytes, SONGS } from "../media/songs";
import { toast } from "../lib/toast";
import { MUSIC_ACCEPT } from "./AddMusic";
import { aiNotReady, AiPrivacy, AiServiceSettings } from "./AiService";
import { FilePickButton } from "./media";
import { ScanProgress, useScan } from "./Scan";
import { Button, CheckField, Choice, FoldArrow, Help, Section } from "./ui";

/** 維持專案現在的比例。 */
const OWN_FORMAT = "own";

/** 使用者自己的歌。 */
interface OwnSong {
  id: string;
  name: string;
  /** 剛在這裡選的、還沒連結到專案的檔案。 */
  fresh?: LinkedMedia;
}

interface AutoShortProps {
  controller: SessionController;
  view: ProjectView;
  prefs: ShortPrefs;
  onPrefs: (prefs: ShortPrefs) => void;
  /** 剪好了（結果的元素）；收掉是 null。 */
  onReview: (result: HTMLElement | null) => void;
  /** 換成剪好的影片了：從頭看。 */
  onDone: (seconds: number) => void;
}

/** 一鍵把拍好的影片剪成短影音；不滿意可以換一版，也隨時能回到剪之前。 */
export function AutoShort({ controller, view, prefs, onPrefs, onReview, onDone }: AutoShortProps) {
  const session = controller.session!;
  const doc = session.history.present;
  const { media, scan, cancel, percent } = useScan(controller, view);
  const [format, setFormat] = useState<string>(OWN_FORMAT);
  const [added, setAdded] = useState<readonly OwnSong[]>([]);
  /** 在「配樂」選單上選過的（NO_MUSIC、STYLE_MUSIC、內建的或自己的哪一首）；沒選過是 null。 */
  const [picked, setPicked] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [fromNow, setFromNow] = useState(false);
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [reading, setReading] = useState(false);
  const [stage, setStage] = useState("");
  /** 剛剪好的那一版（第 take 版）怎麼剪的；復原、又改過就不是它了。 */
  const [made, setMade] = useState<{ doc: JsonObject; take: number; short: ShortResult; song: string | null; notes: string[] } | null>(null);
  const mine = useLiveQuery(savedStyles, [], []);

  const history = useMemo(() => shortHistory(session), [session]);
  const now = useRef(session);
  now.current = session;
  const songs = useMemo(() => {
    const known: OwnSong[] = musicIn([doc, ...(history?.takes ?? [])]).filter(({ id }) => media.has(id));
    return [...known, ...added.filter(({ id }) => !known.some((song) => song.id === id))];
  }, [doc, history, media, added]);
  const style = shortStyleOf(prefs.style, mine);
  const playing = openingSong(view);
  const opening = playing && (songById(playing.bundled) ?? songs.find(({ id }) => id === playing.assetId))?.id;
  const music = musicChoice({ picked, opening: opening ?? null, history, prefs, styled: style !== null });
  const builtIn = songChosen(music, style);
  const ownSong = songs.find(({ id }) => id === music);
  const shown = made?.doc === doc ? made : null;
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown) return;
    onReview(result.current);
    return () => onReview(null);
  }, [shown, onReview]);

  const choose = (patch: Partial<ShortPrefs>) => onPrefs({ ...prefs, ...patch });

  const chooseMusic = (id: string) => {
    setPicked(id);
    // 自己的歌跟著專案走；其他的記下來，下一支影片先選好。
    if (id === NO_MUSIC || id === STYLE_MUSIC || songById(id)) choose({ music: id });
  };

  const pickSong = async (files: File[]) => {
    setReading(true);
    try {
      const { usable, failed } = await readPicked(files.slice(0, 1), () => undefined);
      const [fresh] = usable;
      if (!fresh) {
        toast(`讀不到這個音樂檔。${describeProblems(failed)}`, "error");
        return;
      }
      const song: OwnSong = { id: `asset-${globalThis.crypto.randomUUID()}`, name: fresh.file.name, fresh };
      setAdded((all) => [...all, song]);
      setPicked(song.id);
    } finally {
      setReading(false);
    }
  };

  const canvas = CANVAS_FORMATS.find(({ id }) => id === format) ?? null;
  const own = CANVAS_FORMATS.find(({ width, height }) => width === view.width && height === view.height);
  const notReady = prefs.by === "ai" ? aiNotReady(settings) : null;
  const editable = view.editable.timeline && view.editable.captions;

  const run = () => {
    const again = history !== null && !fromNow;
    const base = again ? history.before : doc;
    // 「不變」是和現在看到的一樣：剪之前的可能是橫的，上一版已經做成直的。
    const shape = canvas ?? (again ? own : null) ?? null;
    const started = doc;
    const linked = ownSong && (media.get(ownSong.id) ?? ownSong.fresh);
    void scan({
      kind: "footage", what: "剪短影音", amount: `${mainVideoTrack(view)?.clips.length ?? 0} 段`,
      explain: (error) => (error instanceof ShortError ? error.message : null),
      work: ({ media: library, signal, onProgress }) => makeShort(base, {
        seconds: prefs.seconds, by: prefs.by, style, format: shape, placing: prefs.placing, byTime: prefs.byTime, title, takes: again ? history.takes : [],
        music: builtIn ?? (linked ? { assetId: ownSong.id, picked: { name: linked.file.name, info: linked.info } } : null),
      }, shortTools({
        media: linked ? new Map([...library, [ownSong.id, linked]]) : library, signal, settings,
        onStage: (text, _step, whole) => {
          setStage(text);
          onProgress(whole);
        },
      })),
      use: async (short) => {
        const latest = now.current;
        const put = await adopt(controller, latest, started, {
          label: `一鍵短影音（${SHORT_LENGTHS.find(({ value }) => value === prefs.seconds)!.label}）`, doc: short.doc, short: true, ...(music === STYLE_MUSIC && builtIn ? { styleSong: builtIn.id } : {}),
        });
        if (!put) return;
        if (ownSong?.fresh && !media.has(ownSong.id)) rememberMedia(session.key, [[ownSong.id, ownSong.fresh]]);
        // 接下來選單照剪好的這一版顯示：選的那一首已經在裡面了；之後自己拿掉、換掉，選單也跟著。
        setPicked(null);
        setMade({ doc: put.doc, take: (shortHistory(latest)?.takes.length ?? 0) + 1, short, song: builtIn?.label ?? null, notes: [...short.notes, ...put.notes] });
        onDone(short.seconds);
      },
    });
  };

  const restore = () => {
    if (!history || !controller.replace({ label: "恢復剪之前的樣子", text: serializeEditkin(history.before, session.original.formatting), kind: "restore" })) return;
    setMade(null);
    toast("已經恢復成剪之前的樣子。要再看剛才那一版，按上方的「復原」。", "success");
  };

  return (
    <Section title="一鍵剪成短影音" testId="auto-short" busy={percent !== null}>
      <p>從拍好的影片、照片裡挑出清楚、有動作的畫面（或講到重點的句子），剪成你要的長度。剪完每一段都還能改。</p>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="剪成多長" value={prefs.seconds} disabled={percent !== null} options={SHORT_LENGTHS} onChange={(seconds) => choose({ seconds })} />
        <Choice
          label="畫面比例"
          value={format}
          disabled={percent !== null}
          options={[{ value: OWN_FORMAT, label: `不變 ${own ? own.id : `${view.width}×${view.height}`}` }, ...CANVAS_FORMATS.filter((one) => one !== own).map((one) => ({ value: one.id as string, label: formatName(one) }))]}
          onChange={setFormat}
        />
      </div>
      {canvas && canvas !== own ? <Choice label="換了比例，畫面放不下的時候" value={prefs.placing} disabled={percent !== null} options={PLACINGS} onChange={(placing) => choose({ placing })} /> : null}
      <Choice
        label="剪輯風格（節奏、濾鏡、轉場、字幕樣式）"
        value={style ? prefs.style : NO_STYLE}
        disabled={percent !== null}
        options={[
          { value: NO_STYLE, label: "不套風格，只剪短" },
          ...EDIT_STYLES.map(({ id, label, use }) => ({ value: id, label: `${label}（${use}）` })),
          ...mine.map(({ id, name }) => ({ value: id, label: `我的風格：${name}` })),
        ]}
        onChange={(id) => choose({ style: id })}
      />
      <div className="grid grid-cols-[1fr_auto] items-end gap-2">
        <Choice
          label="配樂（換畫面會對到拍子）"
          value={music}
          disabled={percent !== null}
          options={[
            { value: NO_MUSIC, label: "不要音樂" },
            ...(style ? [{ value: STYLE_MUSIC, label: `照風格選：${songById(style.song)!.label}` }] : []),
            ...songs.map(({ id, name }) => ({ value: id, label: name })),
            ...SONGS.map((song) => ({ value: song.id, label: songChoice(song) })),
          ]}
          onChange={chooseMusic}
        />
        <FilePickButton accept={MUSIC_ACCEPT} what="音樂檔" multiple={false} disabled={percent !== null || reading} onFiles={pickSong} testId="auto-short-music">{reading ? "讀取中…" : "＋ 選音樂"}</FilePickButton>
      </div>
      {builtIn ? <p className="text-xs text-slate-400">內建的配樂免費、可以商用，第一次用到才下載（這首 {songMegabytes(builtIn)}）。想先聽：到「聲音」的「背景音樂」。</p> : null}
      <details className="rounded-xl bg-slate-900/60 px-3">
        <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden"><FoldArrow />更多設定</summary>
        <div className="space-y-3 pb-3">
          <Choice label="怎麼挑" value={prefs.by} panel disabled={percent !== null} options={PICK_WAYS} onChange={(by) => choose({ by })} />
          {prefs.by === "ai" ? (
            <>
              <AiServiceSettings settings={settings} onSaved={setSettings} />
              <AiPrivacy sent="字幕文字和每句的秒數" />
            </>
          ) : null}
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">開頭標題（留空就不加）</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={40} placeholder="例如：澎湖三天兩夜" className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-base text-slate-100" aria-label="開頭標題" />
          </label>
          <CheckField label="先照拍攝時間排好" checked={prefs.byTime} disabled={percent !== null} onChange={(byTime) => choose({ byTime })} />
          {history ? <CheckField label="從現在的樣子再剪（不勾：從剪之前的完整影片）" checked={fromNow} disabled={percent !== null} onChange={setFromNow} /> : null}
        </div>
      </details>

      {shown ? (
        <div ref={result} className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="auto-short-result">
          <p className="text-slate-100">第 {shown.take} 版剪好了：{describeShort(shown.short)}。{shown.song ? `配樂是「${shown.song}」。` : ""}</p>
          {shown.notes.length ? <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="auto-short-notes">{shown.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
          <p>它看不懂劇情，請按播放從頭看一遍。不滿意就換一版，或直接點時間軸上的片段改。</p>
        </div>
      ) : null}
      {percent !== null ? <ScanProgress label={`${stage || "準備中"} ${percent}%`} name="剪短影音的進度" percent={percent} testId="auto-short-progress" onCancel={cancel} /> : (
        <div className="space-y-2">
          {!editable ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
          {notReady ? <p className="text-amber-200">{notReady}，或把「怎麼挑」改成別的。</p> : null}
          <Button tone="primary" className="w-full" disabled={!editable || Boolean(notReady) || reading} onClick={run}>{!history ? "開始剪" : fromNow ? "從現在的樣子再剪" : `換一版（第 ${history.takes.length + 1} 版）`}</Button>
          {history ? <Button className="w-full" onClick={restore}>恢復剪之前的樣子</Button> : null}
        </div>
      )}
      <Help summary="它怎麼挑？會不會弄壞我的影片？">
        <p>自動：字幕多就照講的話剪，不然照畫面剪。</p>
        <p>照畫面：每 0.1 秒看一次清不清楚、亮不亮、有沒有東西在動、聲音大不大，挑最好的幾個；太暗、太晃、模糊、拍重複的不用。iOS 26 以前的手機聽不到聲音，只看畫面。</p>
        <p>照講的話：依字幕挑開頭、結尾、一再提到的主題，語助詞和重講的先拿掉；句子一定留整句，不會剪到一半。</p>
        <p>換一版：從剪之前的完整影片重挑，盡量用前幾版沒用過的畫面，節奏也會快一點或慢一點。你在這一版上自己改的不會帶過去，但按「復原」拿得回來。</p>
        <p>影片加起來超過 3 分鐘就不會每一格都看：平均挑幾十個地方（先挑大聲的）看一分鐘左右，剪好會說看了多少。看過的會記著，換一版只補看不夠的。</p>
        <p>原本的影片檔不會動。剪之前的樣子也會存一份在「整支 › 版本」。</p>
      </Help>
    </Section>
  );
}
