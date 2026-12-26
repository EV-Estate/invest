"use client";

import { useT } from "@evinvest/i18n/react";

import { NotificationSettings } from "@/features/notification-settings";
import { StaggerItem } from "@/shared/ui/motion";
import { PageFrame } from "@/shared/ui/page-frame";

export function SettingsView() {
  const t = useT();
  return (
    <PageFrame title={t("settings.title", "Invest notifications")} description={t("settings.subtitle", "What invest tells you about, and how")} width="content">
      <StaggerItem>
        <NotificationSettings />
      </StaggerItem>
    </PageFrame>
  );
}
