import { type Metadata } from "next";
import { AgentsLibrary } from "@/features/agents/components/AgentsLibrary";

export const metadata: Metadata = { title: "Agents" };

export default function AgentsPage() {
  return <AgentsLibrary />;
}
