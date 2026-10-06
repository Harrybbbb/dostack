"use client";

import { createWorkspaceRequestSchema, slugify } from "@agentos/contracts";
import { Button, Dialog, Field, Input, Portal, Stack, Text } from "@chakra-ui/react";
import { type FormEvent, useState } from "react";
import { toaster } from "@/components/feedback/toaster";
import { ApiRequestError } from "@/lib/api/client";
import { useCreateWorkspace } from "../api/queries";
import { useCurrentWorkspace } from "../current-workspace";

type Errors = Partial<Record<"name" | "slug" | "form", string>>;

function errorsFrom(error: unknown): Errors {
  if (!(error instanceof ApiRequestError)) return { form: "Something went wrong. Try again." };
  if (error.code === "SLUG_TAKEN") return { slug: error.message };
  if (error.code === "VALIDATION_FAILED" && Array.isArray(error.details)) {
    const out: Errors = {};
    for (const d of error.details as { path?: string; message?: string }[]) {
      if (d.path === "name" || d.path === "slug") out[d.path] ??= d.message;
    }
    if (Object.keys(out).length) return out;
  }
  return { form: error.message };
}

export function CreateWorkspaceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useCreateWorkspace();
  const { select } = useCurrentWorkspace();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [errors, setErrors] = useState<Errors>({});

  function close(next: boolean) {
    if (!next) {
      setName("");
      setSlug("");
      setErrors({});
      create.reset();
    }
    onOpenChange(next);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = createWorkspaceRequestSchema.safeParse({ name, slug: slug.trim() || undefined });
    if (!parsed.success) {
      const out: Errors = {};
      for (const issue of parsed.error.issues) out[issue.path[0] as "name" | "slug"] ??= issue.message;
      setErrors(out);
      return;
    }
    setErrors({});
    try {
      const workspace = await create.mutateAsync(parsed.data);
      select(workspace.id);
      toaster.success({ title: "Workspace created", description: `You're now working in ${workspace.name}.` });
      close(false);
    } catch (error) {
      setErrors(errorsFrom(error));
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(e) => close(e.open)} placement="center">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content borderRadius="panel" asChild>
            <form onSubmit={onSubmit} noValidate>
              <Dialog.Header>
                <Dialog.Title>Create a workspace</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Text fontSize="sm" color="textMuted">
                    Workspaces hold agents, runs, and members. You&apos;ll be the owner.
                  </Text>
                  <Field.Root invalid={Boolean(errors.name)} required>
                    <Field.Label>Name</Field.Label>
                    <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={64} />
                    <Field.ErrorText>{errors.name}</Field.ErrorText>
                  </Field.Root>
                  <Field.Root invalid={Boolean(errors.slug)}>
                    <Field.Label>
                      Slug{" "}
                      <Field.RequiredIndicator
                        fallback={
                          <Text as="span" color="textMuted" fontWeight="normal">
                            (optional)
                          </Text>
                        }
                      />
                    </Field.Label>
                    <Input
                      value={slug}
                      onChange={(e) => setSlug(e.target.value.toLowerCase())}
                      placeholder={name.trim() ? slugify(name) : "my-team"}
                      fontFamily="mono"
                      fontSize="sm"
                    />
                    {errors.slug ? (
                      <Field.ErrorText>{errors.slug}</Field.ErrorText>
                    ) : (
                      <Field.HelperText>Used by the CLI: dostack workspace use &lt;slug&gt;</Field.HelperText>
                    )}
                  </Field.Root>
                  {errors.form ? (
                    <Text fontSize="sm" color="status.error.fg" role="alert">
                      {errors.form}
                    </Text>
                  ) : null}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline" type="button">
                    Cancel
                  </Button>
                </Dialog.ActionTrigger>
                <Button type="submit" loading={create.isPending} loadingText="Creating">
                  Create workspace
                </Button>
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
