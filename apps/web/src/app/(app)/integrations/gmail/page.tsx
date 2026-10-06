import { type Metadata } from "next";
import { GoogleIntegrationPage } from "@/features/platform/components/integrations/GoogleIntegrationPage";

export const metadata: Metadata = { title: "Gmail" };

export default function Page() {
  return <GoogleIntegrationPage service="gmail" />;
}
