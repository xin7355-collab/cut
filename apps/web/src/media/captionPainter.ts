import type { CaptionView, Karaoke } from "@cut/project-adapter";
import { activeCaptions, drawCaptionLayout, layoutCaptions, type CaptionDrawStyle, type CaptionLayout, type SpokenSpot } from "./captions";
import { splitWords, wordAt, wordStarts, type CaptionWord, type Loudness } from "./captionWords";
import type { Size } from "./placement";
import { measureText } from "./titles";

export interface CaptionLooks {
  style: CaptionDrawStyle | null;
  karaoke: Karaoke | null;
  /** 時間軸每一刻的人聲大小聲（voiceMeter.ts）；沒有就照字數平均。 */
  voice?: Loudness;
}

type Context = CanvasRenderingContext2D;

/** Safari 17.4 以前的畫布不能設字距：排版時也當作沒有，置中才不會偏掉。 */
const canSpace = () => "letterSpacing" in CanvasRenderingContext2D.prototype;

/**
 * 把這一刻的字幕畫到畫布上；預覽、封面、輸出共用。
 * 同一句要畫好幾十格：排版和每個字的時間只在換句時算一次。
 */
export class CaptionPainter {
  private items: readonly CaptionView[] = [];
  private layout: CaptionLayout | null = null;
  private words: Array<{ words: CaptionWord[]; starts: number[] }> = [];

  constructor(private readonly size: Size, private readonly project: Size, private readonly looks: CaptionLooks) {
    if (looks.style?.letterSpacing && !canSpace()) this.looks = { ...looks, style: { ...looks.style, letterSpacing: 0 } };
  }

  /** settled：預覽停住、存封面時，「唸到才出現」直接整句都畫，不然剛好停在開頭會以為字幕不見了。 */
  draw(ctx: Context, captions: readonly CaptionView[], time: number, settled = false): void {
    const { style, karaoke } = this.looks;
    const items = style ? activeCaptions(captions, time) : [];
    if (items.length !== this.items.length || items.some((item, index) => item !== this.items[index])) this.prepare(items);
    if (!this.layout) return;
    const moving = karaoke && !(settled && karaoke.mode === "reveal");
    drawCaptionLayout(ctx, this.layout, moving ? { ...karaoke, spots: this.words.map(({ words, starts }) => spotAt(words, starts, time)) } : null);
  }

  private prepare(items: readonly CaptionView[]): void {
    const { style, karaoke, voice } = this.looks;
    this.items = items;
    this.layout = style && items.length ? layoutCaptions(items, style, this.size, this.project.height, measureText) : null;
    this.words = karaoke
      ? items.map((item) => {
          const words = splitWords(item.text);
          return { words, starts: wordStarts(words, item.start, item.end, voice) };
        })
      : [];
  }
}

function spotAt(words: readonly CaptionWord[], starts: readonly number[], time: number): SpokenSpot | null {
  const { index, progress } = wordAt(starts, time);
  const word = words[index];
  return word ? { from: word.from, to: word.to, progress } : null;
}
