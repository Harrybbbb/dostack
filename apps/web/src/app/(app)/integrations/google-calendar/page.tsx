import { type Metadata } from "next";
import { GoogleIntegrationPage } from "@/features/platform/components/integrations/GoogleIntegrationPage";

export const metadata: Metadata = { title: "Google Calendar" };

export default function Page() {
  return <GoogleIntegrationPage service="google-calendar" />;
}
