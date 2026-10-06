"use client";

import { Alert, Box, Button, Code, Field, Flex, HStack, Input, Link, Skeleton, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { CircleCheck, CircleX, Terminal } from "lucide-react";
import NextLink from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useMe } from "@/features/account/api/queries";
import { ApiRequestError } from "@/lib/api/client";
import { approveDeviceCode, denyDeviceCode, verifyDeviceCode } from "@/lib/auth/api";
import { springs } from "@/theme/motion";

const CODE_ERRORS: Record<string, string> = {
  invalid_request: "That code doesn't match a pending login. Check it against your terminal.",
  expired_token: "That code has expired. Run `dostack auth login` again for a new one.",
  access_denied: "This login request belongs to a different account.",
};

function codeError(error: unknown): string {
  if (error instanceof ApiRequestError) return CODE_ERRORS[error.code] ?? error.message;
  return "Could not check that code. Try again.";
}

function normalize(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

function EnterCode({ initialError }: { initialError?: string }) {
  const router = useRouter();
  const [error, setError] = useState(initialError);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = normalize(String(new FormData(event.currentTarget).get("code") ?? ""));
    if (code.length < 4) {
      setError("Enter the code shown in your terminal.");
      return;
    }
    router.replace(`/device?user_code=${encodeURIComponent(code)}`);
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <Field.Root invalid={Boolean(error)}>
        <Field.Label>Code from your terminal</Field.Label>
        <Input
          name="code"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          fontFamily="mono"
          letterSpacing="0.2em"
          textTransform="uppercase"
          placeholder="ABCD1234"
        />
        <Field.ErrorText>{error}</Field.ErrorText>
      </Field.Root>
      <Button type="submit" w="full" mt="4">
        Continue
      </Button>
    </form>
  );
}

function Outcome({ approved }: { approved: boolean }) {
  return (
    <Stack align="center" textAlign="center" gap="3" py="2" role="status">
      <motion.div
        initial={{ scale: 0.4, opacity: 0, rotate: -20 }}
        animate={{ scale: 1, opacity: 1, rotate: 0 }}
        transition={springs.pop}
      >
        <Box color={approved ? "status.success.solid" : "textSubtle"} asChild boxSize="14">
          {approved ? <CircleCheck strokeWidth={1.6} aria-hidden /> : <CircleX strokeWidth={1.6} aria-hidden />}
        </Box>
      </motion.div>
      <Text fontSize="lg" fontWeight="bold" letterSpacing="title">
        {approved ? "CLI signed in" : "Login request denied"}
      </Text>
      <Text fontSize="sm" color="textMuted">
        {approved
          ? "You can close this tab and return to your terminal."
          : "The CLI was not given access. You can close this tab."}
      </Text>
    </Stack>
  );
}

export function DeviceApproval() {
  const params = useSearchParams();
  const rawCode = params.get("user_code");
  const userCode = rawCode ? normalize(rawCode) : null;
  const me = useMe();

  const verification = useQuery({
    queryKey: ["device", userCode],
    enabled: Boolean(userCode),
    queryFn: () => verifyDeviceCode(userCode!),
    retry: false,
    staleTime: Infinity,
  });
  const decision = useMutation({
    mutationFn: (approve: boolean) => (approve ? approveDeviceCode(userCode!) : denyDeviceCode(userCode!)),
  });

  if (!userCode) return <EnterCode />;
  if (verification.isPending) {
    return (
      <Stack gap="3">
        <Skeleton h="16" />
        <Skeleton h="10" />
      </Stack>
    );
  }
  if (verification.error) return <EnterCode initialError={codeError(verification.error)} />;
  if (decision.isSuccess) return <Outcome approved={decision.variables} />;

  const status = verification.data.status;
  if (status !== "pending") return <Outcome approved={status === "approved"} />;

  return (
    <Stack gap="5">
      <Flex direction="column" align="center" gap="3" py="5" bg="fillSubtle" borderRadius="14px">
        <HStack color="textMuted" fontSize="xs" gap="1.5" fontWeight="medium">
          <Box asChild boxSize="3.5">
            <Terminal aria-hidden />
          </Box>
          <Text>DoStack CLI is requesting access</Text>
        </HStack>
        <Code srOnly>{userCode}</Code>
        <HStack gap="1.5" aria-label={`Code ${userCode.split("").join(" ")}`} role="img">
          {userCode.split("").map((char, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 8, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ ...springs.pop, delay: 0.15 + i * 0.045 }}
            >
              <Flex
                w="8"
                h="11"
                align="center"
                justify="center"
                bg="surface"
                borderRadius="9px"
                boxShadow="pill"
                fontFamily="mono"
                fontSize="xl"
                fontWeight="semibold"
                ml={i === 4 ? "2" : "0"}
                aria-hidden
              >
                {char}
              </Flex>
            </motion.div>
          ))}
        </HStack>
      </Flex>
      <Text fontSize="sm" color="textMuted">
        Only approve if you just ran <Code fontSize="xs">dostack auth login</Code> and this code matches your terminal.
        The CLI will act as <strong>{me.data?.email ?? "your account"}</strong> until you log out or revoke it in{" "}
        <Link asChild color="accent">
          <NextLink href="/settings">Settings</NextLink>
        </Link>
        .
      </Text>
      {decision.error ? (
        <Alert.Root status="error" borderRadius="control">
          <Alert.Indicator />
          <Alert.Title fontWeight="normal">{codeError(decision.error)}</Alert.Title>
        </Alert.Root>
      ) : null}
      <HStack gap="3">
        <Button
          flex="1"
          variant="outline"
          onClick={() => decision.mutate(false)}
          disabled={decision.isPending}
          loading={decision.isPending && decision.variables === false}
        >
          Deny
        </Button>
        <Button
          flex="1"
          onClick={() => decision.mutate(true)}
          disabled={decision.isPending}
          loading={decision.isPending && decision.variables === true}
        >
          Approve
        </Button>
      </HStack>
    </Stack>
  );
}
