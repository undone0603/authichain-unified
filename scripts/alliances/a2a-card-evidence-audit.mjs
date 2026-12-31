#!/usr/bin/env node
/** Offline A2A Agent Card evidence audit. Descriptor presence is NOT a task handshake. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_HOST = 'authichain.com';
const DEFAULT_PATH = '/api/a2a';
const DEFAULT_VERSIONS = Object.freeze(['1.0']);
const COMPAT_V03_VERSIONS = Object.freeze(['1.0', '0.3', '0.3.0']);

function normalizeVersions(versions) {
  const list = Array.isArray(versions) && versions.length ? versions : DEFAULT_VERSIONS;
  const cleaned = list.map(v => (typeof v === 'string' ? v.trim() : '')).filter(Boolean);
  if (!cleaned.length) {
    throw new Error('allowVersions must contain at least one non-empty version string');
  }
  return [...new Set(cleaned)];
}

/** Resolve and validate target host/path constraints; fail closed on malformed targets. */
export function resolveAuditConfig(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Audit options must be an object');
  }
  const { targetUrl, expectedHost, expectedPath, allowAnyPath = false, allowV03 = false, allowVersions } = options;
  if (targetUrl !== undefined && (expectedHost !== undefined || expectedPath !== undefined)) {
    throw new Error('Specify either targetUrl or expectedHost/expectedPath, not both');
  }

  let host = DEFAULT_HOST;
  let path = DEFAULT_PATH;
  let port = '';

  if (targetUrl !== undefined) {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      throw new Error(`Invalid targetUrl: ${targetUrl}`);
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('targetUrl must be a clean https:// URL without credentials, query, or fragment');
    }
    host = parsed.hostname;
    path = parsed.pathname;
    port = parsed.port;
  } else {
    if (expectedHost !== undefined) {
      if (typeof expectedHost !== 'string') {
        throw new Error(`Invalid expectedHost: ${expectedHost}`);
      }
      const trimmedHost = expectedHost.trim();
      if (!trimmedHost || /[:/?#@\s\\]/.test(trimmedHost)) {
        throw new Error(`Invalid expectedHost: ${expectedHost}`);
      }
      let parsedHost;
      try {
        parsedHost = new URL(`https://${trimmedHost}`);
      } catch {
        throw new Error(`Invalid expectedHost: ${expectedHost}`);
      }
      if (
        !parsedHost.hostname ||
        parsedHost.username ||
        parsedHost.password ||
        parsedHost.port ||
        parsedHost.pathname !== '/' ||
        parsedHost.search ||
        parsedHost.hash
      ) {
        throw new Error(`Invalid expectedHost: ${expectedHost}`);
      }
      host = parsedHost.hostname;
    }
    if (expectedPath !== undefined) {
      if (typeof expectedPath !== 'string' || !expectedPath.startsWith('/') || /[?#\s\\]/.test(expectedPath)) {
        throw new Error(`Invalid expectedPath: ${expectedPath}`);
      }
      let parsedPath;
      try {
        parsedPath = new URL(`https://${host}${expectedPath}`);
      } catch {
        throw new Error(`Invalid expectedPath: ${expectedPath}`);
      }
      if (
        parsedPath.hostname !== host ||
        parsedPath.username ||
        parsedPath.password ||
        parsedPath.port ||
        parsedPath.search ||
        parsedPath.hash
      ) {
        throw new Error(`Invalid expectedPath: ${expectedPath}`);
      }
      path = parsedPath.pathname;
    }
  }

  const acceptedVersions = allowVersions !== undefined
    ? normalizeVersions(allowVersions)
    : (allowV03 ? [...COMPAT_V03_VERSIONS] : [...DEFAULT_VERSIONS]);

  return {
    expectedHost: host,
    expectedPath: allowAnyPath ? null : path,
    expectedPort: port,
    allowAnyPath: Boolean(allowAnyPath),
    acceptedVersions,
  };
}

function isCleanHttpsTarget(value, config) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== config.expectedHost || url.port !== config.expectedPort) {
      return false;
    }
    if (url.username || url.password || url.search || url.hash) return false;
    const normalizedPath = url.pathname.replace(/\/+$/, '') || '/';
    if (normalizedPath === '/api/retain') return false;
    return config.allowAnyPath || url.pathname === config.expectedPath;
  } catch {
    return false;
  }
}

export function auditAgentCard(card, options = {}) {
  const config = resolveAuditConfig(options);
  const failures = [];
  const add = s => failures.push(s);
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    return {
      status: 'REJECTED',
      failures: ['NOT_JSON_OBJECT'],
      descriptorOnly: true,
      a2aTaskAccepted: false,
      externalIntegrationCounted: false,
      target: {
        expectedHost: config.expectedHost,
        expectedPath: config.expectedPath,
        allowAnyPath: config.allowAnyPath,
        acceptedProtocolVersions: config.acceptedVersions,
        observedProtocolVersions: [],
      },
    };
  }
  if (typeof card.name !== 'string' || !card.name.trim()) add('NAME_MISSING');
  if (typeof card.version !== 'string' || !card.version.trim()) add('CARD_VERSION_MISSING');
  if (!Array.isArray(card.skills) || !card.skills.length ||
      card.skills.some(s => !s || typeof s.id !== 'string' || !s.id.trim() ||
        typeof s.name !== 'string' || !s.name.trim())) add('SKILLS_INVALID');
  const interfaces = Array.isArray(card.supportedInterfaces) ? card.supportedInterfaces : [];
  // A top-level url is optional metadata, never a replacement for declared
  // supportedInterfaces. If present, validate it even if another binding is valid.
  if (card.url !== undefined && !isCleanHttpsTarget(card.url, config)) add('UNEXPECTED_TARGET');
  if (!interfaces.length) add('NO_INTERFACE');
  if (interfaces.some(i => !i || typeof i !== 'object' || Array.isArray(i) || !isCleanHttpsTarget(i.url, config))) {
    add('UNEXPECTED_TARGET');
  }
  const acceptedSet = new Set(config.acceptedVersions);
  if (!interfaces.some(i => i && typeof i === 'object' && !Array.isArray(i) &&
    i.protocolBinding === 'JSONRPC' && acceptedSet.has(i.protocolVersion) && isCleanHttpsTarget(i.url, config))) {
    add('NO_EXPECTED_JSONRPC_V1_INTERFACE');
  }
  if (card.capabilities && (typeof card.capabilities !== 'object' || Array.isArray(card.capabilities))) add('CAPABILITIES_INVALID');

  const observedProtocolVersions = [...new Set(
    interfaces
      .map(i => (i && typeof i === 'object' && typeof i.protocolVersion === 'string' ? i.protocolVersion.trim() : ''))
      .filter(Boolean)
  )];

  return {
    status: failures.length ? 'REJECTED' : 'DESCRIPTOR_REVIEW_REQUIRED',
    failures: [...new Set(failures)],
    descriptorOnly: true,
    a2aTaskAccepted: false,
    externalIntegrationCounted: false,
    target: {
      expectedHost: config.expectedHost,
      expectedPath: config.expectedPath,
      allowAnyPath: config.allowAnyPath,
      acceptedProtocolVersions: config.acceptedVersions,
      observedProtocolVersions,
    },
    requiredNextEvidence: ['UTC HTTP GET status and raw card SHA-256', 'Pinned official A2A schema validation',
      'Consent-authorized JSON-RPC request/response with matching IDs and task lifecycle',
      'External operator identity and separate acceptance decision'],
  };
}

const KNOWN_CLI_FLAGS = new Set(['--target', '--expected-host', '--expected-path', '--allow-any-path', '--allow-v03']);

export function parseCliArgs(argv) {
  const options = {};
  let cardPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      if (cardPath !== null) throw new Error(`Unexpected positional argument: ${arg}`);
      cardPath = arg;
      continue;
    }
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
    const nextVal = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
      const candidate = argv[i + 1];
      const candidateFlag = candidate.split('=', 1)[0];
      if (KNOWN_CLI_FLAGS.has(candidateFlag)) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return candidate;
    };
    if (flag === '--target') options.targetUrl = nextVal();
    else if (flag === '--expected-host') options.expectedHost = nextVal();
    else if (flag === '--expected-path') options.expectedPath = nextVal();
    else if (flag === '--allow-any-path') {
      if (inlineVal !== null) throw new Error(`${flag} does not accept a value`);
      options.allowAnyPath = true;
    } else if (flag === '--allow-v03') {
      if (inlineVal !== null) throw new Error(`${flag} does not accept a value`);
      options.allowV03 = true;
    }
    else throw new Error(`Unknown flag: ${flag}`);
  }
  if (!cardPath) throw new Error('Missing agent-card.json path');
  return { cardPath, options };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(process.argv.slice(2));
    resolveAuditConfig(parsedArgs.options);
  } catch (error) {
    console.error(`Usage: node scripts/alliances/a2a-card-evidence-audit.mjs agent-card.json [--target https://host/path | --expected-host host [--expected-path /path | --allow-any-path]] [--allow-v03]\nError: ${error.message}`);
    process.exitCode = 2;
  }
  if (parsedArgs && process.exitCode !== 2) {
    try {
      const card = JSON.parse(readFileSync(parsedArgs.cardPath, 'utf8'));
      const result = auditAgentCard(card, parsedArgs.options);
      console.log(JSON.stringify(result, null, 2));
      if (result.status === 'REJECTED') process.exitCode = 1;
    } catch (error) {
      console.error('REJECTED:', error.message);
      process.exitCode = 1;
    }
  }
}
