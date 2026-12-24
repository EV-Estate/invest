"use client";

// The order card of a product page: subscribe or redeem, one at a time.

import { useT } from "@evinvest/i18n/react";
import { Card, CardContent, Tabs, TabsContent, TabsTrigger } from "@evinvest/uikit";

import type { FundNav, Position, Redemption, Subscription } from "@/shared/contracts";
import { CabinetTabsList } from "@/shared/ui/tabs-list";
import type { Deal } from "@/views/invest/lib/use-deal";
import { RedeemPanel } from "@/views/invest/ui/redeem-panel";
import { SubscribePanel } from "@/views/invest/ui/subscribe-panel";

export type Side = "subscribe" | "redeem";

interface OrderCardProps {
  side: Side;
  onSide: (side: Side) => void;
  fund: string;
  nav: FundNav;
  /** `null` while the caller owns nothing here, or nobody could say. */
  held: Position | null;
  /** The positions answered: only then is "you hold no units" a fact. */
  positionsRead: boolean;
  closed: boolean;
  inKind: boolean;
  subscribeBlocked: boolean;
  subscribing: Deal<Subscription>;
  redeeming: Deal<Redemption>;
}

export function OrderCard({ side, onSide, fund, nav, held, positionsRead, closed, inKind, subscribeBlocked, subscribing, redeeming }: OrderCardProps) {
  const t = useT();
  return (
    <Card className="py-4">
      <CardContent className="px-4">
        <Tabs value={side} onValueChange={(next) => (next === "subscribe" || next === "redeem") && onSide(next)}>
          <CabinetTabsList className="w-full">
            {!closed && (
              <TabsTrigger value="subscribe" className="flex-1">
                {t("invest.subscribe", "Subscribe")}
              </TabsTrigger>
            )}
            <TabsTrigger value="redeem" className="flex-1">
              {t("invest.redeem", "Redeem")}
            </TabsTrigger>
          </CabinetTabsList>
          <TabsContent value="subscribe" className="pt-3">
            <SubscribePanel deal={subscribing} fund={fund} nav={nav} blocked={subscribeBlocked} />
          </TabsContent>
          <TabsContent value="redeem" className="pt-3">
            {held ? (
              <RedeemPanel deal={redeeming} fund={fund} position={held} nav={nav} inKind={inKind} blocked={nav.stale} />
            ) : (
              positionsRead && <p className="text-sm text-ink-soft">{t("invest.noUnitsToRedeem", "You hold no units to redeem.")}</p>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
