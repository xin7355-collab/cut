import { useLayoutEffect, useRef, useState } from "react";

/** 預覽最高佔螢幕幾成：直式影片也不會把下面的工具擠到看不見。 */
const MAX_SCREEN_SHARE = 0.38;

/** 預覽框多大（CSS 像素）：照專案比例，放得進 wrapper 的寬度。wrapper 不能有內距（clientWidth 會把內距算進去，畫面就超出卡片）。 */
export function useFrameBox({ width, height }: { width: number; height: number }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const update = () => {
      const scale = Math.min(element.clientWidth / width, (window.innerHeight * MAX_SCREEN_SHARE) / height);
      const next = { width: Math.floor(width * scale), height: Math.floor(height * scale) };
      setBox((box) => (box.width === next.width && box.height === next.height ? box : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [width, height]);
  return { wrapper, box };
}
