import { type Metadata } from "next";
import { EditAgentPage } from "@/features/agents/components/editor/AgentEditorPage";

export const metadata: Metadata = { title: "Edit agent" };

export default async function Page({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <EditAgentPage agentId={agentId} />;
}
