import type { EditCommand } from "@cut/editor-core";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, SOUND_EFFECT_ROLE, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { edit, movie, soundCommands, viewOf } from "./testing";
import { changeVoices, voicedClips } from "./voices";

const deep = (clipId: string): EditCommand => ({ type: "set_clip_own", clipId, patch: { voice: "deep" } });
/** 影片、照片、影片；旁白、電腦版放的聲音、音樂、音效各一段；再疊一支影片。 */
function film(): JsonObject {
  const doc = movie([4, -3, 5]);
  return edit(
    doc, ...soundCommands(doc, "talk", 0, 3, { track: "a", role: NARRATION_ROLE }), ...soundCommands(doc, "plain", 0, 3, { track: "b" }),
    ...soundCommands(doc, "song", 0, 3, { track: "c", role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "ding", 0, 1, { track: "d", role: SOUND_EFFECT_ROLE }),
    { type: "add_track", track: { id: "pip", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
    { type: "add_clip", clip: { ...((doc.tracks as JsonObject[])[0]!.clips as JsonObject[])[0]!, id: "small", trackId: "pip" } as never },
  );
}

describe("哪些片段可以變聲", () => {
  it("有人聲的都算：影片、旁白、疊在上面的影片、電腦版放的聲音；照片、音樂、音效不算", () => {
    expect(voicedClips(viewOf(film())).map(({ id }) => id).sort()).toEqual(["clip-1", "clip-3", "plain", "small", "talk"]);
  });

  it("已經是那一種的不用再改；鎖住的改不了，要說有幾段", () => {
    const doc = edit(film(), deep("clip-1"));
    const locked = { ...doc, tracks: (doc.tracks as JsonObject[]).map((track) => (track.id === "a" ? { ...track, locked: true } : track)) };
    const { commands, locked: stuck } = changeVoices(voicedClips(viewOf(locked)), "deep");
    expect(commands.map((command) => "clipId" in command && command.clipId).sort()).toEqual(["clip-3", "plain", "small"]);
    expect(stuck).toBe(1);
    expect(changeVoices(voicedClips(viewOf(doc)), null).commands).toEqual([{ type: "set_clip_own", clipId: "clip-1", patch: { voice: null } }]);
  });
});
