import { useEffect, useState } from "react";
import { api } from "../../bridge";
import { emptyMailbox, type GmailStatus } from "../../../shared/mail/gmail";

export const friendly = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
export function useGmail() {
  const [status, setStatus] = useState<GmailStatus>({
    configured: false,
    connected: false,
    flow: "idle",
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    let serial = 0;
    const reload = () => {
      const current = ++serial;
      void api
        .getGmail()
        .then((value) => {
          if (live && current === serial) {
            setStatus((previous) =>
              JSON.stringify(previous) === JSON.stringify(value)
                ? previous
                : value,
            );
            setError("");
          }
        })
        .catch((e) => {
          if (live && current === serial) setError(friendly(e));
        });
    };
    reload();
    const off = api.onChange(reload);
    const timer = setInterval(reload, 15_000);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);
  return { status, error };
}
export function useMailbox() {
  const [snapshot, setSnapshot] = useState(emptyMailbox);
  useEffect(() => {
    let live = true;
    const update = (value: typeof snapshot) => {
      if (live)
        setSnapshot((previous) =>
          value.revision >= previous.revision ? value : previous,
        );
    };
    const off = api.onMailbox(update);
    void api
      .getMailbox()
      .then(update)
      .catch((error) => {
        if (live)
          setSnapshot((value) =>
            value.revision ? value : { ...value, error: friendly(error) },
          );
      });
    return () => {
      live = false;
      off();
    };
  }, []);
  return snapshot;
}
