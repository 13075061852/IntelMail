import { z } from "zod";

export const modelSelectionSchema = z.object({
  provider: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9-]+$/),
  model: z.string().trim().min(1).max(200),
});
export type ModelSelection = z.infer<typeof modelSelectionSchema>;

export type AuthMethod = "oauth" | "api_key";
export type AccountInfo = {
  id: string;
  label: string;
  type: AuthMethod;
  active: boolean;
};
export type ProviderInfo = {
  id: string;
  name: string;
  canOAuth: boolean;
  canApiKey: boolean;
  subscription: boolean;
  configured: boolean;
  accounts: AccountInfo[];
};
export type ModelInfo = { provider: string; id: string; name: string };
export type LoginPrompt = {
  id: string;
  message: string;
  placeholder?: string;
} & (
  | { type: "text" | "secret" | "manual_code" }
  | {
      type: "select";
      options: { id: string; label: string; description?: string }[];
    }
);
export type LoginNotice =
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string }
  | {
      type: "info" | "progress";
      message: string;
      links?: { url: string; label?: string }[];
    };
export type LoginFlow = {
  id: string;
  providerId: string;
  phase: "starting" | "waiting" | "done" | "error" | "cancelled";
  prompt?: LoginPrompt;
  notice?: LoginNotice;
  authorization?: { url: string; userCode?: string };
  error?: string;
};
export type AuthSnapshot = {
  providers: ProviderInfo[];
  models: ModelInfo[];
  flow?: LoginFlow;
  preview?: boolean;
};
export type AuthAction =
  | { type: "login"; providerId: string; method: AuthMethod }
  | { type: "respond"; flowId: string; promptId: string; value: string }
  | { type: "cancel"; flowId: string }
  | { type: "logout"; providerId: string }
  | { type: "switch" | "remove"; providerId: string; accountId: string }
  | { type: "open"; flowId: string; url: string };
export const connectedProviders = (snapshot?: AuthSnapshot) =>
  snapshot?.providers.filter(
    (provider) =>
      provider.configured &&
      provider.accounts.some((account) => account.active),
  ) ?? [];
export function connectedModels(
  snapshot: AuthSnapshot | undefined,
  providerId: string,
): ModelInfo[] {
  if (
    !connectedProviders(snapshot).some((provider) => provider.id === providerId)
  )
    return [];
  return [
    ...new Map(
      (snapshot?.models ?? [])
        .filter((model) => model.provider === providerId)
        .map((model) => [model.id, model]),
    ).values(),
  ];
}
export function reconcileModelSelection(
  snapshot: AuthSnapshot,
  providerId: string,
  modelId: string,
) {
  const providers = connectedProviders(snapshot);
  const nextProvider = providers.some((provider) => provider.id === providerId)
    ? providerId
    : (providers[0]?.id ?? "");
  if (!nextProvider) return { providerId: "", modelId: "" };
  const models = connectedModels(snapshot, nextProvider);
  const nextModel =
    providerId === nextProvider &&
    (nextProvider === "custom" || models.some((model) => model.id === modelId))
      ? modelId
      : (models[0]?.id ?? "");
  return { providerId: nextProvider, modelId: nextModel };
}
export const flowActive = (flow?: LoginFlow) =>
  !!flow && ["starting", "waiting"].includes(flow.phase);
