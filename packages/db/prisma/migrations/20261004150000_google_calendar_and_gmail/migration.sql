-- Google Calendar and Gmail integrations (ADR 0013): new providers and the capabilities that use them.
ALTER TYPE "IntegrationProvider" ADD VALUE 'GOOGLE_CALENDAR';
ALTER TYPE "IntegrationProvider" ADD VALUE 'GMAIL';
ALTER TYPE "Capability" ADD VALUE 'CALENDAR';
ALTER TYPE "Capability" ADD VALUE 'EMAIL';
