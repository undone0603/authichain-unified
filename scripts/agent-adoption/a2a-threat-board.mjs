/**
 * AuthiChain threat-board convention in an A2A 1.0 Task/Artifact envelope.
 * A2A defines the transport objects; this module validates the board payload.
 * It never sends, publishes, scores, signs, or attributes threat reports.
 */
const TASK_STATES = new Set([
  "TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED",
  "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_REJECTED",
  "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED",
]);
const PRIVATE_KEYS = new Set([
  "sourceReferencePrivate", "privateSourceReference", "privateSourceRef",
  "rawMime", "rawMessage", "rawHeaders", "rawEmail", "senderAddress",
  "recipientAddress", "walletAddress", "embeddedLinks",
]);
const REDACTIONS = [
  [ /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]" ],
  [ /\bhttps?:\/\/[^\s<>()"']+/gi, "[REDACTED_URL]" ],
  [ /\b0x[a-f0-9]{40}\b/gi, "[REDACTED_WALLET]" ],
  [ /\b(?:bc1[a-z0-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g, "[REDACTED_WALLET]" ],
];
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const nonEmpty = value => typeof value === "string" && value.trim().length > 0;

function validatePart(part, path, errors) {
  if (!isObject(part)) { errors.push(path + " must be an object"); return; }
  const fields = ["text", "raw", "url", "data"].filter(key => Object.prototype.hasOwnProperty.call(part, key));
  if (fields.length !== 1) errors.push(path + " must contain exactly one A2A Part content field");
  if ("text" in part && typeof part.text !== "string") errors.push(path + ".text must be a string");
  if ("raw" in part && typeof part.raw !== "string") errors.push(path + ".raw must be a base64 string");
  if ("url" in part && !nonEmpty(part.url)) errors.push(path + ".url must be a non-empty string");
  if ("mediaType" in part && typeof part.mediaType !== "string") errors.push(path + ".mediaType must be a string");
  if ("metadata" in part && !isObject(part.metadata)) errors.push(path + ".metadata must be an object");
}

/** Returns { valid, errors, board }. No network or I/O is performed. */
export function validateA2aThreatBoardTask(task) {
  const errors = [];
  if (!isObject(task)) return { valid: false, errors: ["Task must be an object"], board: null };
  if (!nonEmpty(task.id)) errors.push("task.id must be non-empty");
  if (!nonEmpty(task.contextId)) errors.push("task.contextId must be non-empty");
  if (!isObject(task.status)) errors.push("task.status must be an object");
  else {
    if (!TASK_STATES.has(task.status.state)) errors.push("task.status.state is not a recognized A2A TaskState");
    if (!nonEmpty(task.status.timestamp) || Number.isNaN(Date.parse(task.status.timestamp))) errors.push("task.status.timestamp must be a valid timestamp");
  }
  if ("metadata" in task && !isObject(task.metadata)) errors.push("task.metadata must be an object");
  if (!Array.isArray(task.artifacts) || task.artifacts.length === 0) {
    errors.push("task.artifacts must contain an Artifact");
    return { valid: false, errors, board: null };
  }

  const artifactIds = new Set();
  let board = null;
  for (let ai = 0; ai < task.artifacts.length; ai++) {
    const artifact = task.artifacts[ai];
    const path = "task.artifacts[" + ai + "]";
    if (!isObject(artifact)) { errors.push(path + " must be an object"); continue; }
    if (!nonEmpty(artifact.artifactId)) errors.push(path + ".artifactId must be non-empty");
    else if (artifactIds.has(artifact.artifactId)) errors.push(path + ".artifactId must be unique");
    else artifactIds.add(artifact.artifactId);
    if (!Array.isArray(artifact.parts) || artifact.parts.length === 0) { errors.push(path + ".parts must not be empty"); continue; }
    for (let pi = 0; pi < artifact.parts.length; pi++) {
      const part = artifact.parts[pi];
      validatePart(part, path + ".parts[" + pi + "]", errors);
      if (isObject(part) && isObject(part.data) && part.data.boardId === "authichain-fraud-pattern-watch") {
        if (board !== null) errors.push("Task must contain only one threat-board payload");
        if (part.mediaType !== "application/json") errors.push("Threat-board DataPart must use application/json");
        board = part.data;
      }
    }
  }
  if (!board) {
    errors.push("Task is missing the AuthiChain threat-board DataPart");
    return { valid: false, errors, board: null };
  }
  if (board.schemaVersion !== "1.0") errors.push("board.schemaVersion must be 1.0");
  if (!nonEmpty(board.title)) errors.push("board.title must be non-empty");
  if (!["PRIVATE_DRAFT", "RESTRICTED_REVIEW", "PUBLIC"].includes(board.visibility)) errors.push("board.visibility is invalid");
  if (!isObject(board.moderation)) errors.push("board.moderation must be an object");
  else {
    if (typeof board.moderation.autoPublish !== "boolean") errors.push("moderation.autoPublish must be boolean");
    if (board.moderation.autoPublish === true) errors.push("automatic publication is prohibited");
    if (board.visibility !== "PUBLIC" && board.moderation.status !== "NEEDS_HUMAN_REVIEW") errors.push("non-public board must require human review");
  }
  if (!Array.isArray(board.entries) || board.entries.length === 0) errors.push("board.entries must not be empty");
  else {
    const messageIds = new Set();
    const caseIds = new Set();
    for (let ei = 0; ei < board.entries.length; ei++) {
      const entry = board.entries[ei];
      const path = "board.entries[" + ei + "]";
      if (!isObject(entry)) { errors.push(path + " must be an A2A Message"); continue; }
      if (!nonEmpty(entry.messageId)) errors.push(path + ".messageId must be non-empty");
      else if (messageIds.has(entry.messageId)) errors.push(path + ".messageId must be unique");
      else messageIds.add(entry.messageId);
      if (entry.role !== "ROLE_AGENT") errors.push(path + ".role must be ROLE_AGENT");
      if (!Array.isArray(entry.parts) || entry.parts.length === 0) { errors.push(path + ".parts must not be empty"); continue; }
      for (let pi = 0; pi < entry.parts.length; pi++) {
        const part = entry.parts[pi];
        validatePart(part, path + ".parts[" + pi + "]", errors);
        if (!isObject(part) || !isObject(part.data)) continue;
        const data = part.data;
        if (!nonEmpty(data.case_id)) errors.push(path + ".case_id must be non-empty");
        else if (caseIds.has(data.case_id)) errors.push(path + " has a duplicate case_id");
        else caseIds.add(data.case_id);
        for (const field of ["title", "category", "confidence", "risk_level", "summary"]) {
          if (!nonEmpty(data[field])) errors.push(path + "." + field + " must be non-empty");
        }
        for (const field of ["observable_indicators", "dark_patterns", "recommended_response", "evidence_limits"]) {
          if (!Array.isArray(data[field]) || data[field].length === 0 || !data[field].every(nonEmpty)) errors.push(path + "." + field + " must be a non-empty string array");
        }
      }
    }
  }
  return { valid: errors.length === 0, errors, board };
}

function sanitizeValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (typeof value === "string") return REDACTIONS.reduce((text, rule) => text.replace(rule[0], rule[1]), value);
  if (!isObject(value)) return value;
  const clean = {};
  for (const [key, child] of Object.entries(value)) if (!PRIVATE_KEYS.has(key)) clean[key] = sanitizeValue(child);
  return clean;
}

/** Create a restricted review copy; never marks the board public or publishes it. */
export function sanitizeThreatBoardTaskForReview(task) {
  const result = validateA2aThreatBoardTask(task);
  if (!result.valid) throw new Error("Invalid A2A threat board: " + result.errors.join("; "));
  const copy = sanitizeValue(task);
  const artifact = copy.artifacts.find(item => item.parts.some(part => isObject(part) && isObject(part.data) && part.data.boardId === "authichain-fraud-pattern-watch"));
  const boardPart = artifact.parts.find(part => isObject(part) && isObject(part.data) && part.data.boardId === "authichain-fraud-pattern-watch");
  boardPart.data.visibility = "RESTRICTED_REVIEW";
  boardPart.data.moderation = { ...boardPart.data.moderation, status: "NEEDS_HUMAN_REVIEW", autoPublish: false };
  copy.metadata = { ...(isObject(copy.metadata) ? copy.metadata : {}), externalPublication: false, exportDisposition: "SANITIZED_REVIEW_COPY_NOT_PUBLISHED" };
  return copy;
}
