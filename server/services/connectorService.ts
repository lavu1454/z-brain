import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { z } from 'zod';
import type {
  ConnectorSourceKind,
  KnowledgeDocument,
  Member,
  SystemConnectorRecord,
} from '../../shared/types.ts';
import { isActiveAdmin } from '../../shared/authorization.ts';
import { getServerConfig } from '../config.ts';
import {
  commitFirestoreWrites,
  getFirestoreDoc,
  queryFirestoreCollection,
  type CommitWrite,
} from '../firestoreRest.ts';
import type { RequestAuthContext } from '../middleware/auth.ts';
import {
  parseStructuredJsonRecords,
  type JsonConnectorInputRecord,
} from './documentParser.ts';
import {
  runIngestionPipelineForParsed,
  type DocumentServiceDeps,
  type DocumentStoreAdapter,
} from './documentService.ts';
import { SYNTHETIC_INVENTORY_FIXTURE_RECORDS } from './sampleGenerator.ts';

export class ConnectorError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'ConnectorError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

const MAX_CONNECTOR_PAYLOAD_BYTES = 1024 * 1024; // 1 MB
const CONNECTOR_FETCH_TIMEOUT_MS = 5000;

const externalRecordSchema = z
  .object({
    recordId: z.string().trim().min(1).max(64),
  })
  .catchall(z.union([z.string(), z.number(), z.boolean(), z.null()]));

const externalPayloadSchema = z.object({
  systemName: z.string().trim().min(2).max(120).optional(),
  records: z.array(externalRecordSchema).min(1).max(200),
});

export interface ConnectorCatalogItem {
  id: string;
  name: string;
  sourceKind: ConnectorSourceKind;
  description: string;
  isSyntheticDemo: boolean;
  configured: boolean;
  allowlistedOrigin?: string;
  record: SystemConnectorRecord | null;
}

const defaultStore: DocumentStoreAdapter = {
  getDoc: getFirestoreDoc,
  queryCollection: queryFirestoreCollection,
  commit: commitFirestoreWrites,
};

function isPrivateOrRestrictedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe80')) return true; // link-local
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrRestrictedIp(lower.slice('::ffff:'.length));
    }
    return false;
  }
  return true;
}

/**
 * Strict SSRF guard for optional allowlisted HTTPS JSON connector.
 * Rejects arbitrary URLs, non-HTTPS protocols, private/loopback/metadata IPs, and DNS rebinding.
 */
export async function validateAllowlistedConnectorUrl(
  requestedUrl: string,
  configuredAllowlistUrl: string
): Promise<URL> {
  if (!configuredAllowlistUrl) {
    throw new ConnectorError(
      400,
      'SSRF_BLOCKED',
      'External HTTPS connector is disabled because CONNECTOR_ALLOWLIST_URL is not configured on the server.'
    );
  }

  let allowParsed: URL;
  let reqParsed: URL;
  try {
    allowParsed = new URL(configuredAllowlistUrl);
    reqParsed = new URL(requestedUrl);
  } catch {
    throw new ConnectorError(400, 'SSRF_BLOCKED', 'Invalid connector URL format.');
  }

  if (reqParsed.protocol !== 'https:' || allowParsed.protocol !== 'https:') {
    throw new ConnectorError(
      400,
      'SSRF_BLOCKED',
      'External connectors strictly require HTTPS URLs.'
    );
  }

  if (reqParsed.username || reqParsed.password) {
    throw new ConnectorError(400, 'SSRF_BLOCKED', 'Credentials in connector URLs are prohibited.');
  }

  // Exact origin + pathname (+ query string if allowlisted) match against server-configured allowlist
  if (
    reqParsed.origin !== allowParsed.origin ||
    reqParsed.pathname !== allowParsed.pathname ||
    (allowParsed.search && reqParsed.search !== allowParsed.search)
  ) {
    throw new ConnectorError(
      400,
      'SSRF_BLOCKED',
      'Requested connector URL does not match the server-configured CONNECTOR_ALLOWLIST_URL.'
    );
  }

  const host = reqParsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new ConnectorError(400, 'SSRF_BLOCKED', 'Private or internal hostnames are blocked.');
  }

  if (net.isIP(host) && isPrivateOrRestrictedIp(host)) {
    throw new ConnectorError(400, 'SSRF_BLOCKED', 'Private, loopback, or metadata IP addresses are blocked.');
  }

  // Resolve DNS to prevent DNS rebinding to private/metadata IPs
  try {
    const addresses = await dns.lookup(host, { all: true });
    if (addresses.length === 0) {
      throw new ConnectorError(400, 'SSRF_BLOCKED', 'Connector hostname did not resolve.');
    }
    for (const addr of addresses) {
      if (isPrivateOrRestrictedIp(addr.address)) {
        throw new ConnectorError(
          400,
          'SSRF_BLOCKED',
          'Connector hostname resolved to a private or restricted IP address and was blocked.'
        );
      }
    }
  } catch (err) {
    if (err instanceof ConnectorError) throw err;
    throw new ConnectorError(
      502,
      'CONNECTOR_DNS_FAILED',
      'Unable to resolve allowlisted connector hostname.',
      true
    );
  }

  return reqParsed;
}

async function fetchAllowlistedJson(url: URL): Promise<{
  systemName: string;
  records: JsonConnectorInputRecord[];
  rawBytes: Buffer;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONNECTOR_FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new ConnectorError(
        502,
        'CONNECTOR_HTTP_ERROR',
        `Allowlisted connector returned HTTP ${res.status}.`,
        true
      );
    }

    const reader = res.body?.getReader();
    if (!reader) {
      throw new ConnectorError(502, 'CONNECTOR_EMPTY_BODY', 'Connector returned an empty response.');
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_CONNECTOR_PAYLOAD_BYTES) {
          throw new ConnectorError(
            413,
            'CONNECTOR_PAYLOAD_TOO_LARGE',
            'External JSON connector response exceeded the 1 MB safety limit.'
          );
        }
        chunks.push(value);
      }
    }

    const rawBytes = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBytes.toString('utf8'));
    } catch {
      throw new ConnectorError(422, 'CONNECTOR_INVALID_JSON', 'Connector response is not valid JSON.');
    }

    const validated = externalPayloadSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new ConnectorError(
        422,
        'CONNECTOR_SCHEMA_INVALID',
        'Connector JSON must contain a non-empty "records" array where each item has a string "recordId".'
      );
    }

    return {
      systemName: validated.data.systemName || `External JSON Feed (${url.hostname})`,
      records: validated.data.records as JsonConnectorInputRecord[],
      rawBytes,
    };
  } catch (err) {
    if (err instanceof ConnectorError) throw err;
    if ((err as Error)?.name === 'AbortError') {
      throw new ConnectorError(504, 'CONNECTOR_TIMEOUT', 'External connector request timed out after 5 seconds.', true);
    }
    throw new ConnectorError(
      502,
      'CONNECTOR_FETCH_FAILED',
      'External connector request failed or attempted a prohibited redirect.',
      true
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function listSystemConnectors(
  auth: RequestAuthContext,
  member: Member,
  deps?: DocumentServiceDeps
): Promise<ConnectorCatalogItem[]> {
  if (!isActiveAdmin(member)) {
    throw new ConnectorError(403, 'ADMIN_REQUIRED', 'Only organisation Administrators can manage internal system connectors.');
  }

  const store = deps?.store ?? defaultStore;
  const config = getServerConfig();
  const saved = await store.queryCollection<SystemConnectorRecord>(
    auth.idToken,
    `organizations/${member.orgId}`,
    'connectors',
    [{ field: 'orgId', op: 'EQUAL', value: member.orgId }],
    50
  );
  const byId = new Map(saved.map((c) => [c.id, c]));

  let allowOrigin: string | undefined;
  if (config.connectorAllowlistUrl) {
    try {
      allowOrigin = new URL(config.connectorAllowlistUrl).origin;
    } catch {
      allowOrigin = undefined;
    }
  }

  return [
    {
      id: 'conn_nova_inventory',
      name: 'Nova Technologies IT Hardware & License Inventory (Synthetic Demo)',
      sourceKind: 'SYNTHETIC_FIXTURE',
      description:
        'Built-in read-only JSON demonstration fixture with 8 fictional Nova Technologies IT asset and license records. Imports land in Pending Approval for the target department Knowledge Owner.',
      isSyntheticDemo: true,
      configured: true,
      record: byId.get('conn_nova_inventory') ?? null,
    },
    {
      id: 'conn_allowlisted_https',
      name: 'Allowlisted HTTPS Read-Only JSON Endpoint',
      sourceKind: 'ALLOWLISTED_HTTPS',
      description: allowOrigin
        ? `Reads schema-validated JSON records from the server-configured allowlisted HTTPS endpoint (${allowOrigin}).`
        : 'Optional external HTTPS JSON feed. Set CONNECTOR_ALLOWLIST_URL in server environment variables to enable.',
      isSyntheticDemo: false,
      configured: Boolean(allowOrigin),
      allowlistedOrigin: allowOrigin,
      record: byId.get('conn_allowlisted_https') ?? null,
    },
  ];
}

export async function runConnectorImport(
  auth: RequestAuthContext,
  member: Member,
  input: {
    sourceKind: ConnectorSourceKind;
    departmentId: string;
    audience: 'ORG' | 'DEPARTMENT';
    title?: string;
    version?: string;
    policyKey?: string;
    endpointUrl?: string;
  },
  deps?: DocumentServiceDeps
): Promise<{ connector: SystemConnectorRecord; document: KnowledgeDocument }> {
  if (!isActiveAdmin(member)) {
    throw new ConnectorError(
      403,
      'ADMIN_REQUIRED',
      'Only organisation Administrators can run internal system connector imports.'
    );
  }

  const store = deps?.store ?? defaultStore;
  const config = getServerConfig();
  const orgId = member.orgId;
  const connectorId =
    input.sourceKind === 'SYNTHETIC_FIXTURE' ? 'conn_nova_inventory' : 'conn_allowlisted_https';

  let systemName: string;
  let records: JsonConnectorInputRecord[];
  let rawBytes: Buffer;
  let fileName: string;
  let isSyntheticDemo = false;

  if (input.sourceKind === 'SYNTHETIC_FIXTURE') {
    systemName = 'Nova Technologies IT Hardware & License Inventory (Synthetic Demo)';
    records = SYNTHETIC_INVENTORY_FIXTURE_RECORDS;
    rawBytes = Buffer.from(
      JSON.stringify({ systemName, isSyntheticDemo: true, records }),
      'utf8'
    );
    fileName = 'NovaTech_Internal_Inventory.json';
    isSyntheticDemo = true;
  } else {
    const requestedUrl = (input.endpointUrl || config.connectorAllowlistUrl).trim();
    const validUrl = await validateAllowlistedConnectorUrl(
      requestedUrl,
      config.connectorAllowlistUrl
    );
    const fetched = await fetchAllowlistedJson(validUrl);
    systemName = fetched.systemName;
    records = fetched.records;
    rawBytes = fetched.rawBytes;
    fileName = `${connectorId}_sync.json`;
    isSyntheticDemo = false;
  }

  const parsed = parseStructuredJsonRecords({
    systemName,
    connectorId,
    fileName,
    records,
    isSyntheticDemo,
    rawSizeBytes: rawBytes.length,
  });

  // Include version/timestamp salt only when user explicitly supplies a new version so duplicate imports of identical payload/version are still caught cleanly
  const version = (input.version?.trim() || new Date().toISOString().slice(0, 10)).slice(0, 40);
  const contentHash = crypto
    .createHash('sha256')
    .update(rawBytes)
    .update('\0')
    .update(version)
    .digest('hex');

  const document = await runIngestionPipelineForParsed(
    auth,
    member,
    {
      fileName,
      contentHash,
      metadata: {
        title: input.title?.trim() || systemName,
        category: 'SYSTEM_RECORD',
        ownerDepartmentId: input.departmentId,
        responsibleOwnerId: '',
        audience: input.audience,
        allowedUserIds: [],
        policyKey: input.policyKey?.trim() || (isSyntheticDemo ? 'it-hardware-inventory' : 'external-json-sync'),
        version,
        effectiveFrom: new Date().toISOString().slice(0, 10),
        effectiveTo: '',
        supersedesId: '',
      },
      parsed,
      sourceTypeFallback: 'JSON_CONNECTOR',
      sourceMetadataFallback: parsed.sourceMetadata,
      allowAdminConnector: true,
    },
    deps
  );

  // Upsert connector sync status record under /organizations/{orgId}/connectors/{connectorId}
  const existingConnector = await store.getDoc<SystemConnectorRecord>(
    auth.idToken,
    `organizations/${orgId}/connectors/${connectorId}`
  );
  const nowIso = new Date().toISOString();
  const syncStatus: 'SUCCESS' | 'FAILED' = document.status === 'PENDING_APPROVAL' ? 'SUCCESS' : 'FAILED';

  const connectorWrite: CommitWrite = existingConnector
    ? {
        type: 'update',
        path: `organizations/${orgId}/connectors/${connectorId}`,
        fields: {
          name: systemName.slice(0, 120),
          departmentId: input.departmentId,
          audience: input.audience,
          active: true,
          lastSyncAt: nowIso,
          lastSyncStatus: syncStatus,
          lastSyncRecordCount: records.length,
          lastSyncDocumentId: document.id,
          updatedBy: auth.uid,
        },
        updateMask: [
          'name',
          'departmentId',
          'audience',
          'active',
          'lastSyncAt',
          'lastSyncStatus',
          'lastSyncRecordCount',
          'lastSyncDocumentId',
          'updatedBy',
        ],
        serverTimestamps: ['updatedAt'],
      }
    : {
        type: 'create',
        path: `organizations/${orgId}/connectors/${connectorId}`,
        fields: {
          id: connectorId,
          orgId,
          name: systemName.slice(0, 120),
          sourceKind: input.sourceKind,
          departmentId: input.departmentId,
          audience: input.audience,
          active: true,
          lastSyncAt: nowIso,
          lastSyncStatus: syncStatus,
          lastSyncRecordCount: records.length,
          lastSyncDocumentId: document.id,
          updatedBy: auth.uid,
        },
        serverTimestamps: ['createdAt', 'updatedAt'],
      };

  const auditId = `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await store.commit(auth.idToken, [
    connectorWrite,
    {
      type: 'create',
      path: `organizations/${orgId}/auditLogs/${auditId}`,
      fields: {
        id: auditId,
        orgId,
        actorId: auth.uid,
        action: 'CONNECTOR_IMPORT_EXECUTED',
        targetId: connectorId,
        outcome: syncStatus === 'SUCCESS' ? 'SUCCESS' : 'FAILURE',
        summary: `Connector ${connectorId} imported ${records.length} records to ${document.id} (${document.status})`,
      },
      serverTimestamps: ['timestamp'],
    },
  ]);

  const connector = await store.getDoc<SystemConnectorRecord>(
    auth.idToken,
    `organizations/${orgId}/connectors/${connectorId}`
  );
  if (!connector) {
    throw new ConnectorError(503, 'CONNECTOR_READBACK_FAILED', 'Unable to read back connector status.', true);
  }

  return { connector, document };
}
