import { useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import { Select } from "../../components/Select";
import {
  flowActive,
  connectedProviders,
  connectedModels,
  reconcileModelSelection,
  type AuthSnapshot,
  type AuthAction,
  type LoginFlow,
  type LoginPrompt,
} from "../../../shared/auth";
import type { Settings } from "../../../shared/domain";
import "./model-auth.css";
import { ModelPicker } from "./ModelPicker";
import { ModelBalance } from "./ModelBalance";

export function ModelSettings({ settings }: { settings: Settings }) {
  const [snapshot, setSnapshot] = useState<AuthSnapshot>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [providerId, setProviderId] = useState(settings.provider);
  const [modelId, setModelId] = useState(settings.model);
  const reload = async () => {
    try {
      setSnapshot(await api.getAuth());
      setError("");
    } catch {
      setError("无法加载模型服务商，请重试");
    }
  };
  useEffect(() => {
    void reload();
    return api.onAuth((flow) => {
      setSnapshot((s) => (s ? { ...s, flow } : s));
      if (!flowActive(flow)) void reload();
    });
  }, []);
  useEffect(() => {
    setProviderId(settings.provider);
    setModelId(settings.model);
  }, [settings.provider, settings.model]);
  useEffect(() => {
    if (!snapshot) return;
    const next = reconcileModelSelection(snapshot, providerId, modelId);
    if (next.providerId !== providerId) setProviderId(next.providerId);
    if (next.modelId !== modelId) setModelId(next.modelId);
  }, [snapshot, providerId, modelId]);
  async function act(action: AuthAction) {
    setBusy(true);
    setError("");
    try {
      await api.authAction(action);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  const providers = connectedProviders(snapshot);
  const selectedProvider = providers.find((p) => p.id === providerId);
  const selectedAccount = selectedProvider?.accounts.find((a) => a.active);
  const models = connectedModels(snapshot, providerId);
  const status = selectedAccount
    ? selectedAccount.type === "oauth"
      ? "已登录"
      : "已配置"
    : "未登录";
  return (
    <section className="settings-section model-settings">
      <div className="section-title">
        <Sparkles size={18} />
        <h2>模型配置</h2>
        <button
          type="button"
          className="text-button"
          onClick={() => setOpen(true)}
        >
          <Settings2 size={13} />
          登录配置
        </button>
      </div>
      <div className="form-grid">
        <label>
          服务商
          <Select
            name="provider"
            ariaLabel="模型服务商"
            value={
              providers.some((provider) => provider.id === providerId)
                ? providerId
                : ""
            }
            disabled={!providers.length}
            options={
              providers.length
                ? providers.map((p) => ({ value: p.id, label: p.name }))
                : [
                    {
                      value: "",
                      label: snapshot ? "请先登录服务商" : "正在加载…",
                    },
                  ]
            }
            onChange={(id) => {
              setProviderId(id);
              setModelId(
                connectedModels(snapshot, id)[0]?.id ??
                  (id === "custom" ? "custom-model" : ""),
              );
            }}
          />
        </label>
        <label>
          模型
          {providerId === "custom" ? (
            <input
              name="model"
              aria-label="模型 ID"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
              required
              placeholder="输入模型 ID"
            />
          ) : (
            <ModelPicker
              models={models}
              value={selectedProvider ? modelId : ""}
              onChange={setModelId}
              disabled={!selectedProvider}
            />
          )}
        </label>
        {providerId === "custom" ? (
          <label>
            接口地址
            <input
              name="baseUrl"
              type="url"
              defaultValue={
                settings.provider === "custom" ? settings.baseUrl : ""
              }
              placeholder="https://…/v1"
              required
            />
          </label>
        ) : (
          <input type="hidden" name="baseUrl" value="" />
        )}
      </div>
      <div className="model-account-summary">
        <span className={`auth-status ${selectedAccount ? "configured" : ""}`}>
          {selectedAccount && <Check size={11} />} {status}
        </span>
        <span>
          {selectedAccount?.label ?? (snapshot?.preview ? "浏览器预览" : "")}
        </span>
        {selectedAccount && (
          <ModelBalance
            key={`${providerId}:${selectedAccount.id}:${selectedAccount.label}`}
            providerId={providerId}
            accountId={selectedAccount.id}
          />
        )}
        {snapshot?.flow && flowActive(snapshot.flow) && (
          <button
            type="button"
            className="text-button"
            onClick={() => setOpen(true)}
          >
            <Loader2 size={12} className="spin" />
            登录进行中
          </button>
        )}
      </div>
      {error && !open && (
        <div className="auth-error" role="alert">
          {error}
          <button type="button" className="text-button" onClick={reload}>
            重试
          </button>
        </div>
      )}
      {open && (
        <AuthDialog
          snapshot={snapshot}
          busy={busy}
          error={error}
          action={act}
          reload={reload}
          close={() => {
            setOpen(false);
            setError("");
          }}
        />
      )}
    </section>
  );
}
function AuthDialog({
  snapshot,
  busy,
  error,
  action,
  reload,
  close,
}: {
  snapshot?: AuthSnapshot;
  busy: boolean;
  error: string;
  action: (a: AuthAction) => Promise<void>;
  reload: () => Promise<void>;
  close: () => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [confirm, setConfirm] = useState<{
    action: AuthAction;
    label: string;
  }>();
  const flow = snapshot?.flow;
  const inFlight = busy || flowActive(flow);
  const providers = (snapshot?.providers ?? []).filter(
    (p) =>
      (filter === "all" || (filter === "oauth" ? p.canOAuth : p.canApiKey)) &&
      `${p.id} ${p.name}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <Dialog title="登录配置" close={close} className="auth-dialog">
      <div className="auth-search">
        <Search size={15} />
        <input
          aria-label="搜索供应商"
          placeholder="搜索供应商…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="auth-filter-row">
        <div className="auth-filters">
          {[
            ["all", "全部"],
            ["oauth", "订阅 / OAuth"],
            ["api_key", "API Key"],
          ].map(([id, label]) => (
            <button
              type="button"
              key={id}
              className={filter === id ? "selected" : ""}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {snapshot?.preview && (
          <span className="auth-preview-label">预览 · 登录请使用桌面端</span>
        )}
      </div>
      {error && (
        <div role="alert" className="auth-error">
          {error}
        </div>
      )}
      {confirm && (
        <div className="auth-confirm" role="alert">
          <span>{confirm.label}</span>
          <button
            type="button"
            className="button"
            onClick={() => setConfirm(undefined)}
          >
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => {
              void action(confirm.action);
              setConfirm(undefined);
            }}
          >
            确认
          </button>
        </div>
      )}
      {flow && flowActive(flow) && (
        <LoginPanel key={flow.id} flow={flow} busy={busy} action={action} />
      )}
      {flow?.phase === "error" && (
        <div className="auth-error" role="alert">
          {flow.error}
        </div>
      )}
      {flow?.phase === "done" && (
        <div className="auth-success" role="status">
          <Check size={14} />
          登录已保存
        </div>
      )}
      <div className="auth-provider-list">
        {!snapshot && (
          <div className="auth-empty">
            <Loader2 size={18} className="spin" />
            加载服务商
            <button type="button" className="text-button" onClick={reload}>
              重试
            </button>
          </div>
        )}
        {snapshot && providers.length === 0 && (
          <div className="auth-empty">没有匹配的供应商</div>
        )}
        {providers.map((p) => (
          <div className="auth-provider" key={p.id}>
            <div className="auth-provider-title">
              <strong>{p.name}</strong>
              {p.configured && (
                <span className="auth-status configured">
                  <Check size={11} />
                  {p.accounts.find((a) => a.active)?.type === "oauth"
                    ? "已登录"
                    : "已配置"}
                </span>
              )}
            </div>
            <div className="auth-provider-actions">
              {p.canOAuth && (
                <button
                  type="button"
                  className="button"
                  disabled={inFlight}
                  onClick={() =>
                    action({ type: "login", providerId: p.id, method: "oauth" })
                  }
                >
                  {p.subscription ? "订阅登录" : "OAuth 登录"}
                </button>
              )}
              {p.canApiKey && (
                <button
                  type="button"
                  className="button"
                  disabled={inFlight}
                  onClick={() =>
                    action({
                      type: "login",
                      providerId: p.id,
                      method: "api_key",
                    })
                  }
                >
                  API Key
                </button>
              )}
              {p.configured && (
                <button
                  type="button"
                  className="button"
                  disabled={inFlight}
                  onClick={() =>
                    setConfirm({
                      action: { type: "logout", providerId: p.id },
                      label: `登出 ${p.name}？已保存的账号仍可切回。`,
                    })
                  }
                >
                  登出
                </button>
              )}
            </div>
            {p.accounts.length > 0 && (
              <div className="auth-accounts">
                {p.accounts.map((account) => (
                  <div
                    key={account.id}
                    className={`auth-account ${account.active ? "active" : ""}`}
                  >
                    <button
                      type="button"
                      className="auth-account-select"
                      disabled={inFlight || account.active}
                      title={account.active ? "当前账号" : "切换到此账号"}
                      onClick={() =>
                        action({
                          type: "switch",
                          providerId: p.id,
                          accountId: account.id,
                        })
                      }
                    >
                      {account.active && <span className="account-dot" />}
                      {account.label}
                    </button>
                    <button
                      type="button"
                      className="auth-account-remove"
                      aria-label={`删除账号 ${account.label}`}
                      disabled={inFlight}
                      onClick={() =>
                        setConfirm({
                          action: {
                            type: "remove",
                            providerId: p.id,
                            accountId: account.id,
                          },
                          label: `删除 ${account.label} 的本机凭据？`,
                        })
                      }
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
function LoginPanel({
  flow,
  busy,
  action,
}: {
  flow: LoginFlow;
  busy: boolean;
  action: (a: AuthAction) => Promise<void>;
}) {
  const notice = flow.notice;
  const authorizationUrl = flow.authorization?.url;
  return (
    <div className="login-panel" aria-live="polite">
      <div className="login-panel-top">
        <span>
          <Loader2 size={14} className="spin" />
          {flow.providerId}
        </span>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => action({ type: "cancel", flowId: flow.id })}
        >
          取消登录
        </button>
      </div>
      {flow.authorization?.userCode && (
        <div className="device-code">
          <span>设备码</span>
          <strong>{flow.authorization.userCode}</strong>
        </div>
      )}
      {authorizationUrl && (
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() =>
            action({ type: "open", flowId: flow.id, url: authorizationUrl })
          }
        >
          <ExternalLink size={14} />
          在浏览器授权
        </button>
      )}
      {notice?.type === "auth_url" && notice.instructions && (
        <p className="login-instructions">{notice.instructions}</p>
      )}
      {(notice?.type === "info" || notice?.type === "progress") && (
        <>
          <p className="login-instructions">{notice.message}</p>
          {notice.type === "info" &&
            notice.links?.map((link) => (
              <button
                type="button"
                className="text-button auth-info-link"
                key={link.url}
                onClick={() =>
                  action({ type: "open", flowId: flow.id, url: link.url })
                }
              >
                {link.label || "打开帮助页面"}
                <ExternalLink size={12} />
              </button>
            ))}
        </>
      )}
      {flow.prompt ? (
        <PromptForm
          key={flow.prompt.id}
          prompt={flow.prompt}
          busy={busy}
          submit={(value) =>
            action({
              type: "respond",
              flowId: flow.id,
              promptId: flow.prompt!.id,
              value,
            })
          }
        />
      ) : (
        !notice && <p className="login-instructions">正在启动登录…</p>
      )}
    </div>
  );
}
function PromptForm({
  prompt,
  busy,
  submit,
}: {
  prompt: LoginPrompt;
  busy: boolean;
  submit: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  if (prompt.type === "select")
    return (
      <div className="login-options">
        <p>{prompt.message}</p>
        {prompt.options.map((option) => (
          <button
            type="button"
            key={option.id}
            className="button"
            disabled={busy}
            title={option.description}
            onClick={() => submit(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  return (
    <form
      className="login-prompt-form"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void submit(value);
        setValue("");
      }}
    >
      <label>
        {prompt.message}
        <input
          autoFocus
          aria-label={prompt.message}
          type={prompt.type === "secret" ? "password" : "text"}
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={prompt.placeholder}
          maxLength={16000}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.nativeEvent.isComposing)
              event.preventDefault();
          }}
        />
      </label>
      <button type="submit" className="button primary" disabled={busy}>
        继续
      </button>
    </form>
  );
}
