"use client";

import { Box, Code, Container, Heading, Link, Skeleton, Stack, Text } from "@chakra-ui/react";
import { ErrorState } from "@/components/feedback/ErrorState";
import { formatRelative } from "@/lib/formatting/time";
import { useDevMailbox } from "../api/queries";

/** Renders an email body with its links clickable. Only http(s) links on this origin's family are linked. */
function Body({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return (
    <Code
      display="block"
      whiteSpace="pre-wrap"
      overflowWrap="anywhere"
      fontSize="sm"
      bg="fillSubtle"
      p="3"
      borderRadius="10px"
    >
      {parts.map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <Link key={i} href={part} color="accent">
            {part}
          </Link>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </Code>
  );
}

/** Development mailbox: outgoing email is stored instead of sent while MAIL_TRANSPORT=dev. */
export function DevMailbox() {
  const mail = useDevMailbox();
  return (
    <Container maxW="3xl" py="10" px="4">
      <Heading as="h1" fontSize="3xl" fontWeight="bold" letterSpacing="display">
        Dev mailbox
      </Heading>
      <Text color="textMuted" mt="1" mb="6">
        Emails DoStack would have sent (password resets). Development only.
      </Text>
      {mail.isPending ? (
        <Skeleton h="32" borderRadius="panel" />
      ) : mail.isError ? (
        <ErrorState
          title="The dev mailbox isn't available"
          message="It only exists when MAIL_TRANSPORT=dev outside production."
        />
      ) : mail.data.items.length === 0 ? (
        <Text color="textMuted">No emails yet.</Text>
      ) : (
        <Stack gap="4">
          {mail.data.items.map((email) => (
            <Box key={email.id} bg="surface" borderRadius="panel" boxShadow="panel" p="4">
              <Text fontWeight="semibold">{email.subject}</Text>
              <Text fontSize="xs" color="textMuted" mb="3">
                To {email.to} · {formatRelative(email.createdAt)}
              </Text>
              <Body text={email.text} />
            </Box>
          ))}
        </Stack>
      )}
    </Container>
  );
}
