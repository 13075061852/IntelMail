import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "../../bridge";
import {
  balanceAmount,
  type ProviderBalance,
} from "../../../shared/provider-balance";
import "./model-auth.css";

export function ModelBalance({
  providerId,
  accountId,
  usageVersion = 0,
}: {
  providerId: string;
  accountId: string;
  usageVersion?: number;
}) {
  const isCodex = providerId === "openai-codex";
  const resource = isCodex ? "额度" : "余额";
  const [value, setValue] = useState<ProviderBalance>();
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setPending(true);
    setValue(undefined);
    void api
      .getProviderBalance(providerId, refresh > 0 || usageVersion > 0)
      .then((result) => {
        if (!live) return;
        setValue(
          result.providerId !== providerId ||
            (result.accountId && result.accountId !== accountId)
            ? {
                providerId,
                accountId,
                status: "error",
                message: `账号已变化，请刷新${resource}`,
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
            message: `${resource}查询失败，请稍后刷新`,
            checkedAt: Date.now(),
          });
      })
      .finally(() => {
        if (live) setPending(false);
      });
    return () => {
      live = false;
    };
  }, [providerId, accountId, refresh, resource, usageVersion]);
  const supported = value?.status === "ok" || value?.status === "error";
  return (
    <span
      className={`model-balance ${value?.status === "error" ? "balance-error" : ""}`}
      aria-live="polite"
    >
      {pending ? (
        <span className="model-balance-loading" role="status">
          <Loader2 size={12} className="spin" />
          {resource}查询中…
        </span>
      ) : (
        <span
          className="model-balance-value"
          title={
            value?.status === "ok"
              ? [
                  ...(value.quota?.windows.map((window) =>
                    window.resetsAt
                      ? `${window.label}重置：${new Date(window.resetsAt).toLocaleString()}`
                      : `${window.label}重置时间暂不可用`,
                  ) ?? []),
                  `更新于 ${new Date(value.checkedAt).toLocaleString()}`,
                ].join("\n")
              : undefined
          }
        >
          {value?.status === "ok" && value.quota ? (
            [
              ...value.quota.windows.map(
                (window) => `${window.label}剩余 ${window.remainingPercent}%`,
              ),
              ...(value.quota.unlimitedCredits
                ? ["积分不限量"]
                : value.quota.credits !== undefined
                  ? [`积分 ${value.quota.credits}`]
                  : []),
            ].join(" · ")
          ) : value?.status === "ok" ? (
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
          aria-label={`刷新厂商${resource}`}
          title={`刷新${resource}`}
          onClick={() => setRefresh((n) => n + 1)}
        >
          <RefreshCw size={12} />
        </button>
      )}
    </span>
  );
}
