"use client";

import { sendRunMessageRequestSchema } from "@agentos/contracts";
import { Field, Flex, IconButton, Text, Textarea } from "@chakra-ui/react";
import { ArrowUp } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useState } from "react";
import { toaster } from "@/components/feedback/toaster";
import { VoiceButton } from "@/features/voice/VoiceButton";
import { ApiRequestError } from "@/lib/api/client";
import { useSendRunMessage } from "../api/queries";

/**
 * Interrupt a running agent: type (or say) what to do instead, or what to add. The agent cuts its current
 * step short and follows it; anything waiting for approval is withdrawn, since you changed course.
 */
export function RunComposer({
  workspaceId,
  runId,
  agent,
}: {
  workspaceId: string;
  runId: string;
  agent: { id: string; name: string };
}) {
  const send = useSendRunMessage(workspaceId, runId);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const parsed = sendRunMessageRequestSchema.safeParse({ text, source: "TYPED" });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Say what the agent should do.");
      return;
    }
    setError(null);
    try {
      await send.mutateAsync(parsed.data);
      setText("");
    } catch (err) {
      const message = err instanceof ApiRequestError ? err.message : "Couldn't reach the agent. Try again.";
      setError(message);
      toaster.error({ title: "Couldn't interrupt", description: message });
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label={`Interrupt ${agent.name}`}>
      <Field.Root invalid={Boolean(error)}>
        <Field.Label srOnly>Tell {agent.name} something</Field.Label>
        <Flex
          w="full"
          gap="2"
          align="flex-end"
          p="2"
          pl="3"
          bg="surface"
          borderRadius="panel"
          borderWidth="1px"
          borderColor="separator"
          boxShadow="card"
          _focusWithin={{ borderColor: "accent" }}
          transition="border-color {durations.fast} {easings.standard}"
        >
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={`Interrupt ${agent.name}: “actually, use Safari instead”`}
            rows={1}
            autoresize
            maxH="40"
            resize="none"
            variant="flushed"
            border="0"
            bg="transparent"
            px="0"
            py="2"
            minH="0"
            _focusVisible={{ boxShadow: "none" }}
            flex="1"
          />
          <VoiceButton target={{ workspaceId, agent, runId }} label="Talk" size="sm" compact flexShrink={0} />
          <IconButton
            type="submit"
            aria-label="Send to the agent"
            title="Send (Enter)"
            size="sm"
            borderRadius="full"
            loading={send.isPending}
            disabled={!text.trim()}
            flexShrink={0}
          >
            <ArrowUp aria-hidden />
          </IconButton>
        </Flex>
        {error ? (
          <Field.ErrorText>{error}</Field.ErrorText>
        ) : (
          <Text fontSize="xs" color="textSubtle" mt="1.5" px="1">
            It changes course right away. Anything waiting for your approval is withdrawn.
          </Text>
        )}
      </Field.Root>
    </form>
  );
}
