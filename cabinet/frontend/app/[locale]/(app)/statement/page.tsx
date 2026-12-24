import { I18nScope } from "@evinvest/i18n/react";

import { StatementView } from "@/views/statement/ui/statement-view";
import { routeMessages } from "@/shared/config/i18n";
import { currentLocale } from "@/shared/config/locale";

export default async function Page() {
  const locale = await currentLocale();
  return (
    <I18nScope messages={routeMessages(locale, "app/[locale]/(app)/statement/page.tsx")}>
      <StatementView />
    </I18nScope>
  );
}
