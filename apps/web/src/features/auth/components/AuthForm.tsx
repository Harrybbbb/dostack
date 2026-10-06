"use client";

import { Alert, Button, Field, Input, Link, Stack } from "@chakra-ui/react";
import NextLink from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { ApiRequestError } from "@/lib/api/client";
import { signIn, signUp } from "@/lib/auth/api";
import { safeNextPath } from "@/lib/auth/redirect";

const PASSWORD_MIN = 10;

const signUpSchema = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(80),
  email: z.email("Enter a valid email address."),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(128),
});
const signInSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

type Mode = "sign-in" | "sign-up";
type FieldErrors = Partial<Record<"name" | "email" | "password", string>>;

const FRIENDLY_ERRORS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match an account.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "An account with this email already exists. Sign in instead.",
  PASSWORD_TOO_SHORT: `Use at least ${PASSWORD_MIN} characters.`,
};

function describeError(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
    return FRIENDLY_ERRORS[error.code] ?? error.message;
  }
  return "Something went wrong. Try again.";
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const parsed = (mode === "sign-up" ? signUpSchema : signInSchema).safeParse(values);
    if (!parsed.success) {
      const fieldErrors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof FieldErrors;
        fieldErrors[key] ??= issue.message;
      }
      setErrors(fieldErrors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      if (mode === "sign-up") await signUp(parsed.data as z.infer<typeof signUpSchema>);
      else await signIn(parsed.data);
      router.replace(next);
      router.refresh();
    } catch (error) {
      setFormError(describeError(error));
      setSubmitting(false);
    }
  }

  const otherHref = `${mode === "sign-in" ? "/sign-up" : "/sign-in"}${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`;

  return (
    <form onSubmit={onSubmit} noValidate>
      <Stack gap="4">
        {mode === "sign-in" && params.get("reset") === "1" && !formError ? (
          <Alert.Root status="success" borderRadius="control">
            <Alert.Indicator />
            <Alert.Title fontWeight="normal">Password updated. Sign in with your new password.</Alert.Title>
          </Alert.Root>
        ) : null}
        {formError ? (
          <Alert.Root status="error" borderRadius="control">
            <Alert.Indicator />
            <Alert.Title fontWeight="normal">{formError}</Alert.Title>
          </Alert.Root>
        ) : null}
        {mode === "sign-up" ? (
          <Field.Root invalid={Boolean(errors.name)} required>
            <Field.Label>Name</Field.Label>
            <Input name="name" autoComplete="name" />
            <Field.ErrorText>{errors.name}</Field.ErrorText>
          </Field.Root>
        ) : null}
        <Field.Root invalid={Boolean(errors.email)} required>
          <Field.Label>Email</Field.Label>
          <Input name="email" type="email" autoComplete="email" autoFocus={mode === "sign-in"} />
          <Field.ErrorText>{errors.email}</Field.ErrorText>
        </Field.Root>
        <Field.Root invalid={Boolean(errors.password)} required>
          <Field.Label>Password</Field.Label>
          <Input
            name="password"
            type="password"
            autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
          />
          {mode === "sign-up" && !errors.password ? (
            <Field.HelperText>At least {PASSWORD_MIN} characters.</Field.HelperText>
          ) : null}
          {mode === "sign-in" ? (
            <Link asChild fontSize="xs" color="accent" alignSelf="flex-end" mt="1">
              <NextLink href="/forgot-password">Forgot password?</NextLink>
            </Link>
          ) : null}
          <Field.ErrorText>{errors.password}</Field.ErrorText>
        </Field.Root>
        <Button
          type="submit"
          size="lg"
          loading={submitting}
          loadingText={mode === "sign-up" ? "Creating account" : "Signing in"}
          mt="1"
        >
          {mode === "sign-up" ? "Create account" : "Sign in"}
        </Button>
      </Stack>
      <Stack mt="5" fontSize="sm" color="textMuted" align="center">
        <span>
          {mode === "sign-in" ? "New to DoStack? " : "Already have an account? "}
          <Link asChild color="accent" fontWeight="medium">
            <NextLink href={otherHref}>{mode === "sign-in" ? "Create an account" : "Sign in"}</NextLink>
          </Link>
        </span>
      </Stack>
    </form>
  );
}
