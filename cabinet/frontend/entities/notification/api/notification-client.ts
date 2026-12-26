// Browser → BFF client of the Invest section of the notification settings. Every change
// answers the settings after it.

import type { NotificationSettings } from "@/shared/contracts";
import { notificationSettingsSchema } from "@/shared/contracts/notifications";
import { getJson, postJson } from "@/shared/lib/api-client";

export interface TopicChange {
  topic: string;
  subscribed: boolean;
  email_enabled: boolean;
}

export interface ChannelChange {
  channel: string;
  enabled: boolean;
}

export const fetchNotificationSettings = (): Promise<NotificationSettings> => getJson("/api/notifications/settings", notificationSettingsSchema);
export const postTopic = (change: TopicChange): Promise<NotificationSettings> => postJson("/api/notifications/topics", change, notificationSettingsSchema);
export const postChannel = (change: ChannelChange): Promise<NotificationSettings> => postJson("/api/notifications/channels", change, notificationSettingsSchema);
