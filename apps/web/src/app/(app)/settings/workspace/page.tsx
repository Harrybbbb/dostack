import { type Metadata } from "next";
import { WorkspaceSettings } from "@/features/settings/components/WorkspaceSettings";

export const metadata: Metadata = { title: "Workspace settings" };

export default function WorkspaceSettingsPage() {
  return <WorkspaceSettings />;
}
