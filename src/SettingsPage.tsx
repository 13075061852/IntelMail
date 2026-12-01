import {
  ArrowRight,
  Building2,
  Check,
  Clock3,
  Contact,
  Image as ImageIcon,
  Mail,
  Loader2,
  Pencil,
  Users,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import {
  businessCardDataUrl,
  includeBusinessCard,
} from "../shared/business-card";
import {
  type AppState,
  type Company,
  type SenderAccount,
  type Settings,
} from "../shared/domain";
import { api } from "./bridge";
import { mailLanguageOptions } from "../shared/content-languages";
import { prepareCardImage } from "./card-image";
import { personalCardImage } from "../shared/personal-card";
import { Dialog } from "./Dialog";
import { MailAccounts } from "./MailAccounts";
import { ModelSettings } from "./ModelAuth";
import { Select } from "./Select";
import { finishFormSave, navigateSafely, useDirtyForm } from "./UnsavedChanges";
import { WorkspacePanel } from "./WorkspacePanel";
import { UpdatePanel } from "./UpdatePanel";
import "./company-page.css";
type ProductCatalog = Awaited<ReturnType<typeof api.getProductCatalog>>;

export function CompanyForm({
  state,
  save,
}: {
  state: AppState;
  save: (c: AppState["company"], account?: string) => Promise<boolean>;
}) {
  const [accounts, setAccounts] = useState<SenderAccount[]>([]);
  const [account, setAccount] = useState("");
  const { ref: companyFormRef, dirty } = useDirtyForm(account);
  const activeAccountRef = useRef("");
  const accountReady = accounts.length === 0 || !!account;
  const profile =
    state.companyProfiles?.[account.toLowerCase()] ?? state.company;
  const [preview, setPreview] = useState<Company>(profile);
  const [cardOpen, setCardOpen] = useState(false);
  const [personalCardOpen, setPersonalCardOpen] = useState(false);
  const [catalog, setCatalog] = useState<ProductCatalog>();
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const loadCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError("");
    try {
      setCatalog(await api.getProductCatalog());
    } catch (error) {
      setCatalogError(
        error instanceof Error ? error.message : "产品目录读取失败",
      );
    } finally {
      setCatalogLoading(false);
    }
  };
  useEffect(() => {
    setPreview(profile);
  }, [profile]);
  useEffect(() => {
    let live = true;
    const loadAccounts = () => {
      void api.getSenderAccounts().then((items) => {
        if (!live) return;
        setAccounts(items);
        const active = items.find((item) => item.active)?.email || "";
        const previousActive = activeAccountRef.current;
        activeAccountRef.current = active;
        setAccount((current) => {
          const currentExists = items.some(
            (item) => item.email.toLowerCase() === current.toLowerCase(),
          );
          // Follow an actual mailbox switch, but do not steal the user's
          // manually selected profile when an unrelated state update arrives.
          if (
            active &&
            (!current || current.toLowerCase() === previousActive.toLowerCase())
          )
            return active;
          if (currentExists) return current;
          return (
            items.find(
              (item) =>
                item.email.toLowerCase() ===
                state.settings.smtpUser.toLowerCase(),
            )?.email ||
            active ||
            items[0]?.email ||
            ""
          );
        });
      });
    };
    loadAccounts();
    const off = api.onChange(loadAccounts);
    return () => {
      live = false;
      off();
    };
  }, [state.settings.smtpUser]);
  const updatePreview = (event: React.FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    setPreview({
      ...profile,
      ...Object.fromEntries(data),
      attachBusinessCard: data.get("attachBusinessCard") === "on",
      attachPersonalCard: data.get("attachPersonalCard") === "on",
    } as Company);
  };
  const previewEmail =
    account || state.settings.smtpUser || "dawson@dawnrisecamp.com";
  const saveCard = async (image?: string, personal = false) => {
    const form = companyFormRef.current;
    if (!form || !accountReady || !form.reportValidity()) return false;
    const data = new FormData(form);
    const ok = await save(
      {
        ...profile,
        ...Object.fromEntries(data),
        attachBusinessCard: data.get("attachBusinessCard") === "on",
        attachPersonalCard: data.get("attachPersonalCard") === "on",
        ...(personal ? { personalCardImage: image } : { cardImage: image }),
      } as Company,
      account || undefined,
    );
    finishFormSave(form, ok);
    return ok;
  };
  return (
    <div className="company-page">
      <header className="page-heading company-page-header">
        <h1>公司资料</h1>
        {accounts.length > 0 && (
          <Select
            className="company-profile-account"
            ariaLabel="公司资料所属发件账号"
            value={account}
            onChange={(next) => navigateSafely(() => setAccount(next))}
            menuMinWidth={320}
            options={accounts.map((item) => ({
              value: item.email,
              label: item.label,
            }))}
          />
        )}
        <button
          className={`button company-save-button${dirty ? " primary" : ""}`}
          type="submit"
          form="company-profile-form"
          disabled={!dirty || !accountReady}
        >
          保存资料
        </button>
      </header>
      <form
        id="company-profile-form"
        className="company-page-scroll"
        ref={companyFormRef}
        onChange={updatePreview}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!accountReady) return;
          const form = e.currentTarget;
          const data = new FormData(form);
          const ok = await save(
            {
              ...profile,
              ...(Object.fromEntries(data) as unknown as AppState["company"]),
              attachBusinessCard: data.get("attachBusinessCard") === "on",
              attachPersonalCard: data.get("attachPersonalCard") === "on",
              // The card editor is a dialog, so its image never reaches FormData.
              ...(profile.cardImage ? { cardImage: profile.cardImage } : {}),
            },
            account || undefined,
          );
          finishFormSave(form, ok);
        }}
      >
        <div className="company-page-content" key={account}>
          <div className="company-details">
            <section
              className="company-panel"
              aria-labelledby="company-info-title"
            >
              <div className="company-panel-heading">
                <Building2 size={20} aria-hidden="true" />
                <h2 id="company-info-title">公司信息</h2>
              </div>
              <div className="form-grid">
                <label>
                  公司名称
                  <input name="name" defaultValue={profile.name} required />
                </label>
                <label>
                  网站
                  <input
                    name="website"
                    type="url"
                    defaultValue={profile.website}
                  />
                </label>
                <label>
                  联系人
                  <input
                    name="contactName"
                    defaultValue={profile.contactName}
                    required
                  />
                </label>
                <label>
                  联系电话
                  <input name="phone" defaultValue={profile.phone} />
                </label>
                <label className="full">
                  地址
                  <input name="address" defaultValue={profile.address} />
                </label>
                <label className="full">
                  产品与服务
                  <textarea
                    name="products"
                    rows={4}
                    defaultValue={profile.products}
                    required
                  />
                </label>
              </div>
            </section>
            <section
              className="company-panel"
              aria-labelledby="company-mail-title"
            >
              <div className="company-panel-heading">
                <Mail size={20} aria-hidden="true" />
                <h2 id="company-mail-title">邮件设置</h2>
              </div>
              <div className="company-mail-fields form-grid">
                <label>
                  邮件语言
                  <Select
                    name="language"
                    ariaLabel="邮件语言"
                    defaultValue={profile.language}
                    options={mailLanguageOptions.some(({ value }) => value === profile.language) || !profile.language
                      ? mailLanguageOptions
                      : [...mailLanguageOptions, { value: profile.language, label: profile.language }]}
                  />
                </label>
                <label>
                  优势与写作约束
                  <textarea
                    name="advantages"
                    rows={3}
                    defaultValue={profile.advantages}
                  />
                </label>
                <label>
                  签名
                  <textarea
                    name="signature"
                    rows={5}
                    defaultValue={profile.signature}
                  />
                </label>
              </div>
            </section>
          </div>
          {catalog && false && (
            <section
              className="company-product-catalog"
              aria-label="实时产品目录"
            >
              <div className="section-title">
                <Building2 size={18} />
                <div>
                  <h2>实时产品目录</h2>
                  <p>
                    直接读取 DawnriseCamp 产品接口，开发信生成时使用同一来源。
                  </p>
                </div>
                <button
                  type="button"
                  className="text-button"
                  disabled={catalogLoading}
                  onClick={() => void loadCatalog()}
                >
                  {catalogLoading ? "正在更新…" : "刷新目录"}
                </button>
              </div>
              {catalogError ? (
                <p className="warning" role="alert">
                  {catalogError}
                </p>
              ) : catalogLoading && !catalog ? (
                <div className="catalog-loading" role="status">
                  <Loader2 size={16} className="spin" /> 正在读取产品目录…
                </div>
              ) : catalog?.products.length ? (
                <>
                  <div className="catalog-meta">
                    <span>{catalog!.products.length} 款产品</span>
                    <span>{catalog!.categories.length} 个分类</span>
                    <time dateTime={catalog!.fetchedAt}>
                      更新于{" "}
                      {new Date(catalog!.fetchedAt).toLocaleString("zh-CN")}
                    </time>
                  </div>
                  <input
                    className="catalog-search"
                    aria-label="搜索产品目录"
                    placeholder="搜索产品名称…"
                    value={catalogQuery}
                    onChange={(event) => setCatalogQuery(event.target.value)}
                  />
                  <div className="catalog-categories">
                    {catalog!.categories.map((category) => (
                      <span key={category}>{category}</span>
                    ))}
                  </div>
                  <div className="catalog-products">
                    {catalog!.products
                      .filter((product) =>
                        product
                          .toLowerCase()
                          .includes(catalogQuery.trim().toLowerCase()),
                      )
                      .map((product) => (
                        <span key={product}>{product}</span>
                      ))}
                  </div>
                </>
              ) : (
                <p className="muted">产品目录暂未返回产品。</p>
              )}
            </section>
          )}
          <section
            className="company-panel company-cards"
            aria-labelledby="company-cards-title"
          >
            <div className="company-panel-heading">
              <Contact size={20} aria-hidden="true" />
              <h2 id="company-cards-title">名片</h2>
            </div>
            <div className="card-previews">
              <section className="card-preview-panel">
                <div className="section-title">
                  <ImageIcon size={18} />
                  <h3>开发信名片预览</h3>
                  <button
                    type="button"
                    className="text-button card-edit-button"
                    onClick={() => setCardOpen(true)}
                  >
                    <Pencil size={13} />
                    编辑名片
                  </button>
                  <label className="card-attach-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      name="attachBusinessCard"
                      defaultChecked={profile.attachBusinessCard !== false}
                    />
                    附带名片
                  </label>
                </div>
                <div
                  className={`company-card-frame card-preview-canvas ${
                    includeBusinessCard(preview) ? "" : "disabled"
                  }`.trim()}
                >
                  <img
                    src={businessCardDataUrl(preview, previewEmail)}
                    alt={`${preview.name || "公司"}开发信名片预览`}
                  />
                </div>
              </section>
              <section className="card-preview-panel">
                <div className="section-title">
                  <ImageIcon size={18} />
                  <h3>个人名片</h3>
                  <button
                    type="button"
                    className="text-button card-edit-button"
                    onClick={() => setPersonalCardOpen(true)}
                  >
                    <Pencil size={13} />
                    替换图片
                  </button>
                  <label className="card-attach-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      name="attachPersonalCard"
                      defaultChecked={profile.attachPersonalCard === true}
                    />
                    附带个人名片
                  </label>
                </div>
                <div className="personal-card-editor card-preview-canvas">
                  <div className="personal-card-image-preview">
                    <img
                      src={personalCardImage(preview)}
                      alt="个人名片图片预览"
                    />
                  </div>
                  <div className="personal-card-fields">
                    <label>
                      姓名
                      <input
                        name="personalName"
                        defaultValue={profile.personalName || "TOM ZHANG"}
                        maxLength={100}
                      />
                    </label>
                    <label>
                      职位
                      <input
                        name="personalTitle"
                        defaultValue={
                          profile.personalTitle || "Sales Manager, Outdoor Gear"
                        }
                        maxLength={160}
                      />
                    </label>
                    <label>
                      邮箱
                      <input
                        name="personalEmail"
                        type="email"
                        defaultValue={
                          profile.personalEmail || "tom@dawnriseteam.com"
                        }
                      />
                    </label>
                    <label>
                      网站
                      <input
                        name="personalWebsite"
                        defaultValue={
                          profile.personalWebsite || "dawnrisecamp.com"
                        }
                        maxLength={200}
                      />
                    </label>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </div>
      </form>
      {personalCardOpen && (
        <Dialog
          title="个人名片图片"
          close={() => setPersonalCardOpen(false)}
          className="business-card-dialog"
        >
          <CardEditor
            company={{ ...preview, cardImage: preview.personalCardImage }}
            from={previewEmail}
            defaultImage={personalCardImage({})}
            close={() => setPersonalCardOpen(false)}
            save={async (image) => {
              const ok = await saveCard(image, true);
              if (ok) setPersonalCardOpen(false);
              return ok;
            }}
          />
        </Dialog>
      )}
      {cardOpen && (
        <Dialog
          title="编辑名片"
          close={() => setCardOpen(false)}
          className="business-card-dialog"
        >
          <CardEditor
            company={preview}
            from={previewEmail}
            close={() => setCardOpen(false)}
            save={async (image) => {
              const ok = await saveCard(image);
              if (ok) setCardOpen(false);
              return ok;
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
function CardEditor({
  company,
  from,
  close,
  save,
  defaultImage,
}: {
  company: Company;
  from: string;
  close: () => void;
  save: (image?: string) => Promise<boolean>;
  defaultImage?: string;
}) {
  const [image, setImage] = useState<string | undefined>(company.cardImage);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const preview =
    image ??
    defaultImage ??
    businessCardDataUrl({ ...company, cardImage: undefined }, from);
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <div className="card-image-preview">
        <img src={preview} alt="名片预览" />
      </div>

      {error && <p className="card-edit-error">{error}</p>}
      <div className="dialog-footer">
        {image && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setImage(undefined);
              setError("");
            }}
          >
            恢复内置名片
          </button>
        )}
        <label className="button card-image-pick">
          <ImageIcon size={14} />
          {loading ? "正在处理图片…" : image ? "替换图片" : "选择图片"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="选择名片图片"
            disabled={loading}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setLoading(true);
              setError("");
              try {
                setImage(await prepareCardImage(file));
              } catch (e) {
                setError(e instanceof Error ? e.message : "这张图片无法使用");
              } finally {
                setLoading(false);
              }
            }}
          />
        </label>
        <button type="button" className="button" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="button primary"
          disabled={loading}
          onClick={async () => {
            setLoading(true);
            try {
              if (!(await save(image))) setError("保存失败，请重试");
            } finally {
              setLoading(false);
            }
          }}
        >
          保存名片
        </button>
      </div>
    </div>
  );
}

export function SettingsForm({
  state,
  save,
  busy,
  clearDemo,
}: {
  state: AppState;
  clearDemo: () => void;
  save: (
    s: Settings,
    apiKey?: string,
    smtpPassword?: string,
  ) => Promise<boolean>;
  busy: boolean;
}) {
  const s = state.settings;
  const { ref: formRef, dirty } = useDirtyForm();
  return (
    <div className="form-page settings-page">
      <div className="settings-content">
        <div className="page-heading settings-heading">
          <div>
            <h1>设置</h1>
            {dirty && <span className="save-state">未保存</span>}
          </div>
          <button
            className="button primary settings-save"
            type="submit"
            form="workspace-settings"
            disabled={busy || !dirty}
          >
            {busy ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <Check size={16} />
            )}
            {busy ? "正在保存…" : "保存设置"}
          </button>
        </div>
        {state.demo && (
          <div className="demo-settings">
            <span>示例空间</span>
            <button className="button" onClick={clearDemo}>
              进入真实工作区
              <ArrowRight size={14} />
            </button>
          </div>
        )}
        <form
          id="workspace-settings"
          ref={formRef}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const d = new FormData(form);
            const saved = await save(
              {
                ...s,
                provider: String(d.get("provider") || s.provider),
                model: String(d.get("model") || s.model),
                baseUrl: d.get("provider")
                  ? String(d.get("baseUrl") ?? "")
                  : s.baseUrl,
                smtpHost: d.has("smtpHost")
                  ? String(d.get("smtpHost"))
                  : s.smtpHost,
                smtpPort: d.has("smtpPort")
                  ? Number(d.get("smtpPort"))
                  : s.smtpPort,
                smtpUser: d.has("smtpUser")
                  ? String(d.get("smtpUser"))
                  : s.smtpUser,
                smtpSecure: s.smtpSecure,
                intervalSeconds: Number(d.get("intervalSeconds")),
                dailyLimit: Number(d.get("dailyLimit")),
                sendScheduleEnabled: d.get("sendScheduleEnabled") === "on",
                sendScheduleTime: String(
                  d.get("sendScheduleTime") || s.sendScheduleTime || "20:00",
                ),
                sendBatchMin: Number(
                  d.get("sendBatchMin") || s.sendBatchMin || 10,
                ),
                sendBatchMax: Number(
                  d.get("sendBatchMax") || s.sendBatchMax || 20,
                ),
                generationConcurrency: Number(d.get("generationConcurrency")),
              },
              undefined,
              String(d.get("smtpPassword") || "") || undefined,
            );
            finishFormSave(form, saved);
            if (saved) {
              const password = form.elements.namedItem(
                "smtpPassword",
              ) as HTMLInputElement | null;
              if (password) password.value = "";
            }
          }}
        >
          <div className="settings-layout">
            <div className="settings-main">
              <ModelSettings settings={s} />
              <MailAccounts settings={s} save={save} busy={busy} />
              <WorkspacePanel
                state={state}
                command={async (c) => {
                  try {
                    await api.command(c);
                    return true;
                  } catch {
                    return false;
                  }
                }}
              />
            </div>
            <aside className="settings-side">
              <section className="settings-section settings-analysis">
                <div className="section-title">
                  <Users size={18} />
                  <h2>客户分析</h2>
                </div>
                <label>
                  同时分析客户数
                  <Select
                    name="generationConcurrency"
                    ariaLabel="同时分析客户数"
                    defaultValue={String(s.generationConcurrency ?? 3)}
                    options={[1, 2, 3, 4, 5].map((count) => ({
                      value: String(count),
                      label: `${count} 个智能体`,
                    }))}
                  />
                </label>
              </section>
              <section className="settings-section settings-policy">
                <div className="section-title">
                  <Clock3 size={18} />
                  <h2>发送节奏</h2>
                </div>
                <div className="settings-policy-grid">
                  <label>
                    <span>发送间隔</span>
                    <span className="settings-number-field">
                      <input
                        name="intervalSeconds"
                        type="number"
                        min={10}
                        required
                        aria-label="发送间隔（秒）"
                        defaultValue={s.intervalSeconds}
                      />
                      <span>秒</span>
                    </span>
                  </label>
                  <label>
                    <span>每日上限</span>
                    <span className="settings-number-field">
                      <input
                        name="dailyLimit"
                        type="number"
                        min={1}
                        required
                        aria-label="每日上限（封）"
                        defaultValue={s.dailyLimit}
                      />
                      <span>封</span>
                    </span>
                  </label>
                  <label className="settings-policy-toggle">
                    <span>定时批量发送</span>
                    <input
                      name="sendScheduleEnabled"
                      type="checkbox"
                      defaultChecked={s.sendScheduleEnabled === true}
                    />
                  </label>
                  <label>
                    <span>开始发送时间</span>
                    <span className="settings-number-field">
                      <input
                        name="sendScheduleTime"
                        type="time"
                        aria-label="定时发送开始时间"
                        defaultValue={s.sendScheduleTime || "20:00"}
                      />
                    </span>
                  </label>
                  <label>
                    <span>每批数量</span>
                    <span className="settings-range-field">
                      <input
                        name="sendBatchMin"
                        type="number"
                        min={1}
                        max={1000}
                        required
                        aria-label="每批最少发送数量"
                        defaultValue={s.sendBatchMin || 10}
                      />
                      <span>–</span>
                      <input
                        name="sendBatchMax"
                        type="number"
                        min={1}
                        max={1000}
                        required
                        aria-label="每批最多发送数量"
                        defaultValue={s.sendBatchMax || 20}
                      />
                      <span>封</span>
                    </span>
                  </label>
                </div>
              </section>
              <UpdatePanel />
            </aside>
          </div>
        </form>
      </div>
    </div>
  );
}
