/**
 * 網頁出聲的設定（Web Audio 與 iPhone 的聲音類別）。
 *
 * iPhone 把聲音分成幾種類別（navigator.audioSession，iOS 16.4 起）：
 * - playback：播放媒體。側邊的靜音鍵打開時照樣有聲音；預設的類別 Web Audio 會跟著靜音，影片卻有聲音，兩邊對不起來。
 * - play-and-record：邊錄邊放。錄音時類別不是這個，瀏覽器會直接把麥克風關掉（W3C Audio Session 規格），
 *   所以錄音期間不能被預覽改回 playback。
 */

type SessionType = "playback" | "play-and-record";
type AudioContextClass = typeof AudioContext;

let recording = 0;

function setSession(type: SessionType): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  // 同一個值也不重設：錄音中重設可能讓系統重新安排聲音，斷掉一小段。
  if (session && session.type !== type) session.type = type;
}

/** 開始錄音前呼叫；回傳錄完時要呼叫的函式（重複呼叫沒關係）。 */
export function holdMicrophoneSession(): () => void {
  recording += 1;
  setSession("play-and-record");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    recording -= 1;
    if (!recording) setSession("playback");
  };
}

/**
 * 準備出聲：一定要在點擊當下呼叫，iPhone 只在那時允許網頁開始出聲。
 * current 是已經開好的；不支援 Web Audio 的瀏覽器回傳 null。
 */
export function wakeAudio(current: AudioContext | null = null): AudioContext | null {
  if (!recording) setSession("playback");
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextClass }).webkitAudioContext;
  if (!current && !Context) return null;
  try {
    const context = current ?? new Context!();
    void context.resume().catch(() => undefined);
    return context;
  } catch {
    // 開太多個、系統正忙：沒有 Web Audio 也能播，只是 iPhone 上調不了大小聲。
    return null;
  }
}

const decoded = new WeakMap<File, Promise<AudioBuffer>>();

/** 整個解開放在記憶體：只給幾秒的短音效用（一個幾百 KB），不能拿來開整首歌、整支影片。 */
export function decodeSound(context: AudioContext, file: File): Promise<AudioBuffer> {
  const known = decoded.get(file);
  if (known) return known;
  const loading = file.arrayBuffer().then((bytes) => context.decodeAudioData(bytes));
  decoded.set(file, loading);
  loading.catch(() => decoded.delete(file));
  return loading;
}
