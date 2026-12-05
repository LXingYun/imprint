import { jsonFetch } from './client';

export interface CustomEndpointItem {
  id: string;
  name: string;
  base_url: string;
  model: string;
  models: string[];
  api_mode: '' | 'chat_completions' | 'codex_responses' | 'anthropic_messages' | string;
  context_length: number | null;
  discover_models: boolean;
  hasApiKey: boolean;
  active: boolean;
  source: string;
}

export interface CustomEndpointsSnapshot {
  endpoints: CustomEndpointItem[];
  current: {
    provider: string;
    model: string;
    base_url: string;
  } | null;
}

export interface CustomEndpointUpsertPayload {
  id?: string;
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  api_mode?: '' | 'chat_completions' | 'codex_responses' | 'anthropic_messages';
  context_length?: number | null;
  discover_models?: boolean;
  make_default?: boolean;
  models?: string[];
}

export interface CustomEndpointValidatePayload {
  name?: string;
  base_url: string;
  model?: string;
  api_key?: string;
  api_mode?: '' | 'chat_completions' | 'codex_responses' | 'anthropic_messages';
}

export interface CustomEndpointValidateResult {
  ok: boolean;
  reachable: boolean;
  message: string;
  models: string[];
  transport_checked: string;
  resolved_base_url: string;
}

export interface AuxiliaryTaskItem {
  task: string;
  provider: string;
  model: string;
  base_url: string;
  reasoning_effort: string | null;
  local_endpoint: boolean;
  label?: string;
  hint?: string;
  plugin?: string;
  inherit_from?: string;
}

export interface MoaModelSlot {
  provider: string;
  model: string;
  reasoning_effort?: string | null;
  enabled: boolean;
}

export interface MoaPresetConfig {
  enabled: boolean;
  reference_models: MoaModelSlot[];
  aggregator: { provider: string; model: string; reasoning_effort?: string | null } | null;
  reference_temperature: number | null;
  aggregator_temperature: number | null;
  reference_timeout: number | null;
  degraded_reference_policy: 'loud' | 'silent' | string;
  fanout: string;
}

export interface MoaConfig extends MoaPresetConfig {
  default_preset: string;
  active_preset: string;
  presets: Record<string, MoaPresetConfig>;
  privacy_filter: string;
}

export type MoaPresetUpdatePayload = Partial<Omit<MoaPresetConfig, 'aggregator'>> & {
  aggregator?: { provider: string; model: string; reasoning_effort?: string | null } | null;
};

export interface MoaUpdatePayload extends MoaPresetUpdatePayload {
  default_preset?: string;
  active_preset?: string;
  presets?: Record<string, MoaPresetUpdatePayload>;
}

export interface AuxiliaryAndMoaSnapshot {
  main: { provider: string; model: string };
  tasks: AuxiliaryTaskItem[];
  moa: MoaConfig;
}

export interface ConfigSchemaField {
  key: string;
  type: 'boolean' | 'list' | 'number' | 'select' | 'string';
  description: string;
  category: string;
  options?: string[];
  clearable?: boolean;
  searchable?: boolean;
  value: unknown;
}

export interface ConfigSchemaCategory {
  id: string;
  primary: boolean;
  fieldCount: number;
}

export interface ConfigSchemaSnapshot {
  category_order: string[];
  categories: ConfigSchemaCategory[];
  fields: Record<string, ConfigSchemaField>;
  values: Record<string, unknown>;
  filteredCount: number;
}

export interface PlatformEnvVarItem {
  key: string;
  required: boolean;
  is_set: boolean;
  redacted_value: string;
  value: null;
  description: string;
  prompt: string;
  help: string;
  url: string | null;
  is_password: boolean;
  is_list: boolean;
  advanced: boolean;
}

export interface MessagingPlatformItem {
  id: string;
  name: string;
  description: string;
  docs_url: string | null;
  enabled: boolean;
  configured: boolean;
  gateway_running: boolean;
  state: string;
  error_code: string | null;
  error_message: string | null;
  updated_at: string | null;
  home_channel: { platform: string; name: string; configured: boolean } | null;
  ingress_url: string | null;
  disabled_by_relay: boolean;
  relay_exclusive: boolean;
  relay_fronted: boolean;
  critical: boolean;
  env_vars: PlatformEnvVarItem[];
}

export interface AvailablePlatformItem {
  name: string;
  title: string;
  badge: string;
  summary: string;
}

export interface MessagingPlatformsSnapshot {
  degraded: boolean;
  error?: string;
  detail?: string;
  platforms: MessagingPlatformItem[];
  available: AvailablePlatformItem[];
}

export interface PlatformTestResult {
  ok: boolean;
  state?: string;
  message?: string;
  auth_posture?: string;
}

export interface PairingPendingItem {
  platform: string;
  code: string;
  request_id: string;
  user_id: string;
  user_name: string;
  created_at: string | null;
  expires_at: string | null;
}

export interface PairingApprovedItem {
  platform: string;
  user_id: string;
  user_name: string;
  approved_at: string | null;
}

export interface PairingSnapshot {
  pending: PairingPendingItem[];
  approved: PairingApprovedItem[];
}

export interface WebhookSubscriptionItem {
  name: string;
  description: string;
  events: string[];
  deliver: string;
  deliver_only: boolean;
  prompt: string;
  script: string;
  skills: string[];
  created_at: string | null;
  url: string;
  signature: 'generic' | 'github' | 'gitlab' | 'linear' | string;
  secret_set: boolean;
  enabled: boolean;
}

export interface WebhooksSnapshot {
  enabled: boolean;
  base_url: string;
  subscriptions: WebhookSubscriptionItem[];
}

export interface EnvVarItem {
  key: string;
  is_set: boolean;
  redacted_value: string;
  category: string;
  description: string;
  url: string | null;
  is_password: boolean;
  provider: string;
  provider_label: string;
  channel_managed: boolean;
  custom: boolean;
  advanced: boolean;
  qqbotProtected: boolean;
}

export interface EnvVarsSnapshot {
  vars: Record<string, EnvVarItem>;
  items: EnvVarItem[];
  categories: string[];
  total: number;
  setCount: number;
}

export interface ProviderValidateResult {
  ok: boolean;
  reachable: boolean;
  message: string;
  models: string[];
  resolved_base_url: string;
}

export interface OAuthProviderStatus {
  logged_in: boolean;
  source: string | null;
  source_label: string | null;
  expires_at: string | null;
  has_refresh_token: boolean;
  free_tier: boolean;
  account_tier: string | null;
  error?: string;
}

export interface OAuthProviderItem {
  id: string;
  name: string;
  flow: 'device_code' | 'pkce' | 'external' | string;
  cli_command: string;
  docs_url: string | null;
  disconnect_hint: string | null;
  disconnectable: boolean;
  status: OAuthProviderStatus;
}

export interface OAuthProvidersSnapshot {
  providers: OAuthProviderItem[];
}

export type OAuthStartResult =
  | {
      session_id: string;
      flow: 'pkce';
      auth_url: string;
      expires_in: number;
    }
  | {
      session_id: string;
      flow: 'device_code';
      user_code: string;
      verification_url: string;
      expires_in: number;
      poll_interval: number;
    };

export interface OAuthPollResult {
  session_id: string;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'error' | 'cancelled' | string;
  error_message: string | null;
  reason: string | null;
  model: string | null;
  expires_at: number | null;
}

export interface OAuthSubmitResult {
  ok: boolean;
  status: string;
  message: string;
}

export const settingsApi = {
  // Custom endpoints
  getCustomEndpoints: () =>
    jsonFetch<CustomEndpointsSnapshot>('/api/agent/providers/custom-endpoints'),
  upsertCustomEndpoint: (payload: CustomEndpointUpsertPayload) =>
    jsonFetch<{ ok: boolean; id?: string; endpoints: CustomEndpointItem[]; current: CustomEndpointsSnapshot['current'] }>(
      '/api/agent/providers/custom-endpoints',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  activateCustomEndpoint: (id: string) =>
    jsonFetch<{ ok: boolean; provider?: string; model?: string }>(
      `/api/agent/providers/custom-endpoints/${encodeURIComponent(id)}/activate`,
      { method: 'POST' }
    ),
  validateCustomEndpoint: (payload: CustomEndpointValidatePayload) =>
    jsonFetch<CustomEndpointValidateResult>('/api/agent/providers/custom-endpoints/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteCustomEndpoint: (id: string) =>
    jsonFetch<{ ok: boolean; endpoints: CustomEndpointItem[]; current: CustomEndpointsSnapshot['current'] }>(
      `/api/agent/providers/custom-endpoints/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  // Auxiliary & MoA
  getAuxiliaryAndMoa: () =>
    jsonFetch<AuxiliaryAndMoaSnapshot>('/api/agent/model/auxiliary'),
  updateAuxiliaryModel: (payload: {
    task: string;
    provider: string;
    model: string;
    reasoning_effort?: string | null;
    base_url?: string;
  }) =>
    jsonFetch<{ ok?: boolean }>('/api/agent/model/auxiliary', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  updateMoaConfig: (payload: MoaUpdatePayload) =>
    jsonFetch<{ ok: boolean } & MoaConfig>('/api/agent/model/moa', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Config Schema & Config
  getConfigSchema: () =>
    jsonFetch<ConfigSchemaSnapshot>('/api/agent/config/schema'),
  updateConfig: (config: Record<string, unknown>) =>
    jsonFetch<{ ok: boolean }>('/api/agent/config', {
      method: 'PUT',
      body: JSON.stringify({ config }),
    }),

  // Messaging Platforms
  getMessagingPlatforms: () =>
    jsonFetch<MessagingPlatformsSnapshot>('/api/agent/messaging/platforms'),
  updateMessagingPlatform: (
    id: string,
    payload: {
      enabled?: boolean;
      env?: Record<string, string>;
      clear_env?: string[];
      confirmPlatform?: string;
    }
  ) =>
    jsonFetch<{ ok: boolean; platform?: string; hot_served?: boolean; live?: { applied?: boolean; state?: string; detail?: string } }>(
      `/api/agent/messaging/platforms/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),
  testMessagingPlatform: (id: string) =>
    jsonFetch<PlatformTestResult>(
      `/api/agent/messaging/platforms/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    ),

  // Pairing
  getPairing: () => jsonFetch<PairingSnapshot>('/api/agent/pairing'),
  approvePairing: (payload: { platform: string; code?: string; request_id?: string }) =>
    jsonFetch<{ ok: boolean }>('/api/agent/pairing/approve', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokePairing: (payload: { platform: string; user_id: string }) =>
    jsonFetch<{ ok: boolean }>('/api/agent/pairing/revoke', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  clearPendingPairing: () =>
    jsonFetch<{ ok: boolean; cleared?: number }>('/api/agent/pairing/clear-pending', {
      method: 'POST',
    }),

  // Webhooks (gateway-safe)
  getWebhooks: () => jsonFetch<WebhooksSnapshot>('/api/agent/webhooks'),
  setWebhooksEnabled: (enabled: boolean) =>
    jsonFetch<{ ok: boolean; enabled: boolean; hot_served: boolean; needs_restart: boolean }>(
      '/api/agent/webhooks/enable',
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }
    ),
  createWebhook: (payload: {
    name: string;
    description?: string;
    events?: string[];
    prompt?: string;
    deliver?: string;
    deliver_only?: boolean;
    secret?: string;
    signature?: 'generic' | 'github' | 'gitlab' | 'linear';
  }) =>
    jsonFetch<{ ok: boolean; subscription: WebhookSubscriptionItem | null }>('/api/agent/webhooks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleWebhookEnabled: (name: string, enabled: boolean) =>
    jsonFetch<{ ok: boolean; name: string; enabled: boolean }>(
      `/api/agent/webhooks/${encodeURIComponent(name)}/enabled`,
      {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      }
    ),
  deleteWebhook: (name: string) =>
    jsonFetch<{ ok: boolean }>(`/api/agent/webhooks/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),

  // .env (strict write-only, no reveal!)
  getEnvVars: () => jsonFetch<EnvVarsSnapshot>('/api/agent/env'),
  putEnvVar: (payload: { key: string; value: string; confirmPlatform?: string }) =>
    jsonFetch<{ ok: boolean; key: string }>('/api/agent/env', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteEnvVar: (payload: { key: string; confirmPlatform?: string }) =>
    jsonFetch<{ ok: boolean; found?: boolean; key: string }>('/api/agent/env', {
      method: 'DELETE',
      body: JSON.stringify(payload),
    }),

  // Built-in Provider Credential Validation
  validateProviderCredential: (payload: { key: string; value: string; api_key?: string }) =>
    jsonFetch<ProviderValidateResult>('/api/agent/providers/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // OAuth Subscription Providers
  getOAuthProviders: () =>
    jsonFetch<OAuthProvidersSnapshot>('/api/agent/providers/oauth'),
  startOAuthLogin: (providerId: string) =>
    jsonFetch<OAuthStartResult>(`/api/agent/providers/oauth/${encodeURIComponent(providerId)}/start`, {
      method: 'POST',
    }),
  pollOAuthSession: (providerId: string, sessionId: string) =>
    jsonFetch<OAuthPollResult>(
      `/api/agent/providers/oauth/${encodeURIComponent(providerId)}/poll/${encodeURIComponent(sessionId)}`
    ),
  submitOAuthCode: (providerId: string, sessionId: string, code: string) =>
    jsonFetch<OAuthSubmitResult>(`/api/agent/providers/oauth/${encodeURIComponent(providerId)}/submit`, {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, code }),
    }),
  cancelOAuthSession: (sessionId: string) =>
    jsonFetch<{ ok: boolean; session_id?: string }>(
      `/api/agent/providers/oauth/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' }
    ),
  disconnectOAuthProvider: (providerId: string) =>
    jsonFetch<{ ok: boolean; provider?: string }>(
      `/api/agent/providers/oauth/${encodeURIComponent(providerId)}`,
      { method: 'DELETE' }
    ),
};
