import type { ReactNode } from "react";
import { Mail } from "lucide-react";
import "./mail-account-row.css";

export function MailAccountRow({
  name,
  status,
  active = false,
  children,
}: {
  name: string;
  status: string;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="mail-connection-row">
      <div className="mail-connection-identity">
        <span className="gmail-card-icon" aria-hidden="true">
          <Mail size={18} />
        </span>
        <strong title={name}>{name}</strong>
        <span className={`mail-connection-status ${active ? "active" : ""}`}>
          {status}
        </span>
      </div>
      <div className="mail-connection-actions">{children}</div>
    </div>
  );
}
