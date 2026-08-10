import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicSyncSnapshot } from "@atlas/contracts";

export function useStudyEventSource(studyId: string | null): {
  snapshot: PublicSyncSnapshot | null;
  resync: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<PublicSyncSnapshot | null>(null);
  const latestEventId = useRef(0);
  const debounce = useRef<number | null>(null);

  const resync = useCallback(async () => {
    if (!studyId) return;
    const response = await fetch(`/api/studies/${studyId}/snapshot`, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) return;
    const next = await response.json() as PublicSyncSnapshot;
    latestEventId.current = next.latestEventId;
    setSnapshot(next);
  }, [studyId]);

  useEffect(() => {
    if (!studyId) {
      latestEventId.current = 0;
      setSnapshot(null);
      return;
    }
    let active = true;
    let close = () => {};
    void resync().catch(() => undefined).then(() => {
      if (!active) return;
      if (typeof EventSource === "undefined") return;
      const source = new EventSource(`/api/studies/${studyId}/events?after=${latestEventId.current}`);
      const scheduleResync = () => {
        if (debounce.current !== null) window.clearTimeout(debounce.current);
        debounce.current = window.setTimeout(() => { if (active) void resync(); }, 100);
      };
      source.addEventListener("domain", scheduleResync);
      source.addEventListener("provider_job", scheduleResync);
      source.addEventListener("snapshot", (event) => {
        try {
          const next = JSON.parse((event as MessageEvent<string>).data) as PublicSyncSnapshot;
          latestEventId.current = next.latestEventId;
          setSnapshot(next);
        } catch { scheduleResync(); }
      });
      source.onerror = () => {
        // Native EventSource reconnects with Last-Event-ID. A canonical refresh
        // ensures a missed replay window still converges through snapshot fallback.
        scheduleResync();
      };
      close = () => source.close();
    });
    return () => {
      active = false;
      close();
      if (debounce.current !== null) window.clearTimeout(debounce.current);
    };
  }, [resync, studyId]);

  return { snapshot, resync };
}
