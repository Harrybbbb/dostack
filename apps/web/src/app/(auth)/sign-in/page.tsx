import { type Metadata } from "next";
import { Suspense } from "react";
import { AuthForm } from "@/features/auth/components/AuthForm";
import { AuthLayout } from "@/features/auth/components/AuthLayout";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <AuthLayout
      windowTitle="Sign In"
      title="Sign in to DoStack"
      description="Welcome back. Your agents kept the lights on."
    >
      <Suspense>
        <AuthForm mode="sign-in" />
      </Suspense>
    </AuthLayout>
  );
}
