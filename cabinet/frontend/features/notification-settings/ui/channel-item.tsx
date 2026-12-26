"use client";

import type { Translate } from "@evinvest/i18n";
import { useT } from "@evinvest/i18n/react";

import { setChannel } from "@/entities/notification/model/notification-resource";
import type { Change } from "@/features/notification-settings/model/use-change";
import { SettingRow } from "@/features/notification-settings/ui/setting-row";
import type { NotificationChannel } from "@/shared/contracts";
import { wordFor } from "@/shared/lib/wire-words";

const channelWords = (t: Translate): Readonly<Record<string, string>> => ({
  in_app: t("notify.channel.inApp", "In the cabinet"),
  email: t("notify.channel.email", "By email"),
});

export function ChannelItem({ channel, change }: { channel: NotificationChannel; change: Change }) {
  const t = useT();
  const { channel: id, label, description, enabled, account_enabled: accountOn } = channel;
  const key = `channel ${id}`;
  return (
    <li className="border-t border-border py-3.5">
      <SettingRow
        label={wordFor(channelWords(t), id) ?? label}
        note={
          (description || !accountOn) && (
            <>
              {description && <p>{description}</p>}
              {!accountOn && <p className="text-accent-warn">{t("notify.channel.accountOff", "This channel is off for your whole EV account, so nothing is sent through it.")}</p>}
            </>
          )
        }
        on={change.shown(key, enabled)}
        onChange={(on) => void change.change(key, on, () => setChannel({ channel: id, enabled: on }))}
      />
    </li>
  );
}
