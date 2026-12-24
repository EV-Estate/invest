"use client";

import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@evinvest/uikit";
import type { ReactNode } from "react";

import { cn } from "@/shared/lib/cn";
import { StaggerItem } from "@/shared/ui/motion";

/** One titled block of a screen: the card every section of the cabinet sits in. */
export function Panel({ title, description, action, className, children }: { title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <StaggerItem as={Card} className={cn("min-w-0 gap-4 py-4 lg:py-5", className)}>
      <CardHeader className="px-4 lg:px-6">
        {/* `CardTitle` renders a div; a screen reader needs the heading. */}
        <CardTitle role="heading" aria-level={2} className="flex items-center gap-1.5">
          {title}
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3 px-4 lg:px-6">{children}</CardContent>
    </StaggerItem>
  );
}
