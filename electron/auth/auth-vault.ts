import { createHash, randomUUID } from "node:crypto";
import type {
  Credential,
  CredentialStore,
  AuthOperationOptions,
} from "@earendil-works/pi-ai";
import type { AccountInfo } from "../../shared/auth.js";
export interface SecretStorage {
  secret(id: string): string | undefined;
  setSecret(id: string, value: string): void;
  deleteSecret(id: string): void;
  secretIds(prefix: string): string[];
}
type Account = {
  id: string;
  label: string;
  identity: string;
  credential: Credential;
};
type VaultData = { activeId?: string; accounts: Account[] };
const prefix = "model-auth:";
function metadata(credential: Credential): { identity: string; label: string } {
  if (credential.type === "api_key") {
    const key = JSON.stringify({
      key: credential.key,
      env: Object.fromEntries(
        Object.entries(credential.env ?? {}).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      ),
    });
    return {
      identity: createHash("sha256").update(key).digest("hex"),
      label: credential.key
        ? `Key · ...${credential.key.slice(-4)}`
        : "API 配置",
    };
  }
  let claims: Record<string, unknown> = {};
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(credential.access.split(".")[1], "base64url").toString(),
    );
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded))
      claims = decoded as Record<string, unknown>;
  } catch {}
  const profile = claims["https://api.openai.com/profile"] as
    { email?: string } | undefined;
  const email =
    typeof claims.email === "string" ? claims.email : profile?.email;
  const account =
    typeof credential.accountId === "string"
      ? credential.accountId
      : typeof claims.sub === "string"
        ? claims.sub
        : undefined;
  // JWT claims are display hints only, never an authorization decision.
  return {
    identity:
      account ||
      email ||
      createHash("sha256").update(credential.refresh).digest("hex"),
    label: (email || account || "订阅账号").slice(0, 100),
  };
}
export class AuthVault implements CredentialStore {
  private tails = new Map<string, Promise<unknown>>();
  private capturing = new Set<string>();
  constructor(private storage: SecretStorage) {}
  private load(providerId: string): VaultData {
    const value = this.storage.secret(prefix + providerId);
    return value ? JSON.parse(value) : { accounts: [] };
  }
  private save(providerId: string, value: VaultData) {
    this.storage.setSecret(prefix + providerId, JSON.stringify(value));
  }
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(id) ?? Promise.resolve()).then(fn);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.tails.set(id, tail);
    void tail.then(() => {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    });
    return result;
  }
  activeAccount(id: string) {
    const data = this.load(id);
    const account = data.accounts.find((a) => a.id === data.activeId);
    return account
      ? { accountId: account.id, credential: account.credential }
      : undefined;
  }
  async read(id: string, options?: AuthOperationOptions) {
    options?.signal?.throwIfAborted();
    const data = this.load(id);
    return data.accounts.find((a) => a.id === data.activeId)?.credential;
  }
  async list() {
    const result = [];
    for (const key of this.storage.secretIds(prefix)) {
      const providerId = key.slice(prefix.length);
      const credential = await this.read(providerId);
      if (credential) result.push({ providerId, type: credential.type });
    }
    return result;
  }
  modify(
    id: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ) {
    return this.serial(id, async () => {
      options?.signal?.throwIfAborted();
      const data = this.load(id);
      const current = data.accounts.find((a) => a.id === data.activeId);
      const credential = await fn(current?.credential);
      options?.signal?.throwIfAborted();
      if (!credential) return current?.credential;
      const meta = metadata(credential);
      let target = this.capturing.has(id)
        ? data.accounts.find(
            (a) =>
              a.identity === meta.identity &&
              a.credential.type === credential.type,
          )
        : current;
      if (!target) {
        target = { id: randomUUID(), ...meta, credential };
        data.accounts.push(target);
      } else {
        target.credential = credential;
        target.identity = meta.identity;
        if (meta.label.includes("@") || !target.label.includes("@"))
          target.label = meta.label;
      }
      data.activeId = target.id;
      this.save(id, data);
      return credential;
    });
  }
  delete(id: string, options?: AuthOperationOptions) {
    return this.serial(id, async () => {
      options?.signal?.throwIfAborted();
      const data = this.load(id);
      data.activeId = undefined;
      this.save(id, data);
    });
  }
  async capture<T>(id: string, fn: () => Promise<T>) {
    this.capturing.add(id);
    try {
      return await fn();
    } finally {
      this.capturing.delete(id);
    }
  }
  accounts(id: string): AccountInfo[] {
    const data = this.load(id);
    return data.accounts.map((a) => ({
      id: a.id,
      label: a.label,
      type: a.credential.type,
      active: a.id === data.activeId,
    }));
  }
  switch(id: string, accountId: string) {
    return this.serial(id, async () => {
      const data = this.load(id);
      if (!data.accounts.some((a) => a.id === accountId))
        throw new Error("账号不存在");
      data.activeId = accountId;
      this.save(id, data);
    });
  }
  remove(id: string, accountId: string) {
    return this.serial(id, async () => {
      const data = this.load(id);
      if (!data.accounts.some((a) => a.id === accountId))
        throw new Error("账号不存在");
      data.accounts = data.accounts.filter((a) => a.id !== accountId);
      if (data.activeId === accountId) data.activeId = undefined;
      this.save(id, data);
    });
  }
}
