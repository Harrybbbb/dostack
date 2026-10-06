"use client";

import { addMemberRequestSchema, type Workspace, type WorkspaceMember, type WorkspaceRole } from "@agentos/contracts";
import { Badge, Box, Button, Field, Flex, Input, NativeSelect, Skeleton, Stack, Text } from "@chakra-ui/react";
import { AnimatePresence } from "motion/react";
import { type FormEvent, useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState } from "@/components/feedback/ErrorState";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { Avatar } from "@/components/data-display/Avatar";
import { useMe } from "@/features/account/api/queries";
import { ApiRequestError } from "@/lib/api/client";
import { formatDate } from "@/lib/formatting/time";
import { useAddMember, useMembers, useRemoveMember, useUpdateMember } from "../api/queries";
import { useCurrentWorkspace } from "../current-workspace";

const ROLE_LABEL: Record<WorkspaceRole, string> = { OWNER: "Owner", ADMIN: "Admin", MEMBER: "Member" };

// Mirrors apps/api member-policy.ts so the UI only offers allowed actions. The API still enforces them.
const canManage = (role: WorkspaceRole) => role === "OWNER" || role === "ADMIN";
const canRemove = (actor: WorkspaceRole, target: WorkspaceRole) =>
  target !== "OWNER" && (actor === "OWNER" || (actor === "ADMIN" && target === "MEMBER"));

function message(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : "Something went wrong. Try again.";
}

function AddMemberForm({ workspace }: { workspace: Workspace }) {
  const add = useAddMember(workspace.id);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"MEMBER" | "ADMIN">("MEMBER");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = addMemberRequestSchema.safeParse({ email, role });
    if (!parsed.success) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    try {
      const member = await add.mutateAsync(parsed.data);
      toaster.success({
        title: "Member added",
        description: `${member.displayName} can now access ${workspace.name}.`,
      });
      setEmail("");
      setRole("MEMBER");
    } catch (err) {
      setError(message(err));
    }
  }

  return (
    <Box asChild px="4" py="4" borderTopWidth="0.5px" borderColor="separator" bg="surfaceSubtle">
      <form onSubmit={onSubmit} noValidate>
        <Flex gap="3" align="flex-start" direction={{ base: "column", sm: "row" }}>
          <Field.Root invalid={Boolean(error)} flex="1">
            <Field.Label srOnly>Email address</Field.Label>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@company.com"
            />
            {error ? (
              <Field.ErrorText>{error}</Field.ErrorText>
            ) : (
              <Field.HelperText>
                They need an DoStack account first. Adding them gives access right away.
              </Field.HelperText>
            )}
          </Field.Root>
          <NativeSelect.Root w={{ base: "full", sm: "36" }}>
            <NativeSelect.Field
              aria-label="Role for the new member"
              value={role}
              onChange={(e) => setRole(e.target.value as "MEMBER" | "ADMIN")}
            >
              <option value="MEMBER">Member</option>
              {workspace.role === "OWNER" ? <option value="ADMIN">Admin</option> : null}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
          <Button type="submit" loading={add.isPending} w={{ base: "full", sm: "auto" }}>
            Add member
          </Button>
        </Flex>
      </form>
    </Box>
  );
}

function MemberRow({
  member,
  workspace,
  isSelf,
  onRemove,
}: {
  member: WorkspaceMember;
  workspace: Workspace;
  isSelf: boolean;
  onRemove: (member: WorkspaceMember) => void;
}) {
  const update = useUpdateMember(workspace.id);
  const editableRole = workspace.role === "OWNER" && member.role !== "OWNER";

  async function changeRole(role: "ADMIN" | "MEMBER") {
    try {
      await update.mutateAsync({ userId: member.userId, role });
      toaster.success({
        title: "Role updated",
        description: `${member.displayName} is now ${ROLE_LABEL[role].toLowerCase()}.`,
      });
    } catch (error) {
      toaster.error({ title: "Couldn't change the role", description: message(error) });
    }
  }

  const controls = (
    <>
      {editableRole ? (
        <NativeSelect.Root size="xs" w="24" disabled={update.isPending}>
          <NativeSelect.Field
            aria-label={`Role for ${member.displayName}`}
            value={member.role}
            onChange={(e) => void changeRole(e.target.value as "ADMIN" | "MEMBER")}
          >
            <option value="MEMBER">Member</option>
            <option value="ADMIN">Admin</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      ) : (
        <Badge size="sm" variant="subtle" colorPalette={member.role === "OWNER" ? "brand" : "gray"}>
          {ROLE_LABEL[member.role]}
        </Badge>
      )}
      {isSelf && member.role !== "OWNER" ? (
        <Button size="xs" variant="outline" onClick={() => onRemove(member)}>
          Leave
        </Button>
      ) : !isSelf && canRemove(workspace.role, member.role) ? (
        <Button size="xs" variant="ghost" color="status.error.fg" onClick={() => onRemove(member)}>
          Remove
        </Button>
      ) : null}
    </>
  );

  return (
    <GroupedRow
      wrap
      leading={<Avatar name={member.displayName} />}
      trailing={
        <Flex align="center" gap="2" flexShrink={0}>
          {controls}
        </Flex>
      }
    >
      <Text fontSize="sm" fontWeight="medium" truncate>
        {member.displayName}
        {isSelf ? (
          <Text as="span" color="textSubtle" fontWeight="normal">
            {" "}
            (you)
          </Text>
        ) : null}
      </Text>
      <Text fontSize="xs" color="textMuted" truncate>
        {member.email} · joined {formatDate(member.joinedAt)}
      </Text>
    </GroupedRow>
  );
}

export function MembersPanel() {
  const { current: workspace, select, workspaces } = useCurrentWorkspace();
  const me = useMe();
  const members = useMembers(workspace?.id);
  const remove = useRemoveMember(workspace?.id ?? "");
  const [target, setTarget] = useState<WorkspaceMember | null>(null);

  if (!workspace) return null;
  const leaving = target?.userId === me.data?.id;

  async function confirmRemove() {
    if (!target || !workspace) return;
    try {
      await remove.mutateAsync(target.userId);
      if (leaving) {
        const next = workspaces.find((w) => w.id !== workspace.id);
        if (next) select(next.id);
        toaster.success({ title: `You left ${workspace.name}` });
      } else {
        toaster.success({ title: "Member removed", description: `${target.displayName} no longer has access.` });
      }
      setTarget(null);
    } catch (error) {
      toaster.error({
        title: leaving ? "Couldn't leave the workspace" : "Couldn't remove the member",
        description: message(error),
      });
    }
  }

  return (
    <Panel
      title="Members"
      description={
        canManage(workspace.role)
          ? "Owners manage roles. Admins can add and remove members."
          : "Only owners and admins can change membership."
      }
    >
      {members.isPending ? (
        <Stack p="4" gap="3">
          <Skeleton h="10" />
          <Skeleton h="10" />
        </Stack>
      ) : members.error ? (
        <Box p="4">
          <ErrorState
            title="Couldn't load members"
            message={members.error.message}
            onRetry={() => void members.refetch()}
          />
        </Box>
      ) : (
        <GroupedList label="Members">
          <AnimatePresence initial={false}>
            {members.data.items.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                workspace={workspace}
                isSelf={member.userId === me.data?.id}
                onRemove={setTarget}
              />
            ))}
          </AnimatePresence>
        </GroupedList>
      )}
      {canManage(workspace.role) ? <AddMemberForm workspace={workspace} /> : null}
      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={(open) => !open && setTarget(null)}
        title={leaving ? `Leave ${workspace.name}?` : `Remove ${target?.displayName ?? "member"}?`}
        description={
          leaving
            ? "You'll lose access to this workspace's agents and runs until someone adds you back."
            : `${target?.displayName ?? "They"} will immediately lose access to ${workspace.name}.`
        }
        confirmLabel={leaving ? "Leave workspace" : "Remove member"}
        destructive
        pending={remove.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </Panel>
  );
}
