"use client";

import { type Agent } from "@agentos/contracts";
import { Box, IconButton, Menu, Portal } from "@chakra-ui/react";
import { Archive, ArchiveRestore, Copy, Ellipsis, ExternalLink, Pencil, Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { toaster } from "@/components/feedback/toaster";
import { ApiRequestError } from "@/lib/api/client";
import { NewRunDialog } from "@/features/runs/components/NewRunDialog";
import { useArchiveAgent, useDuplicateAgent, useRestoreAgent } from "../api/queries";

function message(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : "Something went wrong. Try again.";
}

function ItemIcon({ children }: { children: React.ReactNode }) {
  return (
    <Box asChild boxSize="4">
      {children}
    </Box>
  );
}

/** Open, edit, run, duplicate, archive/restore. */
export function AgentActionsMenu({ agent, showOpen = false }: { agent: Agent; showOpen?: boolean }) {
  const router = useRouter();
  const archive = useArchiveAgent(agent.workspaceId);
  const restore = useRestoreAgent(agent.workspaceId);
  const duplicate = useDuplicateAgent(agent.workspaceId);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const archived = agent.status === "ARCHIVED";

  async function onSelect(value: string) {
    if (value === "open") router.push(`/agents/${agent.id}`);
    if (value === "edit") router.push(`/agents/${agent.id}/edit`);
    if (value === "archive") setConfirming(true);
    if (value === "run") setRunning(true);
    if (value === "restore") {
      try {
        await restore.mutateAsync(agent.id);
        toaster.success({ title: "Agent restored", description: `${agent.name} is active again.` });
      } catch (error) {
        toaster.error({ title: "Couldn't restore the agent", description: message(error) });
      }
    }
    if (value === "duplicate") {
      try {
        const copy = await duplicate.mutateAsync(agent.id);
        toaster.success({ title: "Agent duplicated", description: `Created ${copy.name}.` });
        router.push(`/agents/${copy.id}`);
      } catch (error) {
        toaster.error({ title: "Couldn't duplicate the agent", description: message(error) });
      }
    }
  }

  async function confirmArchive() {
    try {
      await archive.mutateAsync(agent.id);
      toaster.success({ title: "Agent archived", description: `${agent.name} can be restored from Archived.` });
      setConfirming(false);
    } catch (error) {
      toaster.error({ title: "Couldn't archive the agent", description: message(error) });
    }
  }

  return (
    <>
      <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }} onSelect={({ value }) => void onSelect(value)}>
        <Menu.Trigger asChild>
          <IconButton variant="ghost" size="sm" colorPalette="gray" aria-label={`Actions for ${agent.name}`}>
            <Ellipsis aria-hidden />
          </IconButton>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="52">
              {showOpen ? (
                <Menu.Item value="open">
                  <ItemIcon>
                    <ExternalLink aria-hidden />
                  </ItemIcon>
                  Open
                </Menu.Item>
              ) : null}
              {agent.canEdit && !archived ? (
                <Menu.Item value="edit">
                  <ItemIcon>
                    <Pencil aria-hidden />
                  </ItemIcon>
                  Edit
                </Menu.Item>
              ) : null}
              <Menu.Item value="duplicate" disabled={duplicate.isPending}>
                <ItemIcon>
                  <Copy aria-hidden />
                </ItemIcon>
                Duplicate
              </Menu.Item>
              {!archived ? (
                <Menu.Item value="run">
                  <ItemIcon>
                    <Play aria-hidden />
                  </ItemIcon>
                  Run…
                </Menu.Item>
              ) : null}
              {agent.canEdit ? (
                <>
                  <Menu.Separator />
                  {archived ? (
                    <Menu.Item value="restore" disabled={restore.isPending}>
                      <ItemIcon>
                        <ArchiveRestore aria-hidden />
                      </ItemIcon>
                      Restore
                    </Menu.Item>
                  ) : (
                    <Menu.Item value="archive" color="status.error.fg">
                      <ItemIcon>
                        <Archive aria-hidden />
                      </ItemIcon>
                      Archive…
                    </Menu.Item>
                  )}
                </>
              ) : null}
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      <NewRunDialog agent={agent} open={running} onOpenChange={setRunning} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Archive ${agent.name}?`}
        description="It disappears from the library and can't be run. Its configuration history is kept, and you can restore it at any time."
        confirmLabel="Archive"
        destructive
        pending={archive.isPending}
        onConfirm={() => void confirmArchive()}
      />
    </>
  );
}
