import { I18nScope } from "@evinvest/i18n/react";

import { routeMessages } from "@/shared/config/i18n";
import { currentLocale } from "@/shared/config/locale";
import { SettingsView } from "@/views/settings/ui/settings-view";

export default async function SettingsPage() {
  const locale = await currentLocale();
  return (
    <I18nScope messages={routeMessages(locale, "app/[locale]/(app)/settings/page.tsx")}>
      <SettingsView />
    </I18nScope>
  );
}
