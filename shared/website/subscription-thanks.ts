import { z } from "zod";
import type { WebsiteSubscriptions } from "./inquiries.js";

export const subscriptionThanksConfigSchema = z.object({
  enabled: z.boolean(),
  senderId: z.string().max(500),
  subject: z
    .string()
    .trim()
    .max(300)
    .regex(/^[^\r\n]*$/),
  body: z.string().trim().max(30000),
});
export type SubscriptionThanksConfig = z.infer<
  typeof subscriptionThanksConfigSchema
>;
export const defaultSubscriptionThanks: SubscriptionThanksConfig = {
  enabled: false,
  senderId: "",
  subject: "Thanks for subscribing to Dawnrise Camp",
  body: "Hi there,\n\nThank you for subscribing to Dawnrise Camp. We’ll keep you up to date with our latest products and news. If you have any questions, feel free to reply to this email.\n\nBest regards,\nThe Dawnrise Camp team",
};
export type SubscriptionThanksOutcome =
  "pending" | "sent" | "failed" | "uncertain";
export type SubscriptionThanksStatus = {
  config: SubscriptionThanksConfig;
  connected: boolean;
  rows?: WebsiteSubscriptions;
  outcomes: Record<string, SubscriptionThanksOutcome>;
  syncedAt?: number;
  error?: string;
};
