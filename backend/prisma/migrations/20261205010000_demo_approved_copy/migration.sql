CREATE TABLE "DemoApprovalScope" (
    "singleton" INTEGER PRIMARY KEY CHECK ("singleton" = 1),
    "projectId" TEXT NOT NULL UNIQUE REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Bind once by ID. A later duplicate, rename, or new project cannot enroll itself.
INSERT INTO "DemoApprovalScope" ("singleton", "projectId")
SELECT 1, min("id") FROM "Project" WHERE current_database() = 'otcr_staging' AND "name" = 'AI Review E2E' HAVING count(*) = 1;

CREATE TABLE "ApprovedSubmissionCopy" (
    "submissionId" TEXT PRIMARY KEY REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "approvedById" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "sha256" TEXT NOT NULL,
    "pdf" BYTEA NOT NULL CHECK (octet_length("pdf") BETWEEN 5 AND 10485760)
);
ALTER TABLE "DemoApprovalScope" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ApprovedSubmissionCopy" ENABLE ROW LEVEL SECURITY;
