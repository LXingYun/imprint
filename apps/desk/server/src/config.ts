import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: resolve(process.cwd(), '.env') });
dotenv.config({ path: resolve(process.cwd(), '../../../.env') });

export interface AppConfig {
  port: number;
  bindHost: string;
  dataDir: string;
  webDistDir: string;
  siteTitle: string;
  siteEdition: string;
  weatherLat: number;
  weatherLon: number;
  weatherLabel: string;
  agentDisplayName: string;
  trustedCidrs: string[];
  trustedProxyIps: string[];
  unlockPassphraseHash: string;
  cookieSecret: string;
  cookieSecure: boolean;
  hostTelemetryPath: string;
  hermesUrl: string;
  hermesTokenFile: string;
  hermesTokenDirect: string;
  adapters: {
    beszelUrl: string;
    beszelEmail: string;
    beszelPassword: string;
    embyUrl: string;
    embyApiKey: string;
    immichUrl: string;
    immichApiKey: string;
    moviepilotUrl: string;
    moviepilotToken: string;
    qbUrl: string;
    qbUsername: string;
    qbPassword: string;
    trUrl: string;
    trUsername: string;
    trPassword: string;
    npmUrl: string;
    npmEmail: string;
    npmPassword: string;
    newapiUrl: string;
    newapiToken: string;
    newapiUserId: string;
    openlistUrl: string;
  };
}

function splitCsv(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT || 3100),
    bindHost: env.BIND_HOST || '0.0.0.0',
    dataDir: resolve(env.DATA_DIR || resolve(process.cwd(), 'data')),
    webDistDir: resolve(env.WEB_DIST_DIR || resolve(process.cwd(), '../web/dist')),
    siteTitle: env.SITE_TITLE || 'IMPRINT',
    siteEdition: env.SITE_EDITION || 'DESK INDEX · VOL. I',
    weatherLat: Number(env.DEFAULT_WEATHER_LAT || 35.68),
    weatherLon: Number(env.DEFAULT_WEATHER_LON || 139.69),
    weatherLabel: env.DEFAULT_WEATHER_LABEL || 'Local',
    agentDisplayName: env.AGENT_DISPLAY_NAME || 'Agent',
    trustedCidrs: splitCsv(
      env.TRUSTED_CIDRS || '127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,::1/128'
    ),
    trustedProxyIps: splitCsv(env.TRUSTED_PROXY_IPS),
    unlockPassphraseHash: (env.UNLOCK_PASSPHRASE_HASH || '').trim(),
    cookieSecret: (env.COOKIE_SECRET || 'imprint-dev-ephemeral-secret-change-in-production').trim(),
    cookieSecure: (env.COOKIE_SECURE ?? 'true').toLowerCase() !== 'false',
    hostTelemetryPath: env.HOST_TELEMETRY_PATH || '/run/imprint/host-telemetry.json',
    hermesUrl: (env.HERMES_URL || '').replace(/\/+$/, ''),
    hermesTokenFile: env.HERMES_TOKEN_FILE || '',
    hermesTokenDirect: env.HERMES_TOKEN || '',
    adapters: {
      beszelUrl: (env.BESZEL_URL || '').replace(/\/+$/, ''),
      beszelEmail: env.BESZEL_EMAIL || '',
      beszelPassword: env.BESZEL_PASSWORD || '',
      embyUrl: (env.EMBY_URL || '').replace(/\/+$/, ''),
      embyApiKey: env.EMBY_API_KEY || '',
      immichUrl: (env.IMMICH_URL || '').replace(/\/+$/, ''),
      immichApiKey: env.IMMICH_API_KEY || '',
      moviepilotUrl: (env.MOVIEPILOT_URL || '').replace(/\/+$/, ''),
      moviepilotToken: env.MOVIEPILOT_API_TOKEN || '',
      qbUrl: (env.QB_URL || '').replace(/\/+$/, ''),
      qbUsername: env.QB_USERNAME || '',
      qbPassword: env.QB_PASSWORD || '',
      trUrl: (env.TR_URL || '').replace(/\/+$/, ''),
      trUsername: env.TR_USERNAME || '',
      trPassword: env.TR_PASSWORD || '',
      npmUrl: (env.NPM_URL || '').replace(/\/+$/, ''),
      npmEmail: env.NPM_EMAIL || '',
      npmPassword: env.NPM_PASSWORD || '',
      newapiUrl: (env.NEWAPI_URL || '').replace(/\/+$/, ''),
      newapiToken: env.NEWAPI_ACCESS_TOKEN || '',
      newapiUserId: env.NEWAPI_USER_ID || '',
      openlistUrl: (env.OPENLIST_URL || '').replace(/\/+$/, ''),
    },
  };
}

let cachedTokenMtime = 0;
let cachedTokenVal = '';

export function readHermesToken(config: AppConfig): string {
  if (config.hermesTokenDirect) return config.hermesTokenDirect;
  if (!config.hermesTokenFile) return '';
  try {
    const st = statSync(config.hermesTokenFile);
    if (st.mtimeMs !== cachedTokenMtime || !cachedTokenVal) {
      cachedTokenVal = readFileSync(config.hermesTokenFile, 'utf8').trim();
      cachedTokenMtime = st.mtimeMs;
    }
    return cachedTokenVal;
  } catch {
    return '';
  }
}
