"use client";

// The states of a screen that mounts a platform element: arriving, or not to be had.

import { Card, CardContent, Skeleton } from "@evinvest/uikit";

import { StaggerItem } from "@/shared/ui/motion";
import { ResourceError } from "@/shared/ui/resource-error";

export function MountSkeleton() {
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <Skeleton className="h-72 w-full" />
      </CardContent>
    </Card>
  );
}

export function MountFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <StaggerItem as={Card} className="border-dashed">
      <CardContent className="flex min-h-60 flex-col items-center justify-center">
        <ResourceError message={message} onRetry={onRetry} />
      </CardContent>
    </StaggerItem>
  );
}
