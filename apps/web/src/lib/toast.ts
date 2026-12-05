import { useSyncExternalStore } from "react";
import { EditError } from "@cut/editor-core";

export type ToastKind = "info" | "success" | "error";

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
  action?: { label: string; run: () => void };
}

let current: ToastMessage | null = null;
let sequence = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function toast(text: string, kind: ToastKind = "info", action?: ToastMessage["action"]): void {
  current = { id: ++sequence, kind, text, action };
  emit();
  if (timer) clearTimeout(timer);
  // 錯誤訊息停久一點，讓人看得完「可以怎麼做」。
  timer = setTimeout(dismissToast, kind === "error" ? 7000 : action ? 5000 : 3000);
}

export function dismissToast(): void {
  current = null;
  emit();
}

export function useToast(): ToastMessage | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

/** 剪輯規則擋下的訊息本身就是給人看的；其他錯誤加上能做的事。 */
export function describeError(error: unknown): string {
  if (error instanceof EditError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  return `發生未預期的錯誤：${message}。目前的修改都還在，可以先到「匯出」存檔。`;
}
