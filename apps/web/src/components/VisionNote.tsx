import { retryVision, useVisionStatus } from "../media/vision";
import { Button } from "./ui";

/** 預覽上的說明：找人的 AI 還在下載、不能用（這時候先顯示還沒去背、字還在人前面的畫面）。title：是為了讓字躲在人後面。 */
export function VisionNote({ title, onRetry }: { title: boolean; onRetry: () => void }) {
  const status = useVisionStatus("segment");
  if (status.state === "idle" || status.state === "ready") return null;
  return (
    <div className="absolute inset-x-2 top-2 space-y-2 rounded-lg bg-slate-950/85 p-2 text-center text-xs text-amber-100" role="status" data-testid="vision-note">
      {status.state === "loading" ? (
        <p>{title ? "準備找出人在哪，字才躲得到後面" : "準備去背中"} {Math.floor(status.fraction * 100)}%（第一次要下載約 11 MB，之後不用）</p>
      ) : (
        <>
          <p>{title ? "字還在人前面" : "還沒去背"}：{status.message}</p>
          <Button
            onClick={() => {
              retryVision("segment");
              onRetry();
            }}
          >
            再試一次
          </Button>
        </>
      )}
    </div>
  );
}
