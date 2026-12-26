// The Invest section of the caller's notification settings — `/api/notifications/*` — as the
// invest BFF emits it (`cabinet/backend/src/dto.rs`, the `notification settings` section).

import * as z from "zod/mini";

import { openWord } from "./wire";

export const notificationTopicSchema = z.object({
  topic: z.string(),
  /** `label`, `description` and `required_reason` are the publisher's words, in English. */
  label: z.string(),
  description: z.string(),
  subscribed: z.boolean(),
  /** Means something only while `subscribed`. */
  email_enabled: z.boolean(),
  /** On and locked, its mail too. */
  required: z.boolean(),
  required_reason: z.nullable(z.string()),
});
export type NotificationTopic = z.infer<typeof notificationTopicSchema>;

export const notificationChannelSchema = z.object({
  channel: openWord<"in_app" | "email">(),
  label: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  /** False while the account's own switch of this channel is off: nothing goes out then. */
  account_enabled: z.boolean(),
});
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const notificationSettingsSchema = z.object({
  topics: z.array(notificationTopicSchema),
  /** `null` while concierge has no switches per product. */
  channels: z.nullable(z.array(notificationChannelSchema)),
  /** The account's switches, over every product. Read-only here. */
  account: z.object({ in_app_enabled: z.boolean(), email_enabled: z.boolean(), email: z.string(), email_verified: z.boolean() }),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
