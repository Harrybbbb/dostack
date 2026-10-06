import { Stack } from "@chakra-ui/react";
import { type Metadata } from "next";
import { ProfilePanel } from "@/features/account/components/ProfilePanel";
import { ResumePanel } from "@/features/account/components/ResumePanel";
import { SessionsPanel } from "@/features/account/components/SessionsPanel";
import { AppearancePanel } from "@/features/settings/components/AppearancePanel";

export const metadata: Metadata = { title: "Account settings" };

export default function AccountSettingsPage() {
  return (
    <Stack gap="6" maxW="3xl">
      <ProfilePanel />
      <ResumePanel />
      <AppearancePanel />
      <SessionsPanel />
    </Stack>
  );
}
