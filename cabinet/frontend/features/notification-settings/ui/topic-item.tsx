"use client";

import { useT } from "@evinvest/i18n/react";
import { Lock } from "lucide-react";

import { setTopic } from "@/entities/notification/model/notification-resource";
import type { Change } from "@/features/notification-settings/model/use-change";
import { SettingRow } from "@/features/notification-settings/ui/setting-row";
import type { NotificationTopic } from "@/shared/contracts";

export function TopicItem({ topic, change }: { topic: NotificationTopic; change: Change }) {
  const t = useT();
  const { topic: id, label, description, subscribed, email_enabled: email, required, required_reason: reason } = topic;
  const followed = change.shown(id, subscribed);
  return (
    <li className="flex flex-col gap-3 border-t border-border py-3.5">
      <SettingRow
        label={label}
        note={
          (description || required) && (
            <>
              {description && <p>{description}</p>}
              {required && (
                <p className="flex items-start gap-1.5">
                  <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
                  <span>{reason ? t("notify.requiredBecause", "Always on. Reason: {reason}", { reason }) : t("notify.required", "Always on. You can't switch this notice off.")}</span>
                </p>
              )}
            </>
          )
        }
        on={followed}
        locked={required}
        onChange={(on) => void change.change(id, on, () => setTopic({ topic: id, subscribed: on, email_enabled: email }))}
      />
      {followed && (
        <SettingRow
          label={t("notify.byEmail", "Also by email")}
          name={t("notify.topicByEmail", "{topic}: also by email", { topic: label })}
          on={change.shown(`${id} email`, email)}
          locked={required}
          onChange={(on) => void change.change(`${id} email`, on, () => setTopic({ topic: id, subscribed, email_enabled: on }))}
        />
      )}
    </li>
  );
}
