import { parseOrdersReply, PROTOCOL_VERSION, type FilmFacts, type OrdersReply, type OrdersRequest } from "@cut/director-protocol";
import { askInParts, type AskOptions, type AskSummary, type ServiceSettings } from "./aiService";
import { lastSaid } from "./orders";

export type OrdersAnswer = OrdersReply & Pick<AskSummary, "used" | "limits">;

/** 手機聽不懂的說法請 AI 換成要做哪幾件事。只送這句話和影片多長、幾段、有沒有字幕和音樂；問一次用掉一次。 */
export async function askOrders(settings: ServiceSettings, sentence: string, film: FilmFacts, options: AskOptions = {}): Promise<OrdersAnswer> {
  const request: OrdersRequest = { v: PROTOCOL_VERSION, text: sentence.trim(), film };
  let answer: OrdersReply = { orders: [], cannot: "" };
  const { used, limits } = await askInParts(settings, {
    path: "/orders",
    result: "聽懂要怎麼改",
    // 段數、時間照這支影片再檢查一次：服務端查過了，但手機不能照著不存在的片段剪。
    read: (reply) => parseOrdersReply(JSON.stringify(reply), film),
    onReply: (_part, reply) => {
      answer = reply;
    },
  }, [{ request, lines: [] }], options);
  return { ...answer, orders: lastSaid(answer.orders), used, limits };
}
