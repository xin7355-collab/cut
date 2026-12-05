import { ConverterFactory } from "opencc-js/core";
import { from, to } from "opencc-js/preset/cn2t";

/**
 * Whisper 辨識中文大多寫成簡體：轉成台灣繁體與用語（软件→軟體、视频→影片、内存→記憶體）。
 * 字典約 1 MB：這個模組只在自動字幕辨識完、而且語言是中文時才載入，平常不會下載。
 */
export const toTaiwanTraditional: (text: string) => string = ConverterFactory(from.cn!, to.twp!);
