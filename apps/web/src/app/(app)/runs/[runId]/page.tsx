import { type Metadata } from "next";
import { RunInspector } from "@/features/runs/components/RunInspector";

export const metadata: Metadata = { title: "Run" };

export default async function Page({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return <RunInspector key={runId} runId={runId} />;
}
