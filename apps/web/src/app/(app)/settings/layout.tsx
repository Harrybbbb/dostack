import { type ReactNode } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { SettingsTabs } from "@/features/settings/components/SettingsTabs";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Manage your account, appearance, signed-in devices, and workspace members."
      />
      <SettingsTabs />
      {children}
    </>
  );
}
