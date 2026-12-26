"use client";

import { type ChannelChange, fetchNotificationSettings, postChannel, postTopic, type TopicChange } from "@/entities/notification/api/notification-client";
import type { NotificationSettings } from "@/shared/contracts";
import { RequestError } from "@/shared/lib/api-client";
import { TAG } from "@/shared/lib/cache-tags";
import { defineResource, revalidateTag } from "@/shared/lib/resource";

export const notificationSettingsResource = defineResource({
  name: "notifications.settings",
  fetch: fetchNotificationSettings,
  tags: [TAG.notifications],
});

async function publishing(change: Promise<NotificationSettings>): Promise<void> {
  try {
    notificationSettingsResource.publish(await change);
  } catch (error) {
    // A change whose answer was lost may have been taken.
    revalidateTag(TAG.notifications);
    throw error;
  }
}

export const setTopic = (change: TopicChange): Promise<void> => publishing(postTopic(change));

/** Resolves when concierge has no switches per product: the block goes away, and that is all
 *  the reader needs to know. */
export async function setChannel(change: ChannelChange): Promise<void> {
  try {
    await publishing(postChannel(change));
  } catch (error) {
    if (!(error instanceof RequestError && error.apiCode === "channels_unavailable")) throw error;
    const known = notificationSettingsResource.peek();
    if (known) notificationSettingsResource.publish({ ...known, channels: null });
  }
}
