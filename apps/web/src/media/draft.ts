import { applyEdit, type EditCommand } from "@cut/editor-core";
import { buildView, type JsonObject, type ProjectView } from "@cut/project-adapter";

/**
 * 工作副本：好幾個動作接著做（剪短 → 換比例 → 套風格），每一步都要看得到前一步的結果，使用者的專案等全部做完才換。
 * 不能併成一批指令：音樂接到片尾、整支都顯示的字卡，要等前一步做完才會對齊到新的長度。
 */
export class Draft {
  private present: ProjectView;

  constructor(public doc: JsonObject) {
    this.present = buildView(doc);
  }

  get view(): ProjectView {
    return this.present;
  }

  /** 做一步；沒有東西要改就不動。不合規則會丟出 EditError。 */
  apply(change: EditCommand | readonly EditCommand[] | null): void {
    const commands = !change ? [] : "type" in change ? (change.type === "batch" ? change.commands : [change]) : [...change];
    if (!commands.length) return;
    this.doc = applyEdit(this.doc, { type: "batch", label: "自動剪輯", commands }).doc;
    this.present = buildView(this.doc);
  }
}
