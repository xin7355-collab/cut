import { bundledSoundUri } from "@cut/project-adapter";
import { ORDER_MOODS } from "@cut/director-protocol";
import type { PickedMusic } from "./addMusic";
import type { MediaInfo } from "./library";

/**
 * 掌鏡內建的配樂（規則與清單，Node 可測）。
 *
 * 檔案在 apps/web/public/music/（CC0，來源與授權見那裡的 LICENSE.txt），用到才下載，下載過就留在手機上（sw.ts）。
 * 和內建音效一樣，專案檔裡只記「cut-sounds/<id>.mp3」。id 就是檔名，已經有專案在用，不能改名，也不能和音效（sounds.ts）撞名。
 */

export type Mood = keyof typeof ORDER_MOODS;

export interface BundledSong {
  id: string;
  label: string;
  mood: Mood;
  /** 什麼曲風、用什麼樂器：還沒下載就聽不到，只能看文字挑。 */
  style: string;
  /** 從檔案的第幾秒開始用：跳過開頭的空白、太長的前奏。 */
  from: number;
  /**
   * 用到檔案的第幾秒。不是檔案的結尾：影片比歌長時，剩最後 1.2 秒就疊上去從頭再放（editor-core 的 music.ts），
   * 所以 to − from − 1.2 要剛好是整數個四小節，重複的地方才接在拍子上，不會突然亂掉一拍。
   */
  to: number;
  /** 檔案幾個位元組：先告訴使用者要下載多少，也看得出有沒有收完整。 */
  bytes: number;
}

export const SONGS = [
  { id: "happy-adventure", label: "快樂冒險", mood: "happy", style: "電玩風，跳跳的", from: 0, to: 40.235, bytes: 749_446 },
  { id: "flowerbed-fields", label: "花田", mood: "happy", style: "電玩風，俏皮", from: 0, to: 100.502, bytes: 1_696_125 },
  { id: "casual-afternoon", label: "悠閒的午後", mood: "relaxed", style: "電子琴，放鬆", from: 16, to: 81.202, bytes: 1_408_569 },
  { id: "a-place-i-call-home", label: "我的家", mood: "warm", style: "鋼琴，慢慢的", from: 0, to: 39.902, bytes: 744_435 },
  { id: "summer-memories", label: "夏日回憶", mood: "warm", style: "柔柔的電子琴，懷舊", from: 0, to: 55.735, bytes: 1_048_287 },
  { id: "emotional-piano", label: "深情鋼琴", mood: "tender", style: "慢慢的，有點憂傷", from: 0.167, to: 68.569, bytes: 1_229_681 },
  { id: "power-of-the-beat", label: "節拍的力量", mood: "energetic", style: "舞曲，鼓點重", from: 0, to: 156.035, bytes: 2_586_801 },
  { id: "techno-drive", label: "電音奔馳", mood: "energetic", style: "很快，科幻感", from: 0, to: 104.069, bytes: 1_810_216 },
  { id: "orchestral-ending", label: "交響樂終章", mood: "epic", style: "弦樂和銅管，越來越強", from: 60.4, to: 138.402, bytes: 2_333_522 },
  { id: "field-of-dreams", label: "夢的原野", mood: "dreamy", style: "綿長的電子音", from: 0.834, to: 75.369, bytes: 1_355_073 },
  { id: "now-thats-automation", label: "自動化", mood: "tense", style: "電子音，緊張感", from: 0, to: 64.602, bytes: 1_160_306 },
  { id: "hot-spring-town", label: "溫泉小鎮", mood: "japanese", style: "日本箏", from: 0, to: 153.202, bytes: 2_560_881 },
] as const satisfies readonly BundledSong[];

export type SongId = (typeof SONGS)[number]["id"];

const byId = new Map<string, BundledSong>(SONGS.map((song) => [song.id, song]));

export function songById(id: string | null | undefined): BundledSong | undefined {
  return id ? byId.get(id) : undefined;
}

/** 選單上的名字：聽不到之前，先看得出是什麼感覺。 */
export const songChoice = ({ label, mood, style }: BundledSong) => `${ORDER_MOODS[mood]}：${label}（${style}）`;

/** 要下載多少：0.7 MB。 */
export const songMegabytes = ({ bytes }: BundledSong) => `${(bytes / 1e6).toFixed(1)} MB`;

/** 內建的這一首，加進專案時的資料：只用 from 到 to 那一段。 */
export function songToAdd(song: BundledSong, info: MediaInfo): PickedMusic {
  return { name: `配樂：${song.label}`, info: { ...info, duration: Math.min(info.duration, song.to) }, from: song.from, uri: bundledSoundUri(song.id) };
}

/**
 * 換成哪一首：mood 是想要的感覺（沒說是 null），playing 是現在在放的內建配樂（沒有、或是使用者自己的歌是 null）。
 * 沒說感覺就照清單換下一首：一直說「換一首」會每一首都輪到。那種感覺只有現在這一首的話是 null。
 */
export function otherSong(mood: Mood | null, playing: string | null): BundledSong | null {
  const at = SONGS.findIndex(({ id }) => id === playing);
  if (!mood && at < 0) return byId.get("casual-afternoon")!;
  const next = [...SONGS.slice(at + 1), ...SONGS.slice(0, Math.max(0, at))];
  return next.find((song) => !mood || song.mood === mood) ?? null;
}
