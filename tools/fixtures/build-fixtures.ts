/**
 * 產生測試用的 .editkin.json（Editkin 0.15 / schemaVersion 8 格式）。
 * 內容全是自編的假資料，不含任何 Editkin 原始碼；格式依公開原始碼的型別定義撰寫，
 * 並由對照測試（tools/editkin-oracle）用 Editkin 自己的 parseProject 驗證能開。
 * 執行：npm run fixtures
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tests", "fixtures");
mkdirSync(root, { recursive: true });

const DEFAULT_COLOR = {
  brightness: 0, contrast: 1, saturation: 1, hue: 0, exposure: 0, temperature: 0, tint: 0,
  whiteBalanceRed: 0, whiteBalanceGreen: 0, whiteBalanceBlue: 0, pivot: 0.5, shadows: 0, highlights: 0, blacks: 0, whites: 0,
};
const DEFAULT_TRANSFORM = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
const DEFAULT_CAPTION_STYLE = {
  presetId: "clean_caption", fontFamily: "Noto Sans TC", fontSize: 54, color: "#FFFFFF", outlineColor: "#000000", outlineWidth: 4,
  alignment: 2, marginV: 72, bold: true, italic: false, shadow: 1, backgroundColor: "#00000000", letterSpacing: 0,
  translationFontFamily: "Noto Sans TC", translationFontSize: 36, translationColor: "#DCE8FF", translationBold: true, translationItalic: false,
};
const UPDATED_AT = "2026-12-04T09:30:00.000Z";

function clip(fps: number, id: string, assetId: string, trackId: string, startFrame: number, sourceFrame: number, durationFrames: number, extra: Record<string, Json> = {}) {
  return {
    id, assetId, trackId,
    timelineStart: startFrame / fps,
    sourceStart: sourceFrame / fps,
    duration: durationFrames / fps,
    volume: 1,
    transform: { ...DEFAULT_TRANSFORM },
    color: { ...DEFAULT_COLOR },
    keyframes: [] as Json[],
    layer: { enabled: true, blendMode: "normal", role: "content" },
    expressions: {},
    ...extra,
  };
}

function caption(fps: number, id: string, text: string, startFrame: number, durationFrames: number) {
  return { id, text, start: startFrame / fps, duration: durationFrames / fps };
}

function baseProject(name: string, fps: number, width: number, height: number) {
  return {
    schemaVersion: 8 as number,
    revision: 3,
    id: `project-${name}`,
    name,
    width,
    height,
    fps,
    editorialProfile: "travel",
    colorManagement: { mode: "rec709", workingSpace: "ACEScct", outputTransform: "rec709_sdr", configId: "studio-config-v4.0.0_aces-v2.0_ocio-v2.5" },
    assets: [] as Json[],
    compositions: [] as Json[],
    tracks: [] as Json[],
    captions: [] as Json[],
    captionStyle: { ...DEFAULT_CAPTION_STYLE },
    motionTracks: [] as Json[],
    motionGraphics: [] as Json[],
    director: { schema: "editkin.director-console/v1", reviewState: "draft", markers: [] as Json[], updatedAt: UPDATED_AT },
    updatedAt: UPDATED_AT,
  };
}

function write(fileName: string, value: unknown) {
  writeFileSync(join(root, fileName), `${JSON.stringify(value, null, 2)}\n`, "utf8");
  console.log(`寫入 tests/fixtures/${fileName}`);
}

// 1. 澎湖旅遊紀錄：30fps 橫式，三段影片＋背景音樂＋字幕；第 2、3 段之間有轉場。
{
  const fps = 30;
  const project = baseProject("澎湖旅遊紀錄", fps, 1920, 1080);
  const media = "D:\\Editkin\\Projects\\澎湖旅遊紀錄\\Media";
  project.assets = [
    { id: "asset-beach", name: "IMG_0001.MOV", kind: "video", uri: `${media}\\IMG_0001.MOV`, duration: 12, width: 1920, height: 1080 },
    { id: "asset-boat", name: "IMG_0002.MOV", kind: "video", uri: `${media}\\IMG_0002.MOV`, duration: 8, width: 1920, height: 1080 },
    { id: "asset-sunset", name: "IMG_0003.MOV", kind: "video", uri: `${media}\\IMG_0003.MOV`, duration: 20, width: 1920, height: 1080 },
    { id: "asset-music", name: "summer.mp3", kind: "audio", uri: `${media}\\summer.mp3`, duration: 60 },
  ];
  project.tracks = [
    {
      id: "video-main", name: "主畫面", kind: "video", locked: false, muted: false, clips: [
        clip(fps, "clip-beach", "asset-beach", "video-main", 0, 60, 150),
        clip(fps, "clip-boat", "asset-boat", "video-main", 150, 0, 180, { creative: { effectPresetIds: [], transitionOut: { presetId: "cross_dissolve", duration: 0.5 } } }),
        clip(fps, "clip-sunset", "asset-sunset", "video-main", 330, 150, 300, { creative: { lookPresetId: "warm_film", effectPresetIds: [], transitionIn: { presetId: "cross_dissolve", duration: 0.5 } } }),
      ],
    },
    { id: "audio-main", name: "聲音", kind: "audio", locked: false, muted: false, clips: [{ ...clip(fps, "clip-music", "asset-music", "audio-main", 0, 0, 630), volume: 0.6 }] },
    { id: "caption-main", name: "字幕", kind: "caption", locked: false, muted: false, clips: [] },
  ];
  project.captions = [
    caption(fps, "caption-1", "第一天抵達澎湖", 15, 90),
    caption(fps, "caption-2", "搭船出海去", 165, 120),
    caption(fps, "caption-3", "七美的夕陽", 345, 105),
    caption(fps, "caption-4", "明年見！", 540, 75),
  ];
  write("penghu-trip.editkin.json", project);
}

// 2. 直式 23.976fps：確認非整數影格率不會被簡化成 24。
{
  const fps = 24000 / 1001;
  const project = baseProject("直式 23.976 測試", fps, 1080, 1920);
  project.assets = [
    { id: "asset-a", name: "A001.mp4", kind: "video", uri: "/Volumes/Footage/A001.mp4", duration: 1201 / fps, width: 1080, height: 1920 },
    { id: "asset-b", name: "B002.mp4", kind: "video", uri: "file:///Volumes/Footage/B%20002.mp4", duration: 720 / fps, width: 1080, height: 1920 },
  ];
  project.tracks = [
    { id: "video-main", name: "主畫面", kind: "video", locked: false, muted: false, clips: [
      clip(fps, "clip-a", "asset-a", "video-main", 0, 24, 241),
      clip(fps, "clip-b", "asset-b", "video-main", 241, 0, 360),
    ] },
    { id: "audio-main", name: "聲音", kind: "audio", locked: false, muted: false, clips: [] },
    { id: "caption-main", name: "字幕", kind: "caption", locked: false, muted: false, clips: [] },
  ];
  project.captions = [caption(fps, "caption-a", "直式短片", 12, 96)];
  write("vertical-23976.editkin.json", project);
}

// 3. 進階：關鍵影格、圖層父子關係、鎖定軌道——手機只能部分操作。
{
  const fps = 30;
  const project = baseProject("進階效果", fps, 1920, 1080);
  project.assets = [
    { id: "asset-main", name: "main.mp4", kind: "video", uri: "/Users/editor/main.mp4", duration: 30, width: 1920, height: 1080 },
    { id: "asset-logo", name: "logo.png", kind: "image", uri: "/Users/editor/logo.png", duration: 30, width: 512, height: 512 },
  ];
  project.tracks = [
    { id: "video-main", name: "主畫面", kind: "video", locked: false, muted: false, clips: [
      clip(fps, "clip-plain", "asset-main", "video-main", 0, 0, 120),
      clip(fps, "clip-animated", "asset-main", "video-main", 120, 120, 180, { keyframes: [
        { id: "kf-1", time: 0, transform: { ...DEFAULT_TRANSFORM }, color: { ...DEFAULT_COLOR }, easing: "linear" },
        { id: "kf-2", time: 2, transform: { ...DEFAULT_TRANSFORM, scale: 1.2 }, color: { ...DEFAULT_COLOR }, easing: "ease_out" },
      ] }),
    ] },
    { id: "video-overlay", name: "疊加", kind: "video", locked: false, muted: false, clips: [
      clip(fps, "clip-logo", "asset-logo", "video-overlay", 30, 0, 90, { layer: { enabled: true, blendMode: "normal", role: "content", parentClipId: "clip-plain" } }),
    ] },
    { id: "video-locked", name: "鎖定軌", kind: "video", locked: true, muted: false, clips: [
      clip(fps, "clip-locked", "asset-main", "video-locked", 0, 200, 60),
    ] },
    { id: "audio-main", name: "聲音", kind: "audio", locked: false, muted: false, clips: [] },
    { id: "caption-main", name: "字幕", kind: "caption", locked: false, muted: false, clips: [] },
  ];
  project.captions = [caption(fps, "caption-x", "進階效果示範", 0, 60)];
  write("advanced.editkin.json", project);
}

// 4. 模擬「比公開原始碼新」的檔案（schemaVersion 9）：有新欄位、有指向片段的新元素。
//    真正的 v0.34 格式尚待使用者提供樣本確認；這份只用來驗證「不認識的欄位原封保留」。
{
  const fps = 30;
  const project = baseProject("新版格式模擬", fps, 1920, 1080) as Record<string, Json>;
  project.schemaVersion = 9;
  project.assets = [
    { id: "asset-1", name: "clip1.mp4", kind: "video", uri: "/Users/editor/clip1.mp4", duration: 20, width: 1920, height: 1080, fingerprint: { algorithm: "sha256-head-tail", value: "0f".repeat(32) } },
  ];
  project.tracks = [
    { id: "video-main", name: "主畫面", kind: "video", locked: false, muted: false, clips: [
      clip(fps, "clip-normal", "asset-1", "video-main", 0, 0, 90),
      clip(fps, "clip-speed", "asset-1", "video-main", 90, 90, 90, { speed: 2 }),
      clip(fps, "clip-cutout", "asset-1", "video-main", 180, 300, 60),
    ] },
    { id: "caption-main", name: "字幕", kind: "caption", locked: false, muted: false, clips: [] },
  ];
  project.captions = [caption(fps, "caption-1", "新版字幕一", 0, 60)];
  project.captionTracks = [{ id: "caption-track-2", name: "第二字幕", language: "en", cues: [{ id: "cue-en-1", text: "Hello", start: 0, duration: 2 }] }];
  project.cutouts = [{ id: "cutout-1", clipId: "clip-cutout", engine: "future-engine/v1" }];
  write("newer-schema.editkin.json", project);
}
