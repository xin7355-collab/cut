/**
 * LiteRT（@litertjs/core）用得到的那幾個型別。tsconfig.json 的 paths 把套件自己的型別檔換成這份：
 * 它的型別檔會改掉全域的 Uint8Array、Float32Array 等建構子，整個專案的型別檢查都會跟著變鬆。
 * 執行時用的還是套件本身。
 */
export class Tensor {
  constructor(data: Float32Array | Uint8Array, shape: readonly number[]);
  data(): Promise<ArrayLike<number>>;
  delete(): void;
}

export interface CompiledModel {
  run(inputs: Tensor[]): Promise<Tensor[]>;
}

/** 載入引擎。path 結尾是 .js 時就用那一支載入程式。 */
export function loadLiteRt(path: string): Promise<unknown>;
export function loadAndCompile(model: Uint8Array, options: { accelerator: "wasm" }): Promise<CompiledModel>;
