import { describe, expect, it } from "vitest";
import { ScreenKeeper, type ScreenSentinel } from "./wakeLock";

interface Pending {
  grant: () => void;
  deny: () => void;
}

/** 假的瀏覽器：每次要螢幕鎖都先排著，由測試決定給不給；sentinel 記錄有沒有被放開。 */
function setup(options: { supported?: boolean } = {}) {
  const state = { visible: true, requests: [] as Pending[], released: 0, live: [] as Array<{ fire: () => void }> };
  const keeper = new ScreenKeeper({
    request: options.supported === false ? null : () => new Promise<ScreenSentinel>((resolve, reject) => {
      state.requests.push({
        grant: () => {
          const listeners: Array<() => void> = [];
          let released = false;
          const fire = () => {
            if (released) return;
            released = true;
            state.released += 1;
            for (const listener of listeners) listener();
          };
          state.live.push({ fire });
          resolve({
            release: async () => fire(),
            addEventListener: (_type, listener) => listeners.push(listener),
          });
        },
        deny: () => reject(new DOMException("Permission was denied", "NotAllowedError")),
      });
    }),
    isVisible: () => state.visible,
  });
  return { keeper, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ScreenKeeper：工作進行時螢幕保持亮著", () => {
  it("選檔接著存副本：只要一次螢幕鎖，最後一件結束才放開；放開的函式重複呼叫沒事", async () => {
    const { keeper, state } = setup();
    const picking = keeper.hold();
    state.requests[0]!.grant();
    await settle();
    const copying = keeper.hold();
    picking();
    picking();
    expect(state.requests).toHaveLength(1);
    expect(keeper.active).toBe(true);
    expect(state.released).toBe(0);
    copying();
    expect(keeper.active).toBe(false);
    expect(state.released).toBe(1);
  });

  it("不給（沒有剛點過畫面）：工作照做；之後點畫面再要，給了就拿著；等回覆時重複要也只送一次", async () => {
    const { keeper, state } = setup();
    const release = keeper.hold();
    state.requests[0]!.deny();
    await settle();
    expect(keeper.active).toBe(false);
    keeper.retry();
    keeper.retry();
    expect(state.requests).toHaveLength(2);
    state.requests[1]!.grant();
    await settle();
    expect(keeper.active).toBe(true);
    release();
    expect(state.released).toBe(1);
  });

  it("切到背景被瀏覽器放開：背景時不要；回到前景再要一次", async () => {
    const { keeper, state } = setup();
    const release = keeper.hold();
    state.requests[0]!.grant();
    await settle();
    state.visible = false;
    state.live[0]!.fire();
    expect(keeper.active).toBe(false);
    keeper.retry();
    expect(state.requests).toHaveLength(1);
    state.visible = true;
    keeper.retry();
    state.requests[1]!.grant();
    await settle();
    expect(keeper.active).toBe(true);
    release();
    expect(keeper.active).toBe(false);
  });

  it("還在等回覆時工作就結束了：拿到馬上放開，螢幕不會一直亮著", async () => {
    const { keeper, state } = setup();
    keeper.hold()();
    state.requests[0]!.grant();
    await settle();
    expect(keeper.active).toBe(false);
    expect(state.released).toBe(1);
  });

  it("沒有工作時點畫面、回到前景都不要螢幕鎖", () => {
    const { keeper, state } = setup();
    keeper.retry();
    keeper.hold()();
    keeper.retry();
    expect(state.requests).toHaveLength(1);
  });

  it("瀏覽器不支援：什麼都不做、不出錯，工作照做", () => {
    const { keeper } = setup({ supported: false });
    const release = keeper.hold();
    keeper.retry();
    expect(keeper.active).toBe(false);
    release();
  });
});
