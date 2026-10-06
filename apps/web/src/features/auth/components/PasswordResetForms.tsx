"use client";

import { Alert, Button, Field, Input, Link, Stack, Text } from "@chakra-ui/react";
import NextLink from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { ApiRequestError } from "@/lib/api/client";
import { requestPasswordReset, resetPassword } from "@/lib/auth/api";

const BackToSignIn = () => (
  <Text mt="5" fontSize="sm" color="textMuted" textAlign="center">
    <Link asChild color="accent" fontWeight="medium">
      <NextLink href="/sign-in">Back to sign in</NextLink>
    </Link>
  </Text>
);

export function ForgotPasswordForm() {
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = z.email().safeParse(new FormData(event.currentTarget).get("email"));
    if (!email.success) return setError("Enter a valid email address.");
    setError(null);
    setPending(true);
    try {
      await requestPasswordReset(email.data);
      setSent(true);
    } catch (err) {
      setError(
        err instanceof ApiRequestError && err.status === 429
          ? "Too many requests. Try again in a few minutes."
          : "Couldn't send the email. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  if (sent) {
    return (
      <>
        <Alert.Root status="success" borderRadius="control">
          <Alert.Indicator />
          <Alert.Title fontWeight="normal">
            If an account uses that address, a reset link is on its way. It works for one hour.
          </Alert.Title>
        </Alert.Root>
        <BackToSignIn />
      </>
    );
  }
  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate>
      <Stack gap="4">
        <Field.Root invalid={Boolean(error)} required>
          <Field.Label>Email</Field.Label>
          <Input name="email" type="email" autoComplete="email" autoFocus />
          <Field.ErrorText>{error}</Field.ErrorText>
        </Field.Root>
        <Button type="submit" size="lg" loading={pending} loadingText="Sending">
          Send reset link
        </Button>
      </Stack>
      <BackToSignIn />
    </form>
  );
}

const PASSWORD_MIN = 10;

export function ResetPasswordForm() {
  const router = useRouter();
  const token = useSearchParams().get("token");
  const linkError = useSearchParams().get("error");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!token || linkError) {
    return (
      <>
        <Alert.Root status="error" borderRadius="control">
          <Alert.Indicator />
          <Alert.Title fontWeight="normal">This reset link is invalid or has expired. Ask for a new one.</Alert.Title>
        </Alert.Root>
        <Text mt="5" fontSize="sm" textAlign="center">
          <Link asChild color="accent" fontWeight="medium">
            <NextLink href="/forgot-password">Send a new link</NextLink>
          </Link>
        </Text>
      </>
    );
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password") ?? "");
    if (password.length < PASSWORD_MIN) return setError(`Use at least ${PASSWORD_MIN} characters.`);
    if (password !== data.get("confirm")) return setError("The passwords don't match.");
    setError(null);
    setPending(true);
    try {
      await resetPassword(token!, password);
      router.replace("/sign-in?reset=1");
    } catch {
      setError("This reset link is invalid or has expired. Ask for a new one.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate>
      <Stack gap="4">
        <Field.Root invalid={Boolean(error)} required>
          <Field.Label>New password</Field.Label>
          <Input name="password" type="password" autoComplete="new-password" autoFocus />
          <Field.HelperText>
            At least {PASSWORD_MIN} characters. You&apos;ll be signed out everywhere else.
          </Field.HelperText>
        </Field.Root>
        <Field.Root invalid={Boolean(error)} required>
          <Field.Label>Confirm password</Field.Label>
          <Input name="confirm" type="password" autoComplete="new-password" />
          <Field.ErrorText>{error}</Field.ErrorText>
        </Field.Root>
        <Button type="submit" size="lg" loading={pending} loadingText="Saving">
          Set new password
        </Button>
      </Stack>
    </form>
  );
}
