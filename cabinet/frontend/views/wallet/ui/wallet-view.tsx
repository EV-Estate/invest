"use client";

import { useT } from "@evinvest/i18n/react";

import { Wallet } from "@evinvest/banking/react";

import { useMfeNavigate } from "@/shared/lib/use-mfe-navigate";
import { useWalletElement } from "@/shared/lib/platform-mfe";
import { PageFrame } from "@/shared/ui/page-frame";
import { MountFailed, MountSkeleton } from "@/shared/ui/mount-frame";

// The invest scope this host runs; the element shows its compartment beside main.
const SCOPE = "invest";

/**
 * Banking's wallet, scoped to invest: balances and history here, every money action in a
 * popup on evinvest.ltd (D8, D9). The cabinet never moves money itself.
 */
export function WalletView() {
  const t = useT();
  const element = useWalletElement("wallet");
  const onNavigate = useMfeNavigate();

  return (
    <PageFrame title={t("wallet.title", "Wallet")} description={t("wallet.subtitle", "Your invest balance and the main account behind it")} width="content">
      {element.status === "loading" && <MountSkeleton />}
      {element.status === "failed" && <MountFailed message={t("wallet.loadFailed", "The wallet did not load. Your money is not affected.")} onRetry={element.retry} />}
      {element.status === "ready" && (
        <Wallet
          scriptUrl={element.entry.scriptUrl}
          scope={SCOPE}
          onNavigate={onNavigate}
          fallback={<MountSkeleton />}
        />
      )}
    </PageFrame>
  );
}
