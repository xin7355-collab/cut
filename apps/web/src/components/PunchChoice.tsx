import { Choice } from "./ui";

const OPTIONS = [
  { value: "off", label: "直接接起來" },
  { value: "on", label: "後一段放大一點（像換了鏡位）" },
] as const;

/** 剪掉中間之後，接起來的人會跳一下：要不要讓前後兩段一大一小（media/punch.ts）。 */
export function PunchChoice({ value, disabled, onChange }: { value: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <Choice label="剪開的地方" value={value ? "on" : "off"} disabled={disabled} options={OPTIONS} onChange={(next) => onChange(next === "on")} />;
}
