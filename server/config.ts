import fs from 'node:fs';
import path from 'node:path';

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  firebase: FirebaseAppletConfig | null;
  geminiApiKeyConfigured: boolean;
  geminiModel: string;
  geminiEmbeddingModel: string;
  bootstrapAdminEmail: string;
  bootstrapOrgId: string;
  bootstrapOrgName: string;
  connectorAllowlistUrl: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig | null {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<FirebaseAppletConfig>;
    if (!parsed.projectId || !parsed.firestoreDatabaseId || parsed.projectId === 'remixed-project-id') {
      return null;
    }
    return {
      projectId: parsed.projectId,
      appId: parsed.appId ?? '',
      apiKey: parsed.apiKey ?? '',
      authDomain: parsed.authDomain ?? '',
      firestoreDatabaseId: parsed.firestoreDatabaseId,
      storageBucket: parsed.storageBucket,
      messagingSenderId: parsed.messagingSenderId,
    };
  } catch {
    return null;
  }
}

export function getServerConfig(): ServerConfig {
  const firebase = loadFirebaseAppletConfig();
  const bootstrapAdminEmail = (
    process.env.BOOTSTRAP_ADMIN_EMAIL || 'kee8165.001@gmail.com'
  )
    .trim()
    .toLowerCase();

  const bootstrapOrgId = (process.env.BOOTSTRAP_ORG_ID || 'org_nova_tech')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');

  const bootstrapOrgName = (process.env.BOOTSTRAP_ORG_NAME || 'Nova Technologies').trim();
  const connectorAllowlistUrl = (process.env.CONNECTOR_ALLOWLIST_URL || '').trim();

  return {
    port: Number(process.env.PORT || 3000),
    nodeEnv: process.env.NODE_ENV || 'development',
    firebase,
    geminiApiKeyConfigured: Boolean(
      process.env.GEMINI_API_KEY &&
        process.env.GEMINI_API_KEY.trim().length > 10 &&
        process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    ),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim(),
    geminiEmbeddingModel: (process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2').trim(),
    bootstrapAdminEmail,
    bootstrapOrgId,
    bootstrapOrgName,
    connectorAllowlistUrl,
  };
}
