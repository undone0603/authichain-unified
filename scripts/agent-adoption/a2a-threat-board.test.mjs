import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeThreatBoardTaskForReview,
  validateA2aThreatBoardTask,
} from "./a2a-threat-board.mjs";

const makeTask = () => ({
  id: "task-1",
  contextId: "context-1",
  status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-28T14:00:00Z" },
  artifacts: [{
    artifactId: "artifact-1",
    name: "Threat board",
    parts: [{
      data: {
        boardId: "authichain-fraud-pattern-watch",
        title: "Fraud Pattern Watch",
        schemaVersion: "1.0",
        visibility: "PRIVATE_DRAFT",
        moderation: { status: "NEEDS_HUMAN_REVIEW", autoPublish: false },
        entries: [{
          messageId: "message-1",
          role: "ROLE_AGENT",
          parts: [{
            data: {
              case_id: "AC-THREAT-TEST-001",
              title: "Test pattern",
              category: "TEST_PATTERN",
              confidence: "PATTERN_INDICATORS",
              risk_level: "MEDIUM",
              summary: "An example report with contact test@example.com and https://example.test/path",
              observable_indicators: ["Unsolicited contact"],
              dark_patterns: ["Artificial urgency"],
              recommended_response: ["Verify independently"],
              evidence_limits: ["No independent corroboration"],
              wallet: "0x0000000000000000000000000000000000000000",
            },
            mediaType: "application/json",
          }],
          metadata: { sourceReferencePrivate: { mailbox: "private-alias", thread_id: "private-thread" } },
        }],
      },
      mediaType: "application/json",
    }],
  }],
  metadata: { protocol: "A2A v1.0 data model", externalPublication: false },
});

test("validates A2A Task, Artifact, DataPart, and analyst Message", () => {
  const result = validateA2aThreatBoardTask(makeTask());
  assert.equal(result.valid, true, result.errors.join("\n"));
  assert.equal(result.board.entries.length, 1);
});

test("rejects malformed A2A Task fields and unknown task states", () => {
  const task = makeTask();
  task.id = "";
  task.status.state = "TASK_STATE_RUNNING";
  const result = validateA2aThreatBoardTask(task);
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /task.id/);
  assert.match(result.errors.join(" "), /TaskState/);
});

test("enforces A2A Part oneof semantics", () => {
  const task = makeTask();
  task.artifacts[0].parts[0].text = "also text";
  const result = validateA2aThreatBoardTask(task);
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /exactly one A2A Part/);
});

test("rejects duplicate A2A artifact and message identifiers", () => {
  const task = makeTask();
  task.artifacts.push(structuredClone(task.artifacts[0]));
  task.artifacts[1].parts[0].data.entries[0].messageId = "message-1";
  const result = validateA2aThreatBoardTask(task);
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /artifactId must be unique/);
  assert.match(result.errors.join(" "), /only one threat-board payload/);
});

test("blocks auto-publication and non-review-ready draft labels", () => {
  const task = makeTask();
  task.artifacts[0].parts[0].data.moderation.autoPublish = true;
  const result = validateA2aThreatBoardTask(task);
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /automatic publication is prohibited/);
});

test("sanitizes private source locators and common contact/link/wallet strings", () => {
  const task = makeTask();
  const clean = sanitizeThreatBoardTaskForReview(task);
  const serialized = JSON.stringify(clean);
  assert.equal(serialized.includes("sourceReferencePrivate"), false);
  assert.equal(serialized.includes("private-thread"), false);
  assert.equal(serialized.includes("test@example.com"), false);
  assert.equal(serialized.includes("https://example.test/path"), false);
  assert.equal(serialized.includes("0x0000000000000000000000000000000000000000"), false);
  assert.equal(clean.artifacts[0].parts[0].data.visibility, "RESTRICTED_REVIEW");
  assert.equal(clean.artifacts[0].parts[0].data.moderation.autoPublish, false);
  assert.equal(clean.metadata.externalPublication, false);
  assert.equal(clean.metadata.exportDisposition, "SANITIZED_REVIEW_COPY_NOT_PUBLISHED");
  assert.match(clean.artifacts[0].parts[0].data.entries[0].parts[0].data.summary, /\[REDACTED_EMAIL\]/);
});

test("refuses to prepare a review copy from an invalid board", () => {
  const task = makeTask();
  task.artifacts[0].parts[0].data.entries = [];
  assert.throws(() => sanitizeThreatBoardTaskForReview(task), /Invalid A2A threat board/);
});
