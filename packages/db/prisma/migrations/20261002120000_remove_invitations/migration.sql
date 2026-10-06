-- DropForeignKey
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_invitedById_fkey";

-- DropForeignKey
ALTER TABLE "invitations" DROP CONSTRAINT "invitations_workspaceId_fkey";

-- DropTable
DROP TABLE "invitations";

-- DropEnum
DROP TYPE "InvitationStatus";

