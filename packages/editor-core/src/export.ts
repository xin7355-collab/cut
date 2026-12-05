import { isFiniteNumber, serializeEditkin, type JsonObject, type TextFormatting } from "@cut/project-adapter";

export interface PreparedExport {
  doc: JsonObject;
  text: string;
}

/**
 * 產生要交回電腦的檔案內容：revision + 1、updatedAt 更新，其餘一個位元組都不動。
 * revision 加一的用意：使用者若把這個檔案蓋回「電腦上 Editkin 正開著」的原檔，
 * Editkin 下次存檔會因 revision 不符而拒存（ProjectRevisionConflictError），兩邊的修改都不會被默默蓋掉。
 */
export function prepareExport(doc: JsonObject, formatting: TextFormatting, now: Date = new Date()): PreparedExport {
  const next: JsonObject = { ...doc };
  if (isFiniteNumber(doc.revision) && Number.isInteger(doc.revision) && doc.revision >= 0) next.revision = doc.revision + 1;
  if (typeof doc.updatedAt === "string") {
    const previous = Date.parse(doc.updatedAt);
    // 與 Editkin touch() 相同：時間只會往前，手機時鐘比電腦慢時也不會倒退。
    next.updatedAt = new Date(Math.max(now.getTime(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
  }
  return { doc: next, text: serializeEditkin(next, formatting) };
}
