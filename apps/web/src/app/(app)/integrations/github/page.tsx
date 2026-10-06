import { type Metadata } from "next";
import { GitHubIntegrationPage } from "@/features/platform/components/integrations/GitHubIntegrationPage";

export const metadata: Metadata = { title: "GitHub" };

export default function Page() {
  return <GitHubIntegrationPage />;
}
