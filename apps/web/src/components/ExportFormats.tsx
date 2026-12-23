import { OWN_VERSION, type ExportVersion } from "../media/exportVersions";
import type { Placing } from "../media/formats";
import { CheckField, Choice, Help, Section } from "./ui";

const PLACINGS: readonly { value: Placing; label: string }[] = [
  { value: "fill", label: "裁掉放不下的，留中間" },
  { value: "follow", label: "裁掉放不下的，對著人（AI 找人）" },
  { value: "blur", label: "整個畫面都留著，空的地方放模糊背景" },
];

/** 匯出頁：這次要輸出哪幾種比例。收成一列，只要一支的人不用管它。 */
export function ExportFormats({ versions, wanted, placing, onWanted, onPlacing }: {
  versions: readonly ExportVersion[];
  wanted: ReadonlySet<string>;
  placing: Placing;
  onWanted: (wanted: ReadonlySet<string>) => void;
  onPlacing: (placing: Placing) => void;
}) {
  const chosen = versions.filter(({ id }) => wanted.has(id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(wanted);
    if (on) next.add(id);
    else next.delete(id);
    onWanted(next);
  };
  return (
    <Section title={chosen.length ? `畫面比例：${chosen.map(({ name }) => name).join("、")}` : "畫面比例：還沒勾"} testId="export-formats">
      <p>同一支影片可以一次做成好幾種比例，專案不會被改到。</p>
      <div>
        {versions.map(({ id, name, format }) => (
          <CheckField key={id} label={format ? format.label : `${name}（專案現在的比例）`} checked={wanted.has(id)} onChange={(on) => toggle(id, on)} />
        ))}
      </div>
      {chosen.some(({ format }) => format) ? <Choice label="換了比例，畫面放不下的時候" value={placing} options={PLACINGS} onChange={onPlacing} /> : null}
      <Help summary="一次做好幾種要注意什麼？">
        <p>一支做完才做下一支，勾越多等越久；其中一支做不出來，其他的照樣留著。</p>
        <p>「對著人」要先把每一段看過一遍，第一次還要下載約 16 MB 的程式；沒看到人的片段對著中間。</p>
        <p>「{versions.find(({ id }) => id === OWN_VERSION)?.name}」照專案原樣輸出。想自己調整另一種比例的畫面位置：到「時間軸」的「整支」把畫面比例改成那一種，調好再輸出。</p>
      </Help>
    </Section>
  );
}
