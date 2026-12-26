"use client";

import { useT } from "@evinvest/i18n/react";
import { Alert, AlertDescription, Card, CardContent, Skeleton } from "@evinvest/uikit";
import { Info } from "lucide-react";
import { type ReactNode, useId } from "react";

import { notificationSettingsResource } from "@/entities/notification/model/notification-resource";
import { useChange } from "@/features/notification-settings/model/use-change";
import { ChannelItem } from "@/features/notification-settings/ui/channel-item";
import { TopicItem } from "@/features/notification-settings/ui/topic-item";
import type { NotificationSettings as Settings } from "@/shared/contracts";
import { errorMessage, RequestError } from "@/shared/lib/api-client";
import { useResource } from "@/shared/lib/resource";
import { ReadState } from "@/shared/ui/read-state";

type Heading = "h2" | "h3" | "h4";

export function NotificationSettings({ headingAs = "h2" }: { headingAs?: Heading }) {
  const t = useT();
  const read = useResource(notificationSettingsResource);
  const none = noSettings(read.error, t);
  // Also over settings read earlier: their switches would answer with the same refusal.
  if (none !== null) {
    return (
      <Alert>
        <Info className="size-4" />
        <AlertDescription>{none}</AlertDescription>
      </Alert>
    );
  }
  return (
    <ReadState read={read} skeleton={<Skeleton className="h-64 w-full" />}>
      {(settings) => <Sections settings={settings} headingAs={headingAs} />}
    </ReadState>
  );
}

/** Answers that no retry changes: this person has nothing to set here. */
function noSettings(error: Error | null, t: ReturnType<typeof useT>): string | null {
  const code = error instanceof RequestError ? error.apiCode : null;
  if (code === "not_a_member") return errorMessage(error, t);
  if (code === "scope_closed") return t("notify.closed", "Invest is closed and sends no notices.");
  return null;
}

function Sections({ settings, headingAs }: { settings: Settings; headingAs: Heading }) {
  const t = useT();
  const change = useChange();
  const { topics, channels, account } = settings;
  return (
    <div className="flex flex-col gap-4">
      {change.error !== null && (
        <Alert tone="error" role="alert">
          <AlertDescription>{errorMessage(change.error, t)}</AlertDescription>
        </Alert>
      )}
      <Section headingAs={headingAs} title={t("notify.topics", "What to tell you about")} note={mailNote(account, t)}>
        {topics.length > 0 ? topics.map((topic) => <TopicItem key={topic.topic} topic={topic} change={change} />) : <li className="border-t border-border py-3.5 text-sm text-ink-soft">{t("notify.noTopics", "Invest has no notices to choose from yet.")}</li>}
      </Section>
      {channels !== null && channels.length > 0 && (
        <Section headingAs={headingAs} title={t("notify.channels", "How invest reaches you")}>
          {channels.map((channel) => (
            <ChannelItem key={channel.channel} channel={channel} change={change} />
          ))}
        </Section>
      )}
    </div>
  );
}

/** Why mail may not arrive whatever the switches here say. */
function mailNote(account: Settings["account"], t: ReturnType<typeof useT>): string | null {
  if (!account.email_enabled) return t("notify.emailOff", "Email is off for your whole EV account, so invest sends you none.");
  if (!account.email_verified) return t("notify.emailUnverified", "Your address {email} isn't confirmed, so no email is sent to it.", { email: account.email });
  return null;
}

function Section({ headingAs: Heading, title, note, children }: { headingAs: Heading; title: string; note?: string | null; children: ReactNode }) {
  const id = useId();
  return (
    <Card className="py-0">
      <CardContent className="px-4">
        <section aria-labelledby={id}>
          <div className="flex flex-col gap-1 py-3.5">
            <Heading id={id} className="text-sm font-semibold tracking-normal text-ink">
              {title}
            </Heading>
            {note && <p className="text-xs text-accent-warn wrap-anywhere">{note}</p>}
          </div>
          <ul>{children}</ul>
        </section>
      </CardContent>
    </Card>
  );
}
