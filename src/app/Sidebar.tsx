import {
  Building2,
  FileText,
  Inbox,
  Mail,
  MessagesSquare,
  MessageSquare,
  Newspaper,
  PanelLeftClose,
  Package,
  Send,
  Settings2,
  ShieldCheck,
  Users,
} from "lucide-react";
import { countRecentUnread, recentMailboxLimit } from "../../shared/mail/gmail";
import type { MailboxSnapshot } from "../../shared/mail/gmail";
import { UpdateShortcut } from "./updates/UpdatePrompt";
const navGroups = [
  {
    label: "客户开发",
    items: [
      { id: "customers", icon: Users, label: "客户" },
      { id: "review", icon: ShieldCheck, label: "审批中心" },
      { id: "queue", icon: Send, label: "发送中心" },
      { id: "inbox", icon: Inbox, label: "邮箱" },
    ],
  },
  {
    label: "网站管理",
    items: [
      { id: "website-inquiries", icon: MessageSquare, label: "网站联系" },
      { id: "website-news", icon: Newspaper, label: "新闻发布" },
      { id: "website-chat", icon: MessagesSquare, label: "在线对话" },
      { id: "website-products", icon: Package, label: "网站商品" },
    ],
  },
  {
    label: "资料管理",
    items: [
      { id: "company", icon: Building2, label: "公司资料" },
      { id: "products", icon: Package, label: "产品目录" },
      { id: "templates", icon: FileText, label: "邮件模板" },
    ],
  },
];
const navItems = navGroups.flatMap(({ items }) => items);

export const isWebsitePage = (page: string) =>
  [
    "website-inquiries",
    "website-news",
    "website-chat",
    "website-products",
  ].includes(page);
export function pageTitle(page: string) {
  return page === "settings"
    ? "设置"
    : (navItems.find((n) => n.id === page)?.label ?? "工作区");
}
export function Sidebar({
  page,
  switchPage,
  mailbox,
  reviewCount,
  websitePending,
  websiteChatUnread,
  collapsed,
  setCollapsed,
  companyName,
}: {
  page: string;
  switchPage: (page: string) => void;
  mailbox: MailboxSnapshot;
  reviewCount: number;
  websitePending: number;
  websiteChatUnread: number;
  collapsed: boolean;
  setCollapsed: (value: boolean) => void;
  companyName: string;
}) {
  const mailboxUnread = mailbox.unreadByAccount
    ? Object.values(mailbox.unreadByAccount).reduce(
        (sum, count) => sum + count,
        0,
      )
    : countRecentUnread(mailbox.messages);
  return (
    <aside className="sidebar">
      <button
        className="brand"
        onClick={() => switchPage("review")}
        aria-label="IntelMail 首页"
      >
        <span className="brand-mark">
          <Mail size={20} />
        </span>
        <span>
          Intel<span className="brand-light">Mail</span>
        </span>
      </button>
      <nav className="sidebar-nav" aria-label="主导航">
        {navGroups.map((group) => (
          <div
            className="sidebar-nav-group"
            key={group.label}
            role="group"
            aria-label={group.label}
          >
            <div className="sidebar-nav-label" aria-hidden="true">
              {group.label}
            </div>
            {group.items.map((n) => (
              <button
                key={n.id}
                className={page === n.id ? "nav-item active" : "nav-item"}
                aria-label={n.label}
                aria-current={page === n.id ? "page" : undefined}
                aria-description={
                  n.id === "website-inquiries" && websitePending > 0
                    ? `${websitePending} 条网站留言待回复`
                    : n.id === "website-chat" && websiteChatUnread > 0
                      ? `${websiteChatUnread} 条在线消息未读`
                      : undefined
                }
                title={
                  n.id === "inbox"
                    ? `各邮箱最近 ${recentMailboxLimit} 封邮件中，共 ${mailboxUnread} 封未读`
                    : n.id === "website-inquiries" && websitePending > 0
                      ? `${websitePending} 条网站留言待回复`
                      : n.id === "website-chat" && websiteChatUnread > 0
                        ? `${websiteChatUnread} 条在线消息未读`
                        : n.label
                }
                onClick={() => switchPage(n.id)}
              >
                <n.icon size={18} />
                <span>{n.label}</span>
                {n.id === "review" && reviewCount > 0 && <b>{reviewCount}</b>}
                {n.id === "inbox" && mailboxUnread > 0 && (
                  <b className="unread-count" aria-hidden="true">
                    {mailboxUnread}
                  </b>
                )}
                {n.id === "website-inquiries" && websitePending > 0 && (
                  <b className="unread-count" aria-hidden="true">
                    {websitePending}
                  </b>
                )}
                {n.id === "website-chat" && websiteChatUnread > 0 && (
                  <b className="unread-count" aria-hidden="true">
                    {websiteChatUnread}
                  </b>
                )}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <UpdateShortcut />
        <button
          className={`nav-item ${page === "settings" ? "active" : ""}`}
          aria-label="设置"
          aria-current={page === "settings" ? "page" : undefined}
          title="设置"
          onClick={() => switchPage("settings")}
        >
          <Settings2 size={18} />
          <span>设置</span>
        </button>
        <div className="profile">
          <span
            className={`profile-name ${mailbox.account ? "connected" : ""}`}
            title={
              mailbox.account
                ? mailbox.syncing
                  ? `${mailbox.account} · 正在同步`
                  : mailbox.lastSyncedAt
                    ? `${mailbox.account} · 已同步 ${new Date(mailbox.lastSyncedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
                    : mailbox.account
                : companyName || "本地工作区"
            }
          >
            {mailbox.account ? (
              <>
                <i
                  aria-hidden="true"
                  className={mailbox.syncing ? "syncing" : ""}
                />
                {mailbox.account}
              </>
            ) : (
              companyName || "本地工作区"
            )}
          </span>
          <button
            className="icon-button"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}
