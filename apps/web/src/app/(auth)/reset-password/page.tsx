import { type Metadata } from "next";
import { Suspense } from "react";
import { AuthLayout } from "@/features/auth/components/AuthLayout";
import { ResetPasswordForm } from "@/features/auth/components/PasswordResetForms";

export const metadata: Metadata = { title: "Choose a new password" };

export default function Page() {
  return (
    <AuthLayout
      windowTitle="Reset Password"
      title="Choose a new password"
      description="Pick something you don't use anywhere else."
    >
      <Suspense>
        <ResetPasswordForm />
      </Suspense>
    </AuthLayout>
  );
}
