import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AppState,
  type Command,
  type SenderAccount,
} from "../../shared/domain";
import { displayError } from "../../shared/error-text";
import { api } from "../bridge";
export function useWorkspace() {
  const [state, setState] = useState<AppState>();
  const [toast, setToast] = useState("");
  const [operationError, setOperationError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyCount = useRef(0);
  const [loadError, setLoadError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const data = await api.getState();
      setState(data);
      setLoadError("");
      return true;
    } catch (error) {
      const message = displayError(
        error instanceof Error ? error.message : String(error),
      );
      setLoadError(message);
      setOperationError(message);
      return false;
    }
  }, []);
  useEffect(() => {
    void refresh();
    return api.onChange(() => {
      void refresh();
    });
  }, [refresh]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  async function run(work: () => Promise<unknown>, message?: string) {
    busyCount.current++;
    setBusy(true);
    setOperationError("");
    try {
      await work();
      await refresh();
      if (message) setToast(message);
      return true;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setOperationError(
        error.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
      return false;
    } finally {
      busyCount.current--;
      setBusy(busyCount.current > 0);
    }
  }
  async function command(c: Command, message?: string) {
    return run(() => api.command(c), message);
  }
  return {
    state,
    busy,
    loadError,
    toast,
    setToast,
    operationError,
    setOperationError,
    refresh,
    run,
    command,
  };
}
export function useSenders(
  settings: AppState["settings"] | undefined,
  account?: string,
) {
  const [senderAccounts, setSenderAccounts] = useState<SenderAccount[]>([]);
  const [queueSenderId, setQueueSenderId] = useState("");
  const queueSenderMailboxRef = useRef("");
  useEffect(() => {
    let live = true;
    void api
      .getSenderAccounts()
      .then((accounts) => {
        if (!live) return;
        setSenderAccounts(accounts);
        const mailboxAccount = (account ?? "").toLowerCase();
        const active =
          accounts.find((account) => account.active) ||
          accounts.find(
            (account) => account.email.toLowerCase() === mailboxAccount,
          );
        const mailboxChanged = queueSenderMailboxRef.current !== mailboxAccount;
        queueSenderMailboxRef.current = mailboxAccount;
        setQueueSenderId((current) =>
          !mailboxChanged && accounts.some((account) => account.id === current)
            ? current
            : active?.id || accounts[0]?.id || "",
        );
      })
      .catch(() => {
        if (live) setSenderAccounts([]);
      });
    return () => {
      live = false;
    };
  }, [settings, account]);
  return { senderAccounts, queueSenderId, setQueueSenderId };
}
