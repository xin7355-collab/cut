import { describe, expect, it } from "vitest";
import { ASR_MODELS, type AsrModel } from "../../apps/web/src/media/speech";
import { MODEL_JSON_FILES, checkModels, headFile, report, sizeAdvice, type CheckDeps } from "./checkModels";

const MB = 1024 * 1024;

/** 假的 Hugging Face：照網址回應，記下每次請求與等待，不連網路、不真的等。 */
function fakeHub(answer: (url: string, call: number) => Response | Error) {
  const calls: string[] = [];
  const waits: number[] = [];
  const deps: CheckDeps = {
    fetch: async (url, init) => {
      expect(init.method).toBe("HEAD");
      expect(init.redirect).toBe("manual");
      calls.push(url);
      const result = answer(url, calls.filter((item) => item === url).length);
      if (result instanceof Error) throw result;
      return result;
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
  };
  return { deps, calls, waits };
}

const lfs = (bytes: number) => new Response(null, { status: 302, headers: { "x-linked-size": String(bytes), location: "https://cdn.example/x" } });
const small = (bytes: number) => new Response(null, { status: 200, headers: { "content-length": String(bytes) } });

describe("headFile", () => {
  it("大檔看 x-linked-size，小檔看 content-length", async () => {
    const { deps } = fakeHub((url) => (url.endsWith(".onnx") ? lfs(5 * MB) : small(1234)));
    expect(await headFile("https://huggingface.co/r/resolve/main/onnx/a.onnx", deps)).toEqual({ status: 302, bytes: 5 * MB });
    expect(await headFile("https://huggingface.co/r/resolve/main/config.json", deps)).toEqual({ status: 200, bytes: 1234 });
  });

  it("同網站的轉址（快取網址、repo 改名）跟著轉；轉到別的網站就不跟", async () => {
    const { deps, calls } = fakeHub((url) =>
      url.includes("/resolve/main/")
        ? new Response(null, { status: 307, headers: { location: "/api/resolve-cache/models/r/abc/config.json", "content-length": "99" } })
        : small(2048),
    );
    expect(await headFile("https://huggingface.co/r/resolve/main/config.json", deps)).toEqual({ status: 200, bytes: 2048 });
    expect(calls[1]).toBe("https://huggingface.co/api/resolve-cache/models/r/abc/config.json");
  });

  it("404 直接回報，不重試", async () => {
    const { deps, calls, waits } = fakeHub(() => new Response("not found", { status: 404 }));
    expect(await headFile("https://huggingface.co/r/resolve/main/x.onnx", deps)).toEqual({ status: 404, bytes: null });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("429 照 Retry-After 等；網路錯誤、5xx 用 1、2、4… 秒的指數退避", async () => {
    const { deps, waits } = fakeHub((_url, call) =>
      call === 1 ? new Response(null, { status: 429, headers: { "retry-after": "3" } }) : call === 2 ? new TypeError("fetch failed") : call === 3 ? new Response(null, { status: 502 }) : small(10),
    );
    expect(await headFile("https://huggingface.co/r/resolve/main/config.json", deps)).toEqual({ status: 200, bytes: 10 });
    expect(waits).toEqual([3000, 2000, 4000]);
  });

  it("一直失敗：重試 4 次後丟出看得懂、說得出怎麼辦的錯誤", async () => {
    const { deps, calls, waits } = fakeHub(() => new Response(null, { status: 503 }));
    await expect(headFile("https://huggingface.co/r/resolve/main/config.json", deps)).rejects.toThrow(/重試 4 次仍失敗：HTTP 503.*Re-run/);
    expect(calls).toHaveLength(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
  });
});

describe("checkModels", () => {
  const tinyModel: AsrModel = { id: "tiny", label: "tiny", repo: "onnx-community/whisper-tiny", approxMB: { webgpu: 10, wasm: 4 } };
  const smallModel: AsrModel = { id: "small", label: "small", repo: "onnx-community/whisper-small", approxMB: { webgpu: 30, wasm: 20 } };

  it("檢查手機會下載的每個檔案：設定檔＋各組合的 onnx；同一個網址只問一次", async () => {
    const { deps, calls } = fakeHub((url) => (url.endsWith(".onnx") ? lfs(2 * MB) : small(100)));
    const result = await checkModels(deps, [tinyModel]);
    expect(result.missing).toEqual([]);
    // tiny 的 fp16 組合和 WebGPU 用同樣的檔案：只列兩列（WebGPU、CPU）。
    expect(result.rows.map((row) => row.variant.label)).toEqual(["WebGPU", "CPU（wasm）"]);
    expect(result.rows[0]!.files).toEqual([...MODEL_JSON_FILES, "onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]);
    expect(result.rows[1]!.files.slice(-2)).toEqual(["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
    expect(new Set(calls).size).toBe(calls.length);
    expect(result.requests).toBe(MODEL_JSON_FILES.length + 4);
    expect(result.rows[0]!.bytes).toBe(4 * MB + 500);
  });

  it("small 在支援 fp16 的手機用 fp16 編碼器：多列一個組合；有寫 webgpuFp16 才比較大小", async () => {
    const { deps } = fakeHub((url) => (url.endsWith(".onnx") ? lfs(MB) : small(1)));
    const result = await checkModels(deps, [smallModel]);
    const fp16 = result.rows.find((row) => row.variant.fp16)!;
    expect(fp16.files).toContain("onnx/encoder_model_fp16.onnx");
    expect(fp16.approxMB).toBeNull();
    expect(sizeAdvice(fp16)).toBe("");
    const withFp16 = await checkModels(deps, [{ ...smallModel, approxMB: { ...smallModel.approxMB, webgpuFp16: 9 } }]);
    const row = withFp16.rows.find((item) => item.variant.fp16)!;
    expect(row.approxMB).toBe(9);
    expect(sizeAdvice(row)).toBe("⚠️ 差超過三成：把 approxMB.webgpuFp16 改成 2");
  });

  it("缺檔：列出哪個 repo 的哪個檔、報告說怎麼修", async () => {
    const { deps } = fakeHub((url) => (url.endsWith("decoder_model_merged_q4.onnx") ? new Response(null, { status: 404 }) : url.endsWith(".onnx") ? lfs(MB) : small(1)));
    const result = await checkModels(deps, [tinyModel]);
    expect(result.missing).toEqual([{ repo: "onnx-community/whisper-tiny", file: "onnx/decoder_model_merged_q4.onnx", status: 404 }]);
    const text = report(result);
    expect(text).toContain("❌ 缺 1 個檔案");
    expect(text).toContain("onnx-community/whisper-tiny：onnx/decoder_model_merged_q4.onnx（HTTP 404）");
    expect(text).toContain("ASR_MODELS");
  });

  it("大小和程式裡寫的差超過三成就提醒改成實際的數字；在範圍內打勾", async () => {
    const { deps } = fakeHub((url) => (url.endsWith(".onnx") ? lfs(2 * MB) : small(0)));
    const result = await checkModels(deps, [tinyModel]);
    // WebGPU 實際 4 MB、寫 10 MB → 提醒；CPU 實際 4 MB、寫 4 MB → 打勾。
    expect(sizeAdvice(result.rows[0]!)).toBe("⚠️ 差超過三成：把 approxMB.webgpu 改成 4");
    expect(sizeAdvice(result.rows[1]!)).toBe("✅");
    const text = report(result);
    expect(text).toContain("| tiny | WebGPU | fp32／q4 | 4.0 MB | 10 MB |");
    expect(text).toContain("✅ 全部檔案都在");
  });

  it("伺服器沒給大小：標出來、不亂提醒", async () => {
    const { deps } = fakeHub(() => new Response(null, { status: 200 }));
    const result = await checkModels(deps, [tinyModel]);
    expect(result.rows[0]!.unknownSize).toBe(true);
    expect(sizeAdvice(result.rows[0]!)).toBe("");
    expect(report(result)).toContain("（有檔案沒給大小）");
  });

  it("程式裡登記的每個模型都會檢查到", async () => {
    const { deps, calls } = fakeHub((url) => (url.endsWith(".onnx") ? lfs(MB) : small(1)));
    await checkModels(deps);
    for (const model of ASR_MODELS) expect(calls.some((url) => url.startsWith(`https://huggingface.co/${model.repo}/resolve/main/`))).toBe(true);
  });
});
