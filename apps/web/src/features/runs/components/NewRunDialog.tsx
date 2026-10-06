"use client";

import { type Agent, createRunRequestSchema } from "@agentos/contracts";
import { Button, CloseButton, Dialog, Field, Flex, Portal, Text, Textarea } from "@chakra-ui/react";
import { Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { toaster } from "@/components/feedback/toaster";
import { VoiceButton } from "@/features/voice/VoiceButton";
import { ApiRequestError } from "@/lib/api/client";
import { useCreateRun } from "../api/queries";

/** Asks what the agent should do now, then starts a run and opens it. */
export function NewRunDialog({
  agent,
  open,
  onOpenChange,
}: {
  agent: Pick<Agent, "id" | "name" | "workspaceId">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const create = useCreateRun(agent.workspaceId, agent.id);
  const [objective, setObjective] = useState("");
  const [error, setError] = useState<string | null>(null);
  // One key per dialog session: a double submit can't start two runs.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = createRunRequestSchema.safeParse({ objective, idempotencyKey });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Describe what the agent should do.");
      return;
    }
    setError(null);
    try {
      const run = await create.mutateAsync(parsed.data);
      onOpenChange(false);
      setObjective("");
      setIdempotencyKey(crypto.randomUUID());
      router.push(`/runs/${run.id}`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't start the run. Try again.");
      toaster.error({ title: "Couldn't start the run" });
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(e) => onOpenChange(e.open)} placement="center" size="md">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content>
            <form onSubmit={(e) => void onSubmit(e)} noValidate>
              <Dialog.Header>
                <Dialog.Title>Run {agent.name}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Field.Root invalid={Boolean(error)} required>
                  <Field.Label>What should it do?</Field.Label>
                  <Textarea
                    value={objective}
                    onChange={(e) => setObjective(e.target.value)}
                    placeholder="e.g. Create a note called “Weekly plan” with my three priorities: …"
                    rows={5}
                    autoFocus
                  />
                  {error ? (
                    <Field.ErrorText>{error}</Field.ErrorText>
                  ) : (
                    <Field.HelperText>
                      You&apos;ll be asked before anything risky or that leaves your computer, like scripts, GitHub
                      comments, or code changes.
                    </Field.HelperText>
                  )}
                </Field.Root>
              </Dialog.Body>
              <Dialog.Footer justifyContent="space-between" gap="2" flexWrap="wrap">
                {/* Talking instead of typing: the first pause starts the run, the rest steers it live. */}
                <VoiceButton
                  target={{ workspaceId: agent.workspaceId, agent: { id: agent.id, name: agent.name } }}
                  label="Say it"
                  variant="ghost"
                  onStarted={() => onOpenChange(false)}
                />
                <Flex gap="2" ml="auto">
                  <Dialog.ActionTrigger asChild>
                    <Button variant="ghost" disabled={create.isPending}>
                      Cancel
                    </Button>
                  </Dialog.ActionTrigger>
                  <Button type="submit" loading={create.isPending} loadingText="Starting">
                    <Play aria-hidden /> Start run
                  </Button>
                </Flex>
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" aria-label="Close" />
              </Dialog.CloseTrigger>
            </form>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
      <Text srOnly aria-live="polite">
        {create.isPending ? "Starting the run" : ""}
      </Text>
    </Dialog.Root>
  );
}
