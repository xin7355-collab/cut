import { describe, expect, it } from "vitest";
import { UpdateGate, type GateHost } from "./updateGate";

function setup(options: { hidden?: boolean; typing?: boolean } = {}) {
  const state = { hidden: options.hidden ?? false, typing: options.typing ?? false, reloads: 0, typingWaiters: [] as Array<() => void> };
  const host: GateHost = {
    reload: () => {
      state.reloads += 1;
    },
    isTyping: () => state.typing,
    isHidden: () => state.hidden,
    afterTyping: (retry) => state.typingWaiters.push(retry),
  };
  const gate = new UpdateGate();
  gate.attach(host);
  return { gate, state };
}

describe("UpdateGate：什麼時候換上新版", () => {
  it("沒有事情在做：一有新版就換（剛打開或剛回到 App）", () => {
    const { gate, state } = setup();
    gate.request();
    expect(state.reloads).toBe(1);
  });

  it("選檔器開著（被擋）時不換；做完也不馬上換，等離開 App 才換", () => {
    const { gate, state } = setup();
    const release = gate.hold();
    gate.request();
    expect(state.reloads).toBe(0);
    release();
    // 剛建好專案就重載會跳回專案頁：還在畫面上時不換。
    expect(state.reloads).toBe(0);
    state.hidden = true;
    gate.hidden();
    expect(state.reloads).toBe(1);
  });

  it("離開 App 時還有事情在做：不換；做完時頁面還在背景才換", () => {
    const { gate, state } = setup();
    const picking = gate.hold();
    const copying = gate.hold();
    gate.request();
    picking();
    state.hidden = true;
    gate.hidden();
    expect(state.reloads, "副本還在存").toBe(0);
    copying();
    expect(state.reloads).toBe(1);
  });

  it("同一個放開函式呼叫兩次只算一次（不會把別人的保留也放掉）", () => {
    const { gate, state } = setup({ hidden: true });
    const first = gate.hold();
    const second = gate.hold();
    gate.request();
    first();
    first();
    expect(gate.busy).toBe(true);
    expect(state.reloads).toBe(0);
    second();
    expect(gate.busy).toBe(false);
    expect(state.reloads).toBe(1);
  });

  it("新版還沒來時放開：什麼都不做；之後新版來了照常換", () => {
    const { gate, state } = setup();
    gate.hold()();
    expect(state.reloads).toBe(0);
    gate.request();
    expect(state.reloads).toBe(1);
  });

  it("正在打字：打完才換，而且只掛一個等待", () => {
    const { gate, state } = setup({ typing: true });
    gate.request();
    gate.hold()();
    gate.hidden();
    expect(state.reloads).toBe(0);
    expect(state.typingWaiters).toHaveLength(1);
    state.typing = false;
    state.typingWaiters[0]!();
    expect(state.reloads).toBe(1);
  });

  it("被擋過、在背景時還在打字：打完後回到畫面上也不換，等下次離開", () => {
    const { gate, state } = setup({ typing: true });
    const release = gate.hold();
    gate.request();
    release();
    state.hidden = true;
    gate.hidden();
    expect(state.reloads).toBe(0);
    state.hidden = false;
    state.typing = false;
    state.typingWaiters[0]!();
    expect(state.reloads).toBe(0);
    state.hidden = true;
    gate.hidden();
    expect(state.reloads).toBe(1);
  });

  it("換過一次後不重複換；還沒接上 Service Worker 前的新版要等接上", () => {
    const gate = new UpdateGate();
    gate.request();
    let reloads = 0;
    gate.attach({ reload: () => (reloads += 1), isTyping: () => false, isHidden: () => false, afterTyping: () => undefined });
    expect(reloads).toBe(1);
    gate.hidden();
    gate.hold()();
    expect(reloads).toBe(1);
  });
});
