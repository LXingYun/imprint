import { REDACTED_PLACEHOLDER, isQqbotTarget } from '../workbench-sanitizers.js';

export const SENSITIVE_ENV_KEY_RE = /key|token|secret|password|auth|private|cookie|cert/i;
export const HERMES_REDACTED_SENTINEL_RE = /«redacted:[^»]*»/g;

export interface SanitizedEnvEntry {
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

export interface SanitizedEnvResponse {
  vars: Record<string, SanitizedEnvEntry>;
  items: SanitizedEnvEntry[];
  categories: string[];
  total: number;
  setCount: number;
}

export interface SanitizedConfigField {
  key: string;
  type: 'boolean' | 'list' | 'number' | 'select' | 'string';
  description: string;
  category: string;
  options?: string[];
  clearable?: boolean;
  searchable?: boolean;
  value: unknown;
}

export interface SanitizedConfigCategory {
  id: string;
  primary: boolean;
  fieldCount: number;
}

export interface SanitizedConfigSchemaSnapshot {
  category_order: string[];
  categories: SanitizedConfigCategory[];
  fields: Record<string, SanitizedConfigField>;
  values: Record<string, unknown>;
  filteredCount: number;
}

export function isSensitiveEnvKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  return SENSITIVE_ENV_KEY_RE.test(key);
}

export function isRedactedSentinelValue(value: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed === REDACTED_PLACEHOLDER ||
    trimmed.startsWith('«redacted:') ||
    trimmed.includes('«redacted:')
  );
}

export function sanitizeEnvRedactedValue(isSet: boolean): string {
  // All set .env values are strictly write-only (never echo plaintext or redacted prefix/suffix fragments).
  return isSet ? REDACTED_PLACEHOLDER : '';
}

export function sanitizeEnvMap(raw: unknown): Record<string, SanitizedEnvEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, SanitizedEnvEntry> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const isSet = Boolean(rec.is_set);
    const isPassword = Boolean(rec.is_password);
    const redactedValue = sanitizeEnvRedactedValue(isSet);

    result[key] = {
      key,
      is_set: isSet,
      redacted_value: redactedValue,
      category: typeof rec.category === 'string' && rec.category ? rec.category : 'custom',
      description: typeof rec.description === 'string' ? rec.description : '',
      url: typeof rec.url === 'string' && rec.url ? rec.url : null,
      is_password: isPassword,
      provider: typeof rec.provider === 'string' ? rec.provider : '',
      provider_label: typeof rec.provider_label === 'string' ? rec.provider_label : '',
      channel_managed: Boolean(rec.channel_managed),
      custom: Boolean(rec.custom),
      advanced: Boolean(rec.advanced),
      qqbotProtected: isQqbotTarget(key),
    };
  }
  return result;
}

export function buildEnvResponse(raw: unknown): SanitizedEnvResponse {
  const vars = sanitizeEnvMap(raw);
  const items = Object.values(vars).sort((a, b) => {
    if (a.is_set !== b.is_set) return a.is_set ? -1 : 1;
    return a.key.localeCompare(b.key);
  });
  const categorySet = new Set<string>();
  let setCount = 0;
  for (const item of items) {
    categorySet.add(item.category);
    if (item.is_set) setCount += 1;
  }
  const preferredOrder = ['provider', 'messaging', 'tool', 'skill', 'setting', 'custom'];
  const categories = [
    ...preferredOrder.filter((c) => categorySet.has(c)),
    ...[...categorySet].filter((c) => !preferredOrder.includes(c)).sort(),
  ];
  return {
    vars,
    items,
    categories,
    total: items.length,
    setCount,
  };
}

// ===== Config Secret Filtering (15+ Categories) =====

const SENSITIVE_SEGMENT_RE =
  /(?:^|[_-])(api_?key|secret|secrets|password|passwd|password_hash|password_store|private_?key|credentials?|vault|basic_auth|session_token_auth|drain_auth|auth|cookie|cookies|cert_key|tls_key|ssl_key|signing_key|encryption_key|master_key|access_key|secret_key|redact_secrets)(?:$|[_-])|api_?key|secret|password|passwd|private_?key|credential/i;

const AUTH_TOKENS_PLURAL_RE =
  /(?:^|[_-])(auth|api|access|bot|session|bearer|refresh|oauth|client|app|user|webhook|gateway|service|personal|signing|secret|private)_tokens(?:$|[_-])/i;

const BENIGN_LLM_TOKEN_SEGMENT_RE =
  /(?:^|[_-])(tokens|spinner_token_flow|show_token_analytics|token_flow|token_analytics|token_budget|token_limit|token_count|token_usage|token_window|token_threshold|token_ratio|token_estimate|token_cap)(?:$|[_-])/i;

const SENSITIVE_CATEGORIES = new Set(['secrets', 'vault', 'auth']);
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSensitiveSegment(segment: string): boolean {
  const lower = segment.trim().toLowerCase();
  if (!lower) return false;
  if (SENSITIVE_SEGMENT_RE.test(lower)) return true;
  if (lower.includes('token')) {
    if (AUTH_TOKENS_PLURAL_RE.test(lower)) return true;
    if (BENIGN_LLM_TOKEN_SEGMENT_RE.test(lower)) return false;
    return true;
  }
  return false;
}

export function isSensitiveConfigPath(dotPath: string): boolean {
  if (typeof dotPath !== 'string' || !dotPath.trim()) return false;
  const segments = dotPath.split('.').filter(Boolean);
  for (const seg of segments) {
    if (isSensitiveSegment(seg)) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function hasDangerousPrototypeKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousPrototypeKey(item));
  }
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (PROTOTYPE_KEYS.has(key)) return true;
    if (hasDangerousPrototypeKey(value[key])) return true;
  }
  return false;
}

export function findSensitiveConfigPaths(value: unknown, prefix = ''): string[] {
  const found: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      const nextPrefix = prefix ? `${prefix}.${idx}` : String(idx);
      found.push(...findSensitiveConfigPaths(item, nextPrefix));
    });
    return found;
  }
  if (!isPlainObject(value)) return found;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isSensitiveConfigPath(path)) {
      found.push(path);
      continue;
    }
    found.push(...findSensitiveConfigPaths(child, path));
  }
  return found;
}

export function sanitizeConfigSnapshot(raw: unknown): Record<string, unknown> {
  const walk = (value: unknown, prefix: string): unknown => {
    if (typeof value === 'string') {
      if (value.includes('«redacted:')) {
        return REDACTED_PLACEHOLDER;
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, idx) => walk(item, prefix ? `${prefix}.${idx}` : String(idx)));
    }
    if (!isPlainObject(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (PROTOTYPE_KEYS.has(key) || key.startsWith('_')) continue;
      const childPath = prefix ? `${prefix}.${key}` : key;
      if (isSensitiveConfigPath(childPath)) continue;
      out[key] = walk(child, childPath);
    }
    return out;
  };

  if (!isPlainObject(raw)) return {};
  return walk(raw, '') as Record<string, unknown>;
}

function getNestedValue(obj: Record<string, unknown>, dotPath: string): unknown {
  if (Object.prototype.hasOwnProperty.call(obj, dotPath)) {
    return obj[dotPath];
  }
  const parts = dotPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

function normalizeFieldType(rawType: unknown): SanitizedConfigField['type'] {
  if (rawType === 'boolean' || rawType === 'list' || rawType === 'number' || rawType === 'select') {
    return rawType;
  }
  return 'string';
}

export function sanitizeConfigSchemaAndValues(
  schemaRaw: unknown,
  configRaw: unknown
): SanitizedConfigSchemaSnapshot {
  const schemaObj = isPlainObject(schemaRaw) ? schemaRaw : {};
  const values = sanitizeConfigSnapshot(configRaw);
  const rawOrder = Array.isArray(schemaObj.category_order)
    ? schemaObj.category_order.filter((c): c is string => typeof c === 'string' && !SENSITIVE_CATEGORIES.has(c.toLowerCase()))
    : [];
  const rawFields = isPlainObject(schemaObj.fields) ? schemaObj.fields : {};

  const fields: Record<string, SanitizedConfigField> = {};
  const categoryCounts = new Map<string, number>();
  let filteredCount = 0;

  for (const [key, metaRaw] of Object.entries(rawFields)) {
    if (!isPlainObject(metaRaw)) continue;
    const category = typeof metaRaw.category === 'string' && metaRaw.category ? metaRaw.category : 'general';
    if (SENSITIVE_CATEGORIES.has(category.toLowerCase()) || isSensitiveConfigPath(key)) {
      filteredCount += 1;
      continue;
    }
    const field: SanitizedConfigField = {
      key,
      type: normalizeFieldType(metaRaw.type),
      description: typeof metaRaw.description === 'string' ? metaRaw.description : '',
      category,
      value: getNestedValue(values, key),
    };
    if (Array.isArray(metaRaw.options)) {
      field.options = metaRaw.options.map((opt) => String(opt));
    }
    if (typeof metaRaw.clearable === 'boolean') {
      field.clearable = metaRaw.clearable;
    }
    if (typeof metaRaw.searchable === 'boolean') {
      field.searchable = metaRaw.searchable;
    }
    fields[key] = field;
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }

  const primarySet = new Set(rawOrder);
  const categories: SanitizedConfigCategory[] = [];
  for (const cat of rawOrder) {
    categories.push({ id: cat, primary: true, fieldCount: categoryCounts.get(cat) ?? 0 });
  }
  const extraCats = [...categoryCounts.keys()]
    .filter((cat) => !primarySet.has(cat))
    .sort((a, b) => a.localeCompare(b));
  for (const cat of extraCats) {
    categories.push({ id: cat, primary: false, fieldCount: categoryCounts.get(cat) ?? 0 });
  }

  return {
    category_order: rawOrder,
    categories,
    fields,
    values,
    filteredCount,
  };
}

// ===== Custom Endpoints, Auxiliary Models & MoA =====

export interface SanitizedCustomEndpoint {
  id: string;
  name: string;
  base_url: string;
  model: string;
  models: string[];
  api_mode: string;
  context_length: number | null;
  discover_models: boolean;
  hasApiKey: boolean;
  active: boolean;
  source: string;
}

export interface SanitizedCustomEndpointsSnapshot {
  endpoints: SanitizedCustomEndpoint[];
  current: {
    provider: string;
    model: string;
    base_url: string;
  } | null;
}

export interface SanitizedAuxiliaryTask {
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
  effective?: Record<string, unknown>;
}

export interface SanitizedMoaModelSlot {
  provider: string;
  model: string;
  reasoning_effort?: string | null;
  enabled: boolean;
}

export interface SanitizedMoaPreset {
  enabled: boolean;
  reference_models: SanitizedMoaModelSlot[];
  aggregator: { provider: string; model: string; reasoning_effort?: string | null } | null;
  reference_temperature: number | null;
  aggregator_temperature: number | null;
  reference_timeout: number | null;
  degraded_reference_policy: string;
  fanout: string;
}

export interface SanitizedMoaConfig extends SanitizedMoaPreset {
  default_preset: string;
  active_preset: string;
  presets: Record<string, SanitizedMoaPreset>;
  privacy_filter: string;
}

export interface SanitizedAuxiliaryAndMoaSnapshot {
  main: { provider: string; model: string };
  tasks: SanitizedAuxiliaryTask[];
  moa: SanitizedMoaConfig;
}

function sanitizeSingleCustomEndpoint(raw: unknown): SanitizedCustomEndpoint | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : id;
  const baseUrl = typeof raw.base_url === 'string' ? raw.base_url : '';
  const model = typeof raw.model === 'string' ? raw.model : '';
  const models = Array.isArray(raw.models)
    ? raw.models.filter((m): m is string => typeof m === 'string' && m.length > 0)
    : [];
  const contextLength =
    typeof raw.context_length === 'number' && Number.isFinite(raw.context_length)
      ? raw.context_length
      : null;

  return {
    id,
    name,
    base_url: baseUrl,
    model,
    models,
    api_mode: typeof raw.api_mode === 'string' ? raw.api_mode : '',
    context_length: contextLength,
    discover_models: raw.discover_models !== false,
    hasApiKey: Boolean(raw.has_api_key ?? raw.hasApiKey),
    active: Boolean(raw.is_current ?? raw.active),
    source: typeof raw.source === 'string' ? raw.source : '',
  };
}

export function sanitizeCustomEndpointsSnapshot(raw: unknown): SanitizedCustomEndpointsSnapshot {
  const obj = isPlainObject(raw) ? raw : {};
  const rawList = Array.isArray(obj.endpoints) ? obj.endpoints : [];
  const endpoints = rawList
    .map((item) => sanitizeSingleCustomEndpoint(item))
    .filter((item): item is SanitizedCustomEndpoint => item !== null);

  let current: SanitizedCustomEndpointsSnapshot['current'] = null;
  if (isPlainObject(obj.current)) {
    current = {
      provider: typeof obj.current.provider === 'string' ? obj.current.provider : '',
      model: typeof obj.current.model === 'string' ? obj.current.model : '',
      base_url: typeof obj.current.base_url === 'string' ? obj.current.base_url : '',
    };
  }

  return { endpoints, current };
}

export function sanitizeCustomEndpointMutationResult(raw: unknown): Record<string, unknown> {
  const obj = isPlainObject(raw) ? raw : {};
  const snap = sanitizeCustomEndpointsSnapshot(obj);
  const result: Record<string, unknown> = {
    ok: obj.ok !== false,
    endpoints: snap.endpoints,
    current: snap.current,
  };
  if (typeof obj.id === 'string') {
    result.id = obj.id;
  }
  return result;
}

export function sanitizeEndpointValidationResult(raw: unknown): Record<string, unknown> {
  const obj = isPlainObject(raw) ? raw : {};
  return {
    ok: Boolean(obj.ok),
    reachable: Boolean(obj.reachable),
    message: typeof obj.message === 'string' ? obj.message : '',
    models: Array.isArray(obj.models)
      ? obj.models.filter((m): m is string => typeof m === 'string')
      : [],
    transport_checked: typeof obj.transport_checked === 'string' ? obj.transport_checked : '',
    resolved_base_url: typeof obj.resolved_base_url === 'string' ? obj.resolved_base_url : '',
  };
}

function sanitizeMoaSlot(raw: unknown): SanitizedMoaModelSlot | null {
  if (!isPlainObject(raw)) return null;
  return {
    provider: typeof raw.provider === 'string' ? raw.provider : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    reasoning_effort: typeof raw.reasoning_effort === 'string' ? raw.reasoning_effort : null,
    enabled: raw.enabled !== false,
  };
}

function sanitizeMoaPreset(raw: unknown): SanitizedMoaPreset {
  const obj = isPlainObject(raw) ? raw : {};
  const refModels = Array.isArray(obj.reference_models)
    ? obj.reference_models
        .map((s) => sanitizeMoaSlot(s))
        .filter((s): s is SanitizedMoaModelSlot => s !== null)
    : [];
  const agg = isPlainObject(obj.aggregator)
    ? {
        provider: typeof obj.aggregator.provider === 'string' ? obj.aggregator.provider : '',
        model: typeof obj.aggregator.model === 'string' ? obj.aggregator.model : '',
        reasoning_effort:
          typeof obj.aggregator.reasoning_effort === 'string' ? obj.aggregator.reasoning_effort : null,
      }
    : null;

  return {
    enabled: Boolean(obj.enabled),
    reference_models: refModels,
    aggregator: agg,
    reference_temperature:
      typeof obj.reference_temperature === 'number' && Number.isFinite(obj.reference_temperature)
        ? obj.reference_temperature
        : null,
    aggregator_temperature:
      typeof obj.aggregator_temperature === 'number' && Number.isFinite(obj.aggregator_temperature)
        ? obj.aggregator_temperature
        : null,
    reference_timeout:
      typeof obj.reference_timeout === 'number' && Number.isFinite(obj.reference_timeout)
        ? obj.reference_timeout
        : null,
    degraded_reference_policy:
      typeof obj.degraded_reference_policy === 'string' && obj.degraded_reference_policy
        ? obj.degraded_reference_policy
        : 'loud',
    fanout: typeof obj.fanout === 'string' && obj.fanout ? obj.fanout : 'user_turn',
  };
}

export function sanitizeMoaConfig(raw: unknown): SanitizedMoaConfig {
  const obj = isPlainObject(raw) ? raw : {};
  const base = sanitizeMoaPreset(obj);
  const presets: Record<string, SanitizedMoaPreset> = {};
  if (isPlainObject(obj.presets)) {
    for (const [presetName, presetVal] of Object.entries(obj.presets)) {
      if (!presetName || PROTOTYPE_KEYS.has(presetName)) continue;
      presets[presetName] = sanitizeMoaPreset(presetVal);
    }
  }
  return {
    ...base,
    default_preset: typeof obj.default_preset === 'string' ? obj.default_preset : 'default',
    active_preset: typeof obj.active_preset === 'string' ? obj.active_preset : '',
    presets,
    privacy_filter: typeof obj.privacy_filter === 'string' ? obj.privacy_filter : '',
  };
}

export function sanitizeAuxiliaryAndMoaSnapshot(
  auxRaw: unknown,
  moaRaw: unknown
): SanitizedAuxiliaryAndMoaSnapshot {
  const auxObj = isPlainObject(auxRaw) ? auxRaw : {};
  const mainObj = isPlainObject(auxObj.main) ? auxObj.main : {};
  const rawTasks = Array.isArray(auxObj.tasks) ? auxObj.tasks : [];

  const tasks: SanitizedAuxiliaryTask[] = [];
  for (const item of rawTasks) {
    if (!isPlainObject(item)) continue;
    const task: SanitizedAuxiliaryTask = {
      task: typeof item.task === 'string' ? item.task : '',
      provider: typeof item.provider === 'string' ? item.provider : 'auto',
      model: typeof item.model === 'string' ? item.model : '',
      base_url: typeof item.base_url === 'string' ? item.base_url : '',
      reasoning_effort: typeof item.reasoning_effort === 'string' ? item.reasoning_effort : null,
      local_endpoint: Boolean(item.local_endpoint),
    };
    if (typeof item.label === 'string' && item.label) task.label = item.label;
    if (typeof item.hint === 'string' && item.hint) task.hint = item.hint;
    if (typeof item.plugin === 'string' && item.plugin) task.plugin = item.plugin;
    if (typeof item.inherit_from === 'string' && item.inherit_from) task.inherit_from = item.inherit_from;
    if (isPlainObject(item.effective)) {
      task.effective = sanitizeConfigSnapshot(item.effective);
    }
    if (task.task) tasks.push(task);
  }

  return {
    main: {
      provider: typeof mainObj.provider === 'string' ? mainObj.provider : '',
      model: typeof mainObj.model === 'string' ? mainObj.model : '',
    },
    tasks,
    moa: sanitizeMoaConfig(moaRaw),
  };
}

// ===== Messaging Platforms, Pairing & Webhooks =====

const CRITICAL_MESSAGING_PLATFORMS = new Set(['qqbot', 'telegram', 'discord', 'whatsapp', 'slack']);

export interface SanitizedPlatformEnvVar {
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

export interface SanitizedMessagingPlatform {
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
  env_vars: SanitizedPlatformEnvVar[];
}

export interface SanitizedAvailablePlatform {
  name: string;
  title: string;
  badge: string;
  summary: string;
}

export interface SanitizedMessagingPlatformsSnapshot {
  degraded: boolean;
  error?: string;
  detail?: string;
  platforms: SanitizedMessagingPlatform[];
  available: SanitizedAvailablePlatform[];
}

export interface SanitizedPairingPendingItem {
  platform: string;
  code: string;
  request_id: string;
  user_id: string;
  user_name: string;
  created_at: string | null;
  expires_at: string | null;
}

export interface SanitizedPairingApprovedItem {
  platform: string;
  user_id: string;
  user_name: string;
  approved_at: string | null;
}

export interface SanitizedPairingSnapshot {
  pending: SanitizedPairingPendingItem[];
  approved: SanitizedPairingApprovedItem[];
}

export interface SanitizedWebhookSubscription {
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
  signature: string;
  secret_set: boolean;
  enabled: boolean;
}

export interface SanitizedWebhooksSnapshot {
  enabled: boolean;
  base_url: string;
  subscriptions: SanitizedWebhookSubscription[];
}

function sanitizePlatformEnvVar(raw: unknown): SanitizedPlatformEnvVar | null {
  if (!isPlainObject(raw)) return null;
  const key = typeof raw.key === 'string' ? raw.key : '';
  if (!key) return null;
  const isSet = Boolean(raw.is_set);
  const isPassword = Boolean(raw.is_password);
  return {
    key,
    required: Boolean(raw.required),
    is_set: isSet,
    redacted_value: sanitizeEnvRedactedValue(isSet),
    value: null,
    description: typeof raw.description === 'string' ? raw.description : '',
    prompt: typeof raw.prompt === 'string' ? raw.prompt : key,
    help: typeof raw.help === 'string' ? raw.help : '',
    url: typeof raw.url === 'string' && raw.url ? raw.url : null,
    is_password: isPassword || isSensitiveEnvKey(key),
    is_list: Boolean(raw.is_list),
    advanced: Boolean(raw.advanced),
  };
}

export function sanitizeMessagingPlatformsSnapshot(raw: unknown): SanitizedMessagingPlatformsSnapshot {
  const obj = isPlainObject(raw) ? raw : {};
  const rawPlatforms = Array.isArray(obj.platforms) ? obj.platforms : [];
  const rawAvailable = Array.isArray(obj.available) ? obj.available : [];

  const platforms: SanitizedMessagingPlatform[] = [];
  for (const item of rawPlatforms) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id : '';
    if (!id) continue;
    const rawHome = isPlainObject(item.home_channel) ? item.home_channel : null;
    const homeChannel = rawHome
      ? {
          platform: typeof rawHome.platform === 'string' ? rawHome.platform : id,
          name: typeof rawHome.name === 'string' ? rawHome.name : 'Home',
          configured: Boolean(rawHome.chat_id),
        }
      : null;

    const envVars = Array.isArray(item.env_vars)
      ? item.env_vars
          .map((ev) => sanitizePlatformEnvVar(ev))
          .filter((ev): ev is SanitizedPlatformEnvVar => ev !== null)
      : [];

    platforms.push({
      id,
      name: typeof item.name === 'string' && item.name ? item.name : id,
      description: typeof item.description === 'string' ? item.description : '',
      docs_url: typeof item.docs_url === 'string' && item.docs_url ? item.docs_url : null,
      enabled: Boolean(item.enabled),
      configured: Boolean(item.configured),
      gateway_running: Boolean(item.gateway_running),
      state: typeof item.state === 'string' && item.state ? item.state : 'unknown',
      error_code: typeof item.error_code === 'string' && item.error_code ? item.error_code : null,
      error_message:
        typeof item.error_message === 'string' && item.error_message ? item.error_message : null,
      updated_at: typeof item.updated_at === 'string' && item.updated_at ? item.updated_at : null,
      home_channel: homeChannel,
      ingress_url:
        typeof item.ingress_url === 'string' && item.ingress_url ? item.ingress_url : null,
      disabled_by_relay: Boolean(item.disabled_by_relay),
      relay_exclusive: Boolean(item.relay_exclusive),
      relay_fronted: Boolean(item.relay_fronted),
      critical: isQqbotTarget(id) || CRITICAL_MESSAGING_PLATFORMS.has(id.toLowerCase()),
      env_vars: envVars,
    });
  }

  const available: SanitizedAvailablePlatform[] = [];
  for (const item of rawAvailable) {
    if (!isPlainObject(item)) continue;
    const name = typeof item.name === 'string' ? item.name : '';
    if (!name) continue;
    available.push({
      name,
      title: typeof item.title === 'string' && item.title ? item.title : name,
      badge: typeof item.badge === 'string' ? item.badge : '',
      summary: typeof item.summary === 'string' ? item.summary : '',
    });
  }

  return {
    degraded: false,
    platforms,
    available,
  };
}

export function sanitizePairingSnapshot(raw: unknown): SanitizedPairingSnapshot {
  const obj = isPlainObject(raw) ? raw : {};
  const rawPending = Array.isArray(obj.pending) ? obj.pending : [];
  const rawApproved = Array.isArray(obj.approved) ? obj.approved : [];

  const pending: SanitizedPairingPendingItem[] = rawPending
    .filter((item): item is Record<string, unknown> => isPlainObject(item))
    .map((item) => ({
      platform: typeof item.platform === 'string' ? item.platform : '',
      code: typeof item.code === 'string' ? item.code : '',
      request_id: typeof item.request_id === 'string' ? item.request_id : '',
      user_id: typeof item.user_id === 'string' ? item.user_id : '',
      user_name: typeof item.user_name === 'string' ? item.user_name : '',
      created_at: typeof item.created_at === 'string' ? item.created_at : null,
      expires_at: typeof item.expires_at === 'string' ? item.expires_at : null,
    }));

  const approved: SanitizedPairingApprovedItem[] = rawApproved
    .filter((item): item is Record<string, unknown> => isPlainObject(item))
    .map((item) => ({
      platform: typeof item.platform === 'string' ? item.platform : '',
      user_id: typeof item.user_id === 'string' ? item.user_id : '',
      user_name: typeof item.user_name === 'string' ? item.user_name : '',
      approved_at: typeof item.approved_at === 'string' ? item.approved_at : null,
    }));

  return { pending, approved };
}

export function sanitizeWebhookSubscription(raw: unknown): SanitizedWebhookSubscription | null {
  if (!isPlainObject(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!name) return null;
  return {
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    events: Array.isArray(raw.events)
      ? raw.events.filter((e): e is string => typeof e === 'string')
      : [],
    deliver: typeof raw.deliver === 'string' ? raw.deliver : 'log',
    deliver_only: Boolean(raw.deliver_only),
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    script: typeof raw.script === 'string' ? raw.script : '',
    skills: Array.isArray(raw.skills)
      ? raw.skills.filter((s): s is string => typeof s === 'string')
      : [],
    created_at: typeof raw.created_at === 'string' ? raw.created_at : null,
    url: typeof raw.url === 'string' ? raw.url : '',
    signature: typeof raw.signature === 'string' ? raw.signature : 'generic',
    secret_set: Boolean(raw.secret_set || raw.secret),
    enabled: raw.enabled !== false,
  };
}

export function sanitizeWebhooksSnapshot(raw: unknown): SanitizedWebhooksSnapshot {
  const obj = isPlainObject(raw) ? raw : {};
  const rawSubs = Array.isArray(obj.subscriptions) ? obj.subscriptions : [];
  const subscriptions = rawSubs
    .map((s) => sanitizeWebhookSubscription(s))
    .filter((s): s is SanitizedWebhookSubscription => s !== null);

  return {
    enabled: Boolean(obj.enabled),
    base_url: typeof obj.base_url === 'string' ? obj.base_url : '',
    subscriptions,
  };
}

// ===== Built-in Provider Credential Validation & OAuth Providers =====

const HOST_HOME_PREFIX_RE = /^\/(?:home|Users)\/[^/]+(?=\/|$)/;

function maskHostHomePath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw.replace(HOST_HOME_PREFIX_RE, '~');
}

export interface SanitizedProviderValidateResult {
  ok: boolean;
  reachable: boolean;
  message: string;
  models: string[];
  resolved_base_url: string;
}

export function sanitizeProviderValidateResult(raw: unknown): SanitizedProviderValidateResult {
  const obj = isPlainObject(raw) ? raw : {};
  const rawMessage = typeof obj.message === 'string' ? obj.message : '';
  const safeMessage = rawMessage.replace(HERMES_REDACTED_SENTINEL_RE, REDACTED_PLACEHOLDER);
  const models = Array.isArray(obj.models)
    ? obj.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).slice(0, 200)
    : [];
  return {
    ok: Boolean(obj.ok),
    reachable: Boolean(obj.reachable),
    message: safeMessage,
    models,
    resolved_base_url: typeof obj.resolved_base_url === 'string' ? obj.resolved_base_url : '',
  };
}

export interface SanitizedOAuthProviderStatus {
  logged_in: boolean;
  source: string | null;
  source_label: string | null;
  expires_at: string | null;
  has_refresh_token: boolean;
  free_tier: boolean;
  account_tier: string | null;
  error?: string;
}

export interface SanitizedOAuthProvider {
  id: string;
  name: string;
  flow: 'device_code' | 'pkce' | 'external' | string;
  cli_command: string;
  docs_url: string | null;
  disconnect_hint: string | null;
  disconnectable: boolean;
  status: SanitizedOAuthProviderStatus;
}

export interface SanitizedOAuthProvidersSnapshot {
  providers: SanitizedOAuthProvider[];
}

export function sanitizeOAuthProvidersSnapshot(raw: unknown): SanitizedOAuthProvidersSnapshot {
  const obj = isPlainObject(raw) ? raw : {};
  const list = Array.isArray(obj.providers) ? obj.providers : [];
  const providers: SanitizedOAuthProvider[] = [];

  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    const st = isPlainObject(item.status) ? item.status : {};
    const status: SanitizedOAuthProviderStatus = {
      logged_in: Boolean(st.logged_in),
      source: typeof st.source === 'string' && st.source ? st.source : null,
      source_label: maskHostHomePath(st.source_label),
      expires_at: typeof st.expires_at === 'string' && st.expires_at ? st.expires_at : null,
      has_refresh_token: Boolean(st.has_refresh_token),
      free_tier: Boolean(st.free_tier),
      account_tier: typeof st.account_tier === 'string' && st.account_tier ? st.account_tier : null,
    };
    if (typeof st.error === 'string' && st.error) {
      status.error = st.error.replace(HERMES_REDACTED_SENTINEL_RE, REDACTED_PLACEHOLDER);
    }
    providers.push({
      id,
      name: typeof item.name === 'string' && item.name ? item.name : id,
      flow: typeof item.flow === 'string' && item.flow ? item.flow : 'external',
      cli_command: typeof item.cli_command === 'string' ? item.cli_command : '',
      docs_url: typeof item.docs_url === 'string' && /^https?:\/\//i.test(item.docs_url) ? item.docs_url : null,
      disconnect_hint: typeof item.disconnect_hint === 'string' && item.disconnect_hint ? item.disconnect_hint : null,
      disconnectable: Boolean(item.disconnectable),
      status,
    });
  }

  return { providers };
}

export type SanitizedOAuthStartResult =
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

export function sanitizeOAuthStartResult(raw: unknown): SanitizedOAuthStartResult {
  const obj = isPlainObject(raw) ? raw : {};
  const session_id = typeof obj.session_id === 'string' ? obj.session_id : '';
  const expires_in = typeof obj.expires_in === 'number' && Number.isFinite(obj.expires_in) ? obj.expires_in : 600;
  if (obj.flow === 'pkce') {
    return {
      session_id,
      flow: 'pkce',
      auth_url: typeof obj.auth_url === 'string' ? obj.auth_url : '',
      expires_in,
    };
  }
  const verificationUrl =
    (typeof obj.verification_url === 'string' && obj.verification_url) ||
    (typeof obj.verification_uri_complete === 'string' && obj.verification_uri_complete) ||
    (typeof obj.verification_uri === 'string' && obj.verification_uri) ||
    '';
  const pollInterval =
    typeof obj.poll_interval === 'number' && Number.isFinite(obj.poll_interval)
      ? Math.max(2, Math.min(30, obj.poll_interval))
      : typeof obj.interval === 'number' && Number.isFinite(obj.interval)
        ? Math.max(2, Math.min(30, obj.interval))
        : 3;
  return {
    session_id,
    flow: 'device_code',
    user_code: typeof obj.user_code === 'string' ? obj.user_code : '',
    verification_url: verificationUrl,
    expires_in,
    poll_interval: pollInterval,
  };
}

export interface SanitizedOAuthPollResult {
  session_id: string;
  status: string;
  error_message: string | null;
  reason: string | null;
  model: string | null;
  expires_at: number | null;
}

export function sanitizeOAuthPollResult(raw: unknown): SanitizedOAuthPollResult {
  const obj = isPlainObject(raw) ? raw : {};
  const errMsg = typeof obj.error_message === 'string' && obj.error_message
    ? obj.error_message.replace(HERMES_REDACTED_SENTINEL_RE, REDACTED_PLACEHOLDER)
    : null;
  return {
    session_id: typeof obj.session_id === 'string' ? obj.session_id : '',
    status: typeof obj.status === 'string' ? obj.status : 'error',
    error_message: errMsg,
    reason: typeof obj.reason === 'string' && obj.reason ? obj.reason : null,
    model: typeof obj.model === 'string' && obj.model ? obj.model : null,
    expires_at: typeof obj.expires_at === 'number' && Number.isFinite(obj.expires_at) ? obj.expires_at : null,
  };
}

export interface SanitizedOAuthSubmitResult {
  ok: boolean;
  status: string;
  message: string;
}

export function sanitizeOAuthSubmitResult(raw: unknown): SanitizedOAuthSubmitResult {
  const obj = isPlainObject(raw) ? raw : {};
  const msg = typeof obj.message === 'string' ? obj.message.replace(HERMES_REDACTED_SENTINEL_RE, REDACTED_PLACEHOLDER) : '';
  return {
    ok: Boolean(obj.ok),
    status: typeof obj.status === 'string' ? obj.status : obj.ok ? 'approved' : 'error',
    message: msg,
  };
}
