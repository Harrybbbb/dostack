"use client";

import { Skeleton, Stack } from "@chakra-ui/react";
import { PageHeader } from "@/components/layout/PageHeader";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useMe } from "../api/queries";

function timeOfDay(date = new Date()): string {
  const hour = date.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** Large-title greeting with a Today-view style date eyebrow. */
export function Greeting() {
  const me = useMe();
  const { current } = useCurrentWorkspace();
  if (!me.data) {
    return (
      <Stack gap="2" mb="8">
        <Skeleton h="3" w="40" />
        <Skeleton h="10" w="80" />
      </Stack>
    );
  }
  const first = me.data.displayName.split(/\s+/)[0];
  const today = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric" }).format(new Date());
  return (
    <PageHeader
      eyebrow={today}
      title={`${timeOfDay()}, ${first}`}
      description={current ? `You're in ${current.name}. Here's what's happening.` : "Let's get you set up."}
    />
  );
}
