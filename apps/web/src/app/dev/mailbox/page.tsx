import { type Metadata } from "next";
import { DevMailbox } from "@/features/platform/components/DevMailbox";

export const metadata: Metadata = { title: "Dev mailbox" };

export default function Page() {
  return <DevMailbox />;
}
