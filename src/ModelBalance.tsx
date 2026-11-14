import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "./bridge";
import {
  balanceAmount,
  type ProviderBalance,
} from "../shared/provider-balance";

export function ModelBalance({
  providerId,
  accountId,
}: {
  providerId: string;
  accountId: string;
}) {
  const [value, setValue] = useState<ProviderBalance>();
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setPending(true);
    setValue(undefined);
    void api
      .getProviderBalance(providerId, refresh > 0)
      .then((result) => {
        if (!live) return;
        setValue(
          result.providerId !== providerId ||
            (result.accountId && result.accountId !== accountId)
            ? {
                providerId,
                accountId,
                status: "error",
                message: "账号已变化，请刷新余额",
                checkedAt: Date.now(),
              }
            : result,
        );
      })
      .catch(() => {
        if (live)
          setValue({
            providerId,
            accountId,
            status: "error",
            message: "余额查询失败，请稍后刷新",
            checkedAt: Date.now(),
          });
      })
      .finally(() => {
        if (live) setPending(false);
      });
    return () => {
      live = false;
    };
  }, [providerId, accountId, refresh]);
  const supported = value?.status === "ok" || value?.status === "error";
  return (
    <span
      className={`model-balance ${value?.status === "error" ? "balance-error" : ""}`}
    >
      {pending ? (
        <span className="model-balance-loading" role="status">
          <Loader2 size={12} className="spin" />
          余额查询中…
        </span>
      ) : (
        <span
          className="model-balance-value"
          title={
            value?.status === "ok"
              ? `厂商返回余额 · ${new Date(value.checkedAt).toLocaleString()}`
              : undefined
          }
        >
          {value?.status === "ok" ? (
            <>
              余额{" "}
              {value.amounts
                ?.map((b) => balanceAmount(b.currency, b.amount))
                .join(" / ")}
            </>
          ) : (
            value?.message
          )}
        </span>
      )}
      {supported && !pending && (
        <button
          type="button"
          className="icon-button model-balance-refresh"
          aria-label="刷新厂商余额"
          title="刷新余额"
          onClick={() => setRefresh((n) => n + 1)}
        >
          <RefreshCw size={12} />
        </button>
      )}
    </span>
  );
}
