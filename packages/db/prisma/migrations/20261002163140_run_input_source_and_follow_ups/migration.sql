-- AlterTable
ALTER TABLE "runs" ADD COLUMN     "inputSource" "RunMessageSource" NOT NULL DEFAULT 'TYPED',
ADD COLUMN     "previousRunId" UUID;

-- AddForeignKey
ALTER TABLE "runs" ADD CONSTRAINT "runs_previousRunId_fkey" FOREIGN KEY ("previousRunId") REFERENCES "runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
