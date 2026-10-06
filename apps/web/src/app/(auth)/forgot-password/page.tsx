import { type Metadata } from "next";
import { AuthLayout } from "@/features/auth/components/AuthLayout";
import { ForgotPasswordForm } from "@/features/auth/components/PasswordResetForms";

export const metadata: Metadata = { title: "Reset password" };

export default function Page() {
  return (
    <AuthLayout
      windowTitle="Reset Password"
      title="Forgot your password?"
      description="We'll email you a link to choose a new one."
    >
      <ForgotPasswordForm />
    </AuthLayout>
  );
}
