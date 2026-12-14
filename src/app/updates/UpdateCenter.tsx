import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AppUpdateAction,
  AppUpdateState,
} from "../../../shared/app-update";
import { displayError } from "../../../shared/error-text";
import { api } from "../../bridge";
import { useDialogOpen } from "../../components/Dialog";
import { leaveWindowSafely } from "../UnsavedChanges";

function noticeKey(state?: AppUpdateState) {
  if (!state?.supported || !state.availableVersion) return "";
  switch (state.phase) {
    case "available":
    case "downloading":
    case "downloaded":
    case "error":
      return [state.phase, state.availableVersion, state.failedAction].join(
        "/",
      );
    default:
      return "";
  }
}

function useUpdateController() {
  const [state, setState] = useState<AppUpdateState>();
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [openKey, setOpenKey] = useState("");
  const lastShown = useRef("");
  const running = useRef(false);
  const events = useRef(0);
  const dialogOpen = useDialogOpen();
  const key = noticeKey(state);

  // One subscription for the entire window. Ignore old IPC replies when a
  // newer progress or completion event arrived during the request.
  useEffect(() => {
    let live = true;
    const initial = events.current;
    const off = api.onAppUpdate((next) => {
      if (!live) return;
      events.current++;
      if (next.phase === "downloading") lastShown.current = "";
      setActionError("");
      setState(next);
    });
    void api
      .getAppUpdate()
      .then((next) => {
        if (live && initial === events.current) setState(next);
      })
      .catch(() => {
        if (live && initial === events.current)
          setActionError("读取更新状态失败，请重新检查。");
      });
    return () => {
      live = false;
      off();
    };
  }, []);

  // A fast manual check can batch "checking" and the same version in a
  // single render. Observe the new snapshot even when its key is unchanged.
  useEffect(() => {
    if (
      !key ||
      dialogOpen ||
      state?.phase === "downloading" ||
      lastShown.current === key
    )
      return;
    // A background poll for the same version must respect "later". A
    // completed transfer has a different key, so it gets its own invitation.
    lastShown.current = key;
    setOpenKey(key);
  }, [key, dialogOpen, state]);

  function dismiss() {
    setOpenKey("");
    setActionError("");
  }

  async function run(action: AppUpdateAction) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setActionError("");
    const before = events.current;
    try {
      const result = await api.appUpdateAction(action);
      if (events.current === before) setState(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(
        displayError(
          message.replace(
            /^Error invoking remote method 'update:action': (?:Error: )?/,
            "",
          ),
        ),
      );
      if (action.type === "download" || action.type === "install")
        setOpenKey(key);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return {
    state,
    busy,
    error: actionError || state?.error,
    hasNotice: !!key,
    showing: !!key && key === openKey,
    dismiss,
    show() {
      lastShown.current = key;
      setOpenKey(key);
    },
    check() {
      lastShown.current = "";
      void run({ type: "check" });
    },
    openReleases() {
      void run({ type: "open-releases" });
    },
    download() {
      if (!state?.availableVersion) return;
      dismiss();
      void run({ type: "download", version: state.availableVersion });
    },
    install() {
      const version = state?.availableVersion;
      if (!version) return;
      dismiss();
      leaveWindowSafely(() => {
        void run({ type: "install", version });
      });
    },
  };
}

const UpdateContext = createContext<ReturnType<
  typeof useUpdateController
> | null>(null);

export function UpdateCenter({ children }: { children: ReactNode }) {
  const updates = useUpdateController();
  return (
    <UpdateContext.Provider value={updates}>{children}</UpdateContext.Provider>
  );
}

export function useUpdates() {
  const updates = useContext(UpdateContext);
  if (!updates) throw new Error("缺少更新状态");
  return updates;
}
