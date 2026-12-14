import { useCallback, useEffect, useRef, useState } from "react";
import { websitePendingCount } from "../../../shared/website/inquiries";
import { api, isDesktop } from "../../bridge";
export function useWebsiteCount(type: "list" | "chat-threads", paused = false) {
  const [count, setCount] = useState(0);
  const revision = useRef(0);
  const update = useCallback((next: number) => {
    revision.current++;
    setCount(next);
  }, []);
  useEffect(() => {
    if (!isDesktop || paused) return;
    let active = true;
    let polling = false;
    async function refresh() {
      if (polling) return;
      polling = true;
      const before = revision.current;
      try {
        const result = await api.websiteInquiries({ type });
        if (!active || before !== revision.current) return;
        if (!result.connected) update(0);
        else if ("list" in result) update(websitePendingCount(result.list));
        else if ("chats" in result) update(result.chats.unreadCount);
      } catch {
        // Keep the last known count during a temporary network failure.
      } finally {
        polling = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [paused, type, update]);
  return { count, update };
}
