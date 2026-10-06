"use client";

import { AGENT_DESCRIPTION_MAX, type Agent, createAgentRequestSchema } from "@agentos/contracts";
import { Box, Button, Field, Flex, Input, Stack, Text, Textarea } from "@chakra-ui/react";
import { Play } from "lucide-react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { MonogramTile } from "@/components/data-display/IconTile";
import { toaster } from "@/components/feedback/toaster";
import { PageHeader } from "@/components/layout/PageHeader";
import { Reveal } from "@/components/motion/PageTransition";
import { ApiRequestError } from "@/lib/api/client";
import { useCreateAgent, useUpdateAgent } from "../../api/queries";

type FieldName = "name" | "description";
type Errors = Partial<Record<FieldName, string>>;

const EXAMPLES = [
  {
    name: "Desktop agent",
    description:
      "Works in the apps on my Mac. Opens Notes to create and organise notes, and handles simple desktop tasks I ask for.",
  },
  {
    name: "PR reviewer",
    description:
      "Reviews new pull requests in my connected GitHub repositories, comments on bugs and risky changes, and summarises each review.",
  },
  {
    name: "Coding supervisor",
    description:
      "Gives Claude Code the coding task I describe, follows what it changes, and reviews the result before reporting back to me.",
  },
];

/** `{ path, message }` issues (zod or the API's 422 details) mapped onto the two fields. First issue wins. */
export function errorsFromIssues(issues: readonly { path: string; message: string }[]): Errors {
  const errors: Errors = {};
  for (const { path, message } of issues) {
    if ((path === "name" || path === "description") && !errors[path]) errors[path] = message;
  }
  return errors;
}

function apiErrorDetails(error: unknown): { path: string; message: string }[] {
  if (!(error instanceof ApiRequestError) || !Array.isArray(error.details)) return [];
  return error.details.filter(
    (d): d is { path: string; message: string } =>
      typeof d === "object" && d !== null && typeof d.path === "string" && typeof d.message === "string",
  );
}

interface AgentEditorProps {
  workspaceId: string;
  /** Present when editing; absent when creating. */
  agent?: Agent;
}

/** Create or edit an agent: a name and a plain-language description of its job. */
export function AgentEditor({ workspaceId, agent }: AgentEditorProps) {
  const router = useRouter();
  const [name, setName] = useState(agent?.name ?? "");
  const [description, setDescription] = useState(agent?.description ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Errors>({});
  const create = useCreateAgent(workspaceId);
  const update = useUpdateAgent(workspaceId, agent?.id ?? "");
  const saving = create.isPending || update.isPending;

  const parsed = createAgentRequestSchema.safeParse({ name, description });
  const clientErrors = parsed.success
    ? {}
    : errorsFromIssues(parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
  // Show problems only once the user tries to save, so a fresh form isn't covered in red.
  const errors: Errors = { ...(submitted ? clientErrors : {}), ...serverErrors };
  const dirty = name !== (agent?.name ?? "") || description !== (agent?.description ?? "");

  // Ask before leaving with unsaved changes (tab close / reload).
  useEffect(() => {
    if (!dirty || saving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // "Save and run" opens the run dialog on the agent page after saving.
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const suffix = submitter?.value === "run" ? "?run=1" : "";
    setSubmitted(true);
    if (!parsed.success) return;
    try {
      if (agent && !dirty) {
        router.push(`/agents/${agent.id}${suffix}`);
      } else if (agent) {
        const saved = await update.mutateAsync({ ...parsed.data, expectedVersion: agent.version });
        toaster.success({ title: "Agent saved", description: `${saved.name} is up to date.` });
        router.push(`/agents/${saved.id}${suffix}`);
      } else {
        const saved = await create.mutateAsync(parsed.data);
        toaster.success({ title: "Agent created", description: `${saved.name} is ready.` });
        router.push(`/agents/${saved.id}${suffix}`);
      }
    } catch (error) {
      setServerErrors(errorsFromIssues(apiErrorDetails(error)));
      toaster.error({
        title: agent ? "Couldn't save the agent" : "Couldn't create the agent",
        description: error instanceof ApiRequestError ? error.message : "Something went wrong. Try again.",
      });
    }
  }

  return (
    <>
      <PageHeader
        eyebrow={agent ? "Edit agent" : "New agent"}
        title={name.trim() || (agent ? agent.name : "Untitled agent")}
      />
      <Reveal>
        <Box asChild bg="surface" borderRadius="panel" boxShadow="panel" maxW="2xl">
          <form onSubmit={(e) => void onSubmit(e)} noValidate>
            <Stack gap="5" px={{ base: "4", md: "6" }} py="6">
              <Flex gap="4" align="flex-start">
                <Box pt="6">
                  <MonogramTile text={name || "?"} size={9} />
                </Box>
                <Field.Root invalid={Boolean(errors.name)} required flex="1">
                  <Field.Label>Name</Field.Label>
                  <Input
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setServerErrors((current) => ({ ...current, name: undefined }));
                    }}
                    placeholder="PR reviewer"
                    maxLength={120}
                    autoFocus={!agent}
                  />
                  {errors.name ? <Field.ErrorText>{errors.name}</Field.ErrorText> : null}
                </Field.Root>
              </Flex>

              <Field.Root invalid={Boolean(errors.description)} required>
                <Field.Label>What does this agent do?</Field.Label>
                <Textarea
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setServerErrors((current) => ({ ...current, description: undefined }));
                  }}
                  placeholder="Describe its job in plain language, as you would to a new teammate."
                  rows={6}
                  lineHeight="1.6"
                />
                <Flex justify="space-between" w="full" gap="3">
                  {errors.description ? (
                    <Field.ErrorText>{errors.description}</Field.ErrorText>
                  ) : (
                    <Field.HelperText>
                      DoStack works out how to do the job from this, such as using your desktop, GitHub, or Claude Code.
                    </Field.HelperText>
                  )}
                  <Field.HelperText flexShrink={0}>
                    <Text
                      as="span"
                      fontVariantNumeric="tabular-nums"
                      color={description.length > AGENT_DESCRIPTION_MAX ? "status.error.fg" : undefined}
                    >
                      {description.length.toLocaleString("en")}/{AGENT_DESCRIPTION_MAX.toLocaleString("en")}
                    </Text>
                  </Field.HelperText>
                </Flex>
              </Field.Root>

              {!agent && !name && !description ? (
                <Box>
                  <Text fontSize="xs" fontWeight="semibold" color="textSubtle" mb="2">
                    Start from an example
                  </Text>
                  <Flex gap="2" wrap="wrap">
                    {EXAMPLES.map((example) => (
                      <Button
                        key={example.name}
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setName(example.name);
                          setDescription(example.description);
                        }}
                      >
                        {example.name}
                      </Button>
                    ))}
                  </Flex>
                </Box>
              ) : null}
            </Stack>

            <Flex
              px={{ base: "4", md: "6" }}
              py="4"
              gap="2.5"
              borderTopWidth="0.5px"
              borderColor="separator"
              justify="flex-end"
              wrap="wrap"
            >
              <Button asChild variant="ghost">
                <NextLink href={agent ? `/agents/${agent.id}` : "/agents"}>Cancel</NextLink>
              </Button>
              <Button type="submit" name="intent" value="run" variant="outline" disabled={saving}>
                <Play aria-hidden /> Save and run
              </Button>
              <Button type="submit" loading={saving} loadingText="Saving" disabled={Boolean(agent) && !dirty}>
                {agent ? "Save changes" : "Create agent"}
              </Button>
            </Flex>
          </form>
        </Box>
      </Reveal>
    </>
  );
}
