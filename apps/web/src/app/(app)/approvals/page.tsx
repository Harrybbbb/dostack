import { type Metadata } from "next";
import { ApprovalsInbox } from "@/features/approvals/components/ApprovalsInbox";

export const metadata: Metadata = { title: "Approvals" };

export default function Page() {
  return <ApprovalsInbox />;
}
