import { type Metadata } from "next";
import { Suspense } from "react";
import { AuthLayout } from "@/features/auth/components/AuthLayout";
import { DeviceApproval } from "@/features/device/components/DeviceApproval";

export const metadata: Metadata = { title: "Approve CLI login" };

export default function DevicePage() {
  return (
    <AuthLayout
      windowTitle="CLI Login"
      title="Approve CLI login"
      description="Connect the DoStack CLI on your computer to your account."
    >
      <Suspense>
        <DeviceApproval />
      </Suspense>
    </AuthLayout>
  );
}
