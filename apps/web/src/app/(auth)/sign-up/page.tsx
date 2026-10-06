import { type Metadata } from "next";
import { Suspense } from "react";
import { AuthForm } from "@/features/auth/components/AuthForm";
import { AuthLayout } from "@/features/auth/components/AuthLayout";

export const metadata: Metadata = { title: "Create account" };

export default function SignUpPage() {
  return (
    <AuthLayout
      windowTitle="Create Account"
      title="Create your account"
      description="You'll get a personal workspace to start building agents in."
    >
      <Suspense>
        <AuthForm mode="sign-up" />
      </Suspense>
    </AuthLayout>
  );
}
