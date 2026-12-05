import { useCallback, useEffect, useMemo, useState, type FC } from 'react';
import { api } from '../../../api/client';
import {
  settingsApi,
  type AuxiliaryAndMoaSnapshot,
  type AuxiliaryTaskItem,
  type ConfigSchemaField,
  type ConfigSchemaSnapshot,
  type CustomEndpointItem,
  type CustomEndpointValidateResult,
  type EnvVarItem,
  type EnvVarsSnapshot,
  type MessagingPlatformItem,
  type MessagingPlatformsSnapshot,
  type MoaConfig,
  type MoaModelSlot,
  type MoaPresetConfig,
  type MoaPresetUpdatePayload,
  type MoaUpdatePayload,
  type PairingSnapshot,
  type PlatformTestResult,
  type WebhooksSnapshot,
} from '../../../api/workbench-settings';
import type { AgentModelSnapshot, ReasoningEffort } from '../../../types';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  KeyIcon,
  LockIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  SparkleIcon,
  TrashIcon,
  WarningIcon,
} from '../../Icons';
import { QqbotGuardModal } from './QqbotGuardModal';
import { QQBOT_CONFIRM_WORD, isQqbotEntity, isQqbotEnvKey } from './qqbot-guard';
import { ProvidersSection } from './ProvidersSection';
import type { WorkbenchWorkspaceProps } from './types';

type SettingsSubTab = 'models' | 'config' | 'channels' | 'env';

const SUBTABS: ReadonlyArray<{ id: SettingsSubTab; label: string }> = [
  { id: 'models', label: '模型与厂商' },
  { id: 'config', label: '核心与 15 类配置' },
  { id: 'channels', label: '通道 · 配对 · Webhook' },
  { id: 'env', label: '.env 密钥' },
];

const REASONING_OPTIONS: ReadonlyArray<{ value: ReasoningEffort; label: string }> = [
  { value: 'none', label: '关闭 (none)' },
  { value: 'low', label: '低 (low)' },
  { value: 'medium', label: '中 (medium)' },
  { value: 'high', label: '高 (high)' },
  { value: 'xhigh', label: '极高 (xhigh)' },
];

const API_MODE_OPTIONS: ReadonlyArray<{ value: '' | 'chat_completions' | 'codex_responses' | 'anthropic_messages'; label: string }> = [
  { value: '', label: '自动探测 (auto)' },
  { value: 'chat_completions', label: 'OpenAI Chat Completions' },
  { value: 'codex_responses', label: 'OpenAI Responses API' },
  { value: 'anthropic_messages', label: 'Anthropic Messages' },
];

const AUX_TASK_LABELS: Record<string, { label: string; hint: string }> = {
  vision: { label: '视觉理解', hint: '图片识别与多模态解析' },
  compression: { label: '上下文压缩', hint: '长对话历史摘要与压缩' },
  approval: { label: '安全审批', hint: '高危命令风险评估' },
  mcp: { label: 'MCP 工具辅助', hint: 'MCP 调用辅助推理' },
  title_generation: { label: '会话标题生成', hint: '自动归纳对话标题' },
  review: { label: '代码审查', hint: '变更审阅与质量把关' },
  voice_chat: { label: '语音对话', hint: '语音交互推理模型' },
  triage_specifier: { label: '需求分流', hint: '任务拆解与规格整理' },
  kanban_decomposer: { label: '任务拆解', hint: '复杂工单子任务分解' },
  profile_describer: { label: '分身摘要', hint: 'Profile 能力描述生成' },
  curator: { label: '记忆整理器', hint: '长期记忆提炼与去重' },
};

const CATEGORY_LABELS: Record<string, string> = {
  general: '常规通用',
  agent: '智能体核心',
  terminal: '终端执行',
  display: '界面与显示',
  delegation: '子任务委派',
  memory: '长期记忆',
  compression: '上下文压缩',
  security: '安全与审批',
  browser: '浏览器自动化',
  voice: '语音交互',
  tts: '语音合成 (TTS)',
  stt: '语音识别 (STT)',
  logging: '日志记录',
  discord: 'Discord 通道',
  auxiliary: '辅助模型',
  web: '网页检索',
  gateway: '网关服务',
  curator: '记忆整理',
  moa: 'MOA 聚合',
  sessions: '会话管理',
  tools: '工具策略',
  streaming: '流式输出',
  slack: 'Slack 通道',
  mattermost: 'Mattermost',
  matrix: 'Matrix 通道',
  proxy: '网络代理',
  lsp: '代码语言服务',
  monitoring: '监控观测',
  worktrees: 'Git 工作树',
  tool_output: '工具输出',
  tool_loop_guardrails: '循环护栏',
  database: '数据库',
  attachments: '附件处理',
  openrouter: 'OpenRouter',
  bedrock: 'Bedrock',
  webapp: 'Web 应用',
  vision: '视觉能力',
  wake_word: '唤醒词',
  loops: '循环任务',
  model_catalog: '模型目录',
  dashboard: '控制台',
  custom: '自定义',
};

const ENV_CATEGORY_LABELS: Record<string, string> = {
  provider: '模型供应商',
  messaging: '消息通道',
  tool: '工具集成',
  skill: '技能扩展',
  setting: '运行设置',
  custom: '自定义变量',
};

interface CoreConfigSpec {
  key: string;
  label: string;
  hint: string;
}

const CORE_CONFIG_CANDIDATES: readonly CoreConfigSpec[] = [
  { key: 'agent.max_turns', label: '最大对话轮次', hint: '单次回复最多连续调用工具的轮数' },
  { key: 'compression.threshold', label: '自动压缩触发比例', hint: '上下文占用达到该比例时触发摘要压缩' },
  { key: 'compression.threshold_tokens', label: '自动压缩 Token 阈值', hint: '达到指定 Token 数后执行上下文压缩' },
  { key: 'approvals.mode', label: '高危命令审批模式', hint: '终端执行危险命令时的审批策略' },
  { key: 'security.approval_mode', label: '安全审批模式', hint: '高危命令执行前的确认机制' },
  { key: 'terminal.timeout', label: '终端命令超时 (秒)', hint: '单条 Shell 命令最长允许运行时间' },
  { key: 'browser.inactivity_timeout', label: '浏览器空闲超时 (秒)', hint: '无操作后自动关闭浏览器会话' },
  { key: 'memory.memory_enabled', label: '长期记忆开关', hint: '启用持久化 MEMORY 长期记忆读写' },
  { key: 'memory.user_profile_enabled', label: '用户画像开关', hint: '启用 USER 画像偏好记录' },
  { key: 'model_context_length', label: '上下文长度上限', hint: '手动覆写上下文窗口 Token 数 (0 为自动)' },
  { key: 'agent.service_tier', label: '模型服务等级', hint: 'API 调度优先级与响应档位' },
  { key: 'display.spinner_token_flow', label: 'Token 流式指示', hint: '在运行状态指示器中展示 Token 流速' },
  { key: 'delegation.max_iterations', label: '子任务最大轮次', hint: '委派子智能体的单次最大迭代步数' },
  { key: 'session.terminal_continue', label: '终端上下文续接', hint: '重启后自动续接最近终端会话' },
  { key: 'logging.level', label: '系统日志级别', hint: '运行日志输出详略程度' },
];

const ENV_KEY_CLIENT_RE = /^[A-Z][A-Z0-9_]{1,127}$/;
const WEBHOOK_NAME_CLIENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface QqbotGuardRequest {
  title: string;
  description: string;
  targetLabel?: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
}

function normalizeSubTab(raw?: string): SettingsSubTab {
  if (raw === 'models' || raw === 'config' || raw === 'channels' || raw === 'env') {
    return raw;
  }
  return 'models';
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }
  if ((a === undefined || a === null || a === '') && (b === undefined || b === null || b === '')) {
    return true;
  }
  return false;
}

function buildNestedConfigPatch(dirtyEntries: Array<[string, unknown]>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [dotPath, value] of dirtyEntries) {
    const parts = dotPath.split('.').filter(Boolean);
    if (parts.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      const existing = cursor[seg];
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return root;
}

function platformStatusColor(state: string, enabled: boolean): string {
  if (!enabled || state === 'disabled' || state === 'not_configured') return 'var(--ink-muted)';
  if (state === 'connected' || state === 'running' || state === 'ready') return 'var(--ok)';
  if (state === 'retrying' || state === 'connecting' || state === 'degraded') return 'var(--warn)';
  if (state === 'error' || state === 'failed') return 'var(--signal)';
  return 'var(--ink-muted)';
}

function platformStateLabel(state: string, enabled: boolean): string {
  if (!enabled && state === 'disabled') return '已停用';
  if (state === 'connected') return '已连接';
  if (state === 'not_configured') return '未配置';
  if (state === 'retrying') return '重连中';
  if (state === 'error') return '异常';
  if (state === 'disabled') return '已停用';
  return state || (enabled ? '已启用' : '未启用');
}

// ============================================================================
// Sub-tab 1: Models, Custom Endpoints, Auxiliary & MoA
// ============================================================================

interface ModelsEndpointsPanelProps {
  onToast: (msg: string) => void;
  qqbotGuardOpen: boolean;
}

function isAuthFailureMessage(message?: string): boolean {
  if (!message) return false;
  return /\b(401|403)\b|unauthoriz|forbidden|invalid.?api.?key|missing.?api.?key|authentication|auth.?required/i.test(
    message
  );
}

function isAuthFailureError(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const status = (err as { status?: number }).status;
    if (status === 401 || status === 403) return true;
  }
  return isAuthFailureMessage(err instanceof Error ? err.message : String(err ?? ''));
}

function normalizeMoaPresetPayload(
  preset: Pick<
    MoaPresetConfig,
    | 'enabled'
    | 'reference_models'
    | 'aggregator'
    | 'reference_temperature'
    | 'aggregator_temperature'
    | 'reference_timeout'
    | 'degraded_reference_policy'
    | 'fanout'
  >,
  strictAggregator: boolean
): { ok: true; payload: MoaPresetUpdatePayload } | { ok: false; message: string } {
  const cleanRefs: MoaModelSlot[] = (preset.reference_models || [])
    .map((slot) => {
      const provider = (slot.provider || '').trim();
      const model = (slot.model || '').trim();
      const reasoning = typeof slot.reasoning_effort === 'string' ? slot.reasoning_effort.trim() : '';
      return {
        provider,
        model,
        ...(reasoning ? { reasoning_effort: reasoning } : {}),
        enabled: slot.enabled !== false,
      };
    })
    .filter((slot) => slot.provider.length > 0 && slot.model.length > 0);

  const aggProvider = (preset.aggregator?.provider || '').trim();
  const aggModel = (preset.aggregator?.model || '').trim();
  const aggReasoning =
    typeof preset.aggregator?.reasoning_effort === 'string'
      ? preset.aggregator.reasoning_effort.trim()
      : '';

  let aggregator: MoaPresetUpdatePayload['aggregator'] = undefined;
  if (aggProvider && aggModel) {
    aggregator = {
      provider: aggProvider,
      model: aggModel,
      ...(aggReasoning ? { reasoning_effort: aggReasoning } : {}),
    };
  } else if ((aggProvider || aggModel) && strictAggregator) {
    return {
      ok: false,
      message: '聚合模型需同时填写 Provider 与 Model，或全部留空以使用默认聚合器',
    };
  }

  const payload: MoaPresetUpdatePayload = {
    enabled: preset.enabled,
    reference_models: cleanRefs,
    ...(aggregator !== undefined ? { aggregator } : {}),
    reference_temperature: preset.reference_temperature,
    aggregator_temperature: preset.aggregator_temperature,
    reference_timeout: preset.reference_timeout,
    degraded_reference_policy:
      preset.degraded_reference_policy === 'silent' ? 'silent' : 'loud',
    fanout: (preset.fanout || '').trim() || 'user_turn',
  };
  return { ok: true, payload };
}

interface EndpointFormState {
  id: string;
  name: string;
  base_url: string;
  model: string;
  api_key: string;
  api_mode: '' | 'chat_completions' | 'codex_responses' | 'anthropic_messages';
  context_length: string;
  discover_models: boolean;
  make_default: boolean;
  editingExisting: boolean;
}

const EMPTY_ENDPOINT_FORM: EndpointFormState = {
  id: '',
  name: '',
  base_url: '',
  model: '',
  api_key: '',
  api_mode: '',
  context_length: '',
  discover_models: true,
  make_default: false,
  editingExisting: false,
};

const ModelsEndpointsPanel: FC<ModelsEndpointsPanelProps> = ({ onToast, qqbotGuardOpen }) => {
  const [loading, setLoading] = useState(true);
  const [modelSnap, setModelSnap] = useState<AgentModelSnapshot | null>(null);
  const [endpoints, setEndpoints] = useState<CustomEndpointItem[]>([]);
  const [auxMoa, setAuxMoa] = useState<AuxiliaryAndMoaSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Default model form
  const [defaultModel, setDefaultModel] = useState('');
  const [defaultProvider, setDefaultProvider] = useState('custom');
  const [defaultReasoning, setDefaultReasoning] = useState<ReasoningEffort>('medium');
  const [savingDefault, setSavingDefault] = useState(false);
  const [defaultModelNotice, setDefaultModelNotice] = useState<{
    kind: 'confirm_required' | 'error';
    message: string;
  } | null>(null);

  // Custom endpoint form & actions
  const [showEndpointForm, setShowEndpointForm] = useState(false);
  const [epForm, setEpForm] = useState<EndpointFormState>(EMPTY_ENDPOINT_FORM);
  const [savingEp, setSavingEp] = useState(false);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [validateResult, setValidateResult] = useState<Record<string, CustomEndpointValidateResult>>({});
  const [testKeyOpenId, setTestKeyOpenId] = useState<string | null>(null);
  const [testKeyById, setTestKeyById] = useState<Record<string, string>>({});
  const [testKeyAuthHintById, setTestKeyAuthHintById] = useState<Record<string, boolean>>({});
  const [formValidateResult, setFormValidateResult] = useState<CustomEndpointValidateResult | null>(null);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [confirmDeleteEpId, setConfirmDeleteEpId] = useState<string | null>(null);
  const [deletingEpId, setDeletingEpId] = useState<string | null>(null);

  // Auxiliary model inline edit
  const [editingAuxTask, setEditingAuxTask] = useState<string | null>(null);
  const [auxProvider, setAuxProvider] = useState('auto');
  const [auxModel, setAuxModel] = useState('');
  const [auxReasoning, setAuxReasoning] = useState('');
  const [savingAux, setSavingAux] = useState(false);

  // MoA state
  const [moaDraft, setMoaDraft] = useState<MoaConfig | null>(null);
  const [newRefProvider, setNewRefProvider] = useState('');
  const [newRefModel, setNewRefModel] = useState('');
  const [savingMoa, setSavingMoa] = useState(false);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const [mRes, epRes, auxRes] = await Promise.all([
        api.getAgentModel(),
        settingsApi.getCustomEndpoints(),
        settingsApi.getAuxiliaryAndMoa(),
      ]);
      setModelSnap(mRes);
      setDefaultModel(mRes.activeModel || '');
      setDefaultProvider(mRes.activeProvider || 'custom');
      setDefaultReasoning(mRes.reasoningEffort || 'medium');
      setEndpoints(epRes.endpoints || []);
      setAuxMoa(auxRes);
      setMoaDraft(auxRes.moa);
    } catch (err) {
      if (!silent) {
        setLoadError(errorMessage(err, '加载模型与厂商配置失败'));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (qqbotGuardOpen) return;
    if (!showEndpointForm && !editingAuxTask && !confirmDeleteEpId && !testKeyOpenId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDeleteEpId) setConfirmDeleteEpId(null);
        else if (testKeyOpenId) {
          const closingId = testKeyOpenId;
          setTestKeyOpenId(null);
          setTestKeyById((prev) => {
            const next = { ...prev };
            delete next[closingId];
            return next;
          });
        } else if (editingAuxTask) setEditingAuxTask(null);
        else if (showEndpointForm) setShowEndpointForm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [qqbotGuardOpen, showEndpointForm, editingAuxTask, confirmDeleteEpId, testKeyOpenId]);

  const handleSaveDefaultModel = async () => {
    if (!defaultModel.trim()) {
      onToast('请输入或选择默认模型 ID');
      return;
    }
    setSavingDefault(true);
    setDefaultModelNotice(null);
    try {
      const res = await api.setAgentDefaultModel({
        model: defaultModel.trim(),
        provider: defaultProvider.trim() || 'custom',
        reasoningEffort: defaultReasoning,
      });
      if (res && res.ok === false) {
        if (res.confirm_required) {
          const msg =
            res.message ||
            res.warning ||
            '上游返回需要确认（confirm_required），本次默认模型更改尚未生效。请核对模型与供应商，或在下方自定义端点中直接激活。';
          setDefaultModelNotice({ kind: 'confirm_required', message: msg });
          onToast(`需要确认：${msg}`);
        } else {
          const msg = res.message || res.error || res.detail || '上游未接受该默认模型变更';
          setDefaultModelNotice({ kind: 'error', message: msg });
          onToast(`保存默认模型未生效：${msg}`);
        }
        return;
      }
      onToast('全局默认模型已保存');
      await loadAll();
    } catch (err) {
      const msg = errorMessage(err, '未知错误');
      setDefaultModelNotice({ kind: 'error', message: msg });
      onToast(`保存默认模型失败：${msg}`);
    } finally {
      setSavingDefault(false);
    }
  };

  const openCreateEndpoint = () => {
    setEpForm(EMPTY_ENDPOINT_FORM);
    setFormValidateResult(null);
    setShowEndpointForm(true);
  };

  const openEditEndpoint = (ep: CustomEndpointItem) => {
    const mode =
      ep.api_mode === 'chat_completions' ||
      ep.api_mode === 'codex_responses' ||
      ep.api_mode === 'anthropic_messages'
        ? ep.api_mode
        : '';
    setEpForm({
      id: ep.id,
      name: ep.name,
      base_url: ep.base_url,
      model: ep.model,
      api_key: '',
      api_mode: mode,
      context_length: ep.context_length ? String(ep.context_length) : '',
      discover_models: ep.discover_models,
      make_default: ep.active,
      editingExisting: true,
    });
    setFormValidateResult(null);
    setShowEndpointForm(true);
  };

  const handleValidateFormEndpoint = async () => {
    if (!epForm.base_url.trim()) {
      onToast('请先填写 Base URL');
      return;
    }
    setValidatingId('__form__');
    setFormValidateResult(null);
    try {
      const res = await settingsApi.validateCustomEndpoint({
        name: epForm.name.trim() || 'probe',
        base_url: epForm.base_url.trim(),
        model: epForm.model.trim(),
        ...(epForm.api_key.trim() ? { api_key: epForm.api_key.trim() } : {}),
        ...(epForm.api_mode ? { api_mode: epForm.api_mode } : {}),
      });
      setFormValidateResult(res);
      if (res.ok && res.reachable) {
        onToast(`连通性校验通过（发现 ${res.models.length} 个模型）`);
      } else {
        onToast(`连通性未通过：${res.message || '请检查地址或密钥'}`);
      }
    } catch (err) {
      onToast(`连通性测试失败：${errorMessage(err, '请求异常')}`);
    } finally {
      setValidatingId(null);
    }
  };

  const handleSaveEndpoint = async () => {
    if (!epForm.name.trim() || !epForm.base_url.trim() || !epForm.model.trim()) {
      onToast('名称、Base URL 和默认模型均为必填项');
      return;
    }
    const ctxNum = epForm.context_length.trim() ? Number(epForm.context_length.trim()) : null;
    if (ctxNum !== null && (!Number.isInteger(ctxNum) || ctxNum <= 0)) {
      onToast('上下文长度必须为正整数');
      return;
    }
    setSavingEp(true);
    try {
      const res = await settingsApi.upsertCustomEndpoint({
        ...(epForm.id ? { id: epForm.id } : {}),
        name: epForm.name.trim(),
        base_url: epForm.base_url.trim(),
        model: epForm.model.trim(),
        ...(epForm.api_key.trim() ? { api_key: epForm.api_key.trim() } : {}),
        api_mode: epForm.api_mode,
        context_length: ctxNum,
        discover_models: epForm.discover_models,
        make_default: epForm.make_default,
      });
      setEndpoints(res.endpoints || []);
      setShowEndpointForm(false);
      setEpForm(EMPTY_ENDPOINT_FORM);
      onToast(epForm.editingExisting ? '自定义端点已更新' : '自定义端点已添加');
      if (epForm.make_default) {
        await loadAll();
      }
    } catch (err) {
      onToast(`保存端点失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingEp(false);
    }
  };

  const handleActivateEndpoint = async (ep: CustomEndpointItem) => {
    setActivatingId(ep.id);
    try {
      await settingsApi.activateCustomEndpoint(ep.id);
      onToast(`已激活端点「${ep.name}」`);
      await loadAll();
    } catch (err) {
      onToast(`激活失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setActivatingId(null);
    }
  };

  const handleValidateExistingEndpoint = async (ep: CustomEndpointItem, overrideApiKey?: string) => {
    setValidatingId(ep.id);
    const tempApiKey = (overrideApiKey ?? testKeyById[ep.id] ?? '').trim();
    try {
      const mode =
        ep.api_mode === 'chat_completions' ||
        ep.api_mode === 'codex_responses' ||
        ep.api_mode === 'anthropic_messages'
          ? ep.api_mode
          : undefined;
      const res = await settingsApi.validateCustomEndpoint({
        name: ep.name,
        base_url: ep.base_url,
        model: ep.model,
        ...(tempApiKey ? { api_key: tempApiKey } : {}),
        api_mode: mode,
      });
      setValidateResult((prev) => ({ ...prev, [ep.id]: res }));
      if (res.ok && res.reachable) {
        setTestKeyAuthHintById((prev) => ({ ...prev, [ep.id]: false }));
        onToast(`「${ep.name}」连通正常`);
      } else if (ep.hasApiKey && !tempApiKey && isAuthFailureMessage(res.message)) {
        setTestKeyAuthHintById((prev) => ({ ...prev, [ep.id]: true }));
        setTestKeyOpenId(ep.id);
        onToast(`「${ep.name}」返回鉴权错误：已存密钥不可回显，可填入一次性临时密钥重试`);
      } else {
        onToast(`「${ep.name}」探测失败`);
      }
    } catch (err) {
      const msg = errorMessage(err, '请求失败');
      if (ep.hasApiKey && !tempApiKey && isAuthFailureError(err)) {
        setValidateResult((prev) => ({
          ...prev,
          [ep.id]: {
            ok: false,
            reachable: false,
            message: msg,
            models: [],
            transport_checked: '',
            resolved_base_url: ep.base_url,
          },
        }));
        setTestKeyAuthHintById((prev) => ({ ...prev, [ep.id]: true }));
        setTestKeyOpenId(ep.id);
        onToast(`「${ep.name}」返回鉴权错误（401/403），可填入一次性临时 API Key 重试探测`);
      } else {
        onToast(`探测异常：${msg}`);
      }
    } finally {
      setValidatingId(null);
    }
  };

  const handleDeleteEndpoint = async (id: string) => {
    setDeletingEpId(id);
    try {
      const res = await settingsApi.deleteCustomEndpoint(id);
      setEndpoints(res.endpoints || []);
      setConfirmDeleteEpId(null);
      if (testKeyOpenId === id) setTestKeyOpenId(null);
      setTestKeyById((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      onToast('已删除自定义端点');
    } catch (err) {
      onToast(`删除失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setDeletingEpId(null);
    }
  };

  const beginEditAux = (task: AuxiliaryTaskItem) => {
    setEditingAuxTask(task.task);
    setAuxProvider(task.provider || 'auto');
    setAuxModel(task.model || '');
    setAuxReasoning(task.reasoning_effort || '');
  };

  const handleSaveAux = async (taskName: string) => {
    setSavingAux(true);
    try {
      await settingsApi.updateAuxiliaryModel({
        task: taskName,
        provider: auxProvider.trim() || 'auto',
        model: auxModel.trim(),
        reasoning_effort: auxReasoning.trim() || null,
      });
      setEditingAuxTask(null);
      onToast(`辅助模型「${taskName}」已更新`);
      const fresh = await settingsApi.getAuxiliaryAndMoa();
      setAuxMoa(fresh);
    } catch (err) {
      onToast(`更新辅助模型失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingAux(false);
    }
  };

  const handleResetAux = async (taskName: string) => {
    setSavingAux(true);
    try {
      await settingsApi.updateAuxiliaryModel({
        task: taskName,
        provider: 'auto',
        model: '',
        reasoning_effort: null,
      });
      setEditingAuxTask(null);
      onToast(`「${taskName}」已恢复自动继承`);
      const fresh = await settingsApi.getAuxiliaryAndMoa();
      setAuxMoa(fresh);
    } catch (err) {
      onToast(`重置失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingAux(false);
    }
  };

  const handleAddMoaRefModel = () => {
    if (!moaDraft) return;
    if (!newRefProvider.trim() || !newRefModel.trim()) {
      onToast('请填写参考模型的 Provider 与 Model');
      return;
    }
    const nextSlot: MoaModelSlot = {
      provider: newRefProvider.trim(),
      model: newRefModel.trim(),
      enabled: true,
    };
    setMoaDraft({
      ...moaDraft,
      reference_models: [...moaDraft.reference_models, nextSlot],
    });
    setNewRefProvider('');
    setNewRefModel('');
  };

  const handleSaveMoa = async () => {
    if (!moaDraft) return;
    const normalizedActive = normalizeMoaPresetPayload(moaDraft, true);
    if (!normalizedActive.ok) {
      onToast(normalizedActive.message);
      return;
    }
    setSavingMoa(true);
    try {
      const activeKey = moaDraft.active_preset || moaDraft.default_preset || 'default';
      const presetEntries = Object.entries(moaDraft.presets || {});
      const hasPresets = presetEntries.length > 0;
      let payload: MoaUpdatePayload;
      if (hasPresets) {
        const cleanPresets: Record<string, MoaPresetUpdatePayload> = {};
        for (const [k, v] of presetEntries) {
          const normalizedSibling = normalizeMoaPresetPayload(v, false);
          if (normalizedSibling.ok) {
            cleanPresets[k] = normalizedSibling.payload;
          }
        }
        cleanPresets[activeKey] = normalizedActive.payload;
        payload = {
          default_preset: moaDraft.default_preset || 'default',
          active_preset: moaDraft.active_preset,
          presets: cleanPresets,
        };
      } else {
        payload = normalizedActive.payload;
      }

      const updated = await settingsApi.updateMoaConfig(payload);
      setMoaDraft(updated);
      onToast('MOA 多模型聚合配置已保存');
    } catch (err) {
      onToast(`保存 MOA 配置失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingMoa(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map((n) => (
          <div key={n} className="pub-panel animate-pulse space-y-3">
            <div className="h-4 w-40" style={{ background: 'var(--rule)' }} />
            <div className="h-9 w-full" style={{ background: 'var(--rule)' }} />
          </div>
        ))}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
        <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          加载失败 · {loadError}
        </div>
        <button type="button" className="pub-btn-ghost f-mono" onClick={() => void loadAll()}>
          <RefreshIcon size={12} /> 重试
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Section 1: Global Default Model */}
      <section className="pub-panel space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="f-serif font-bold text-base m-0 flex items-center gap-2">
              <SparkleIcon size={15} />
              <span>全局默认模型</span>
            </h3>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              当前生效：<span className="f-mono font-bold" style={{ color: 'var(--ink)' }}>{modelSnap?.activeModel || '未设定'}</span>
              {modelSnap?.activeProvider ? ` · ${modelSnap.activeProvider}` : ''}
              {modelSnap?.effectiveContextLength
                ? ` · 上下文 ${(modelSnap.effectiveContextLength / 1000).toFixed(0)}k`
                : ''}
            </p>
          </div>
          <button
            type="button"
            className="pub-btn-ghost f-mono"
            onClick={() => void loadAll()}
            title="刷新模型信息"
          >
            <RefreshIcon size={12} /> 刷新
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="space-y-1">
            <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
              默认模型 ID
            </span>
            <input
              type="text"
              list="settings-model-options"
              className="pub-input f-mono text-xs"
              value={defaultModel}
              onChange={(e) => {
                const val = e.target.value;
                setDefaultModel(val);
                setDefaultModelNotice(null);
                const matched = modelSnap?.options.find((opt) => opt.id === val);
                if (matched?.provider) setDefaultProvider(matched.provider);
              }}
              placeholder="选择或输入模型标识"
            />
            <datalist id="settings-model-options">
              {(modelSnap?.options || []).map((opt) => (
                <option key={`${opt.provider}:${opt.id}`} value={opt.id}>
                  {opt.label || `${opt.id} (${opt.provider})`}
                </option>
              ))}
            </datalist>
          </label>

          <label className="space-y-1">
            <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
              供应商 (Provider)
            </span>
            <input
              type="text"
              className="pub-input f-mono text-xs"
              value={defaultProvider}
              onChange={(e) => setDefaultProvider(e.target.value)}
              placeholder="custom / openrouter / openai"
            />
          </label>

          <label className="space-y-1">
            <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
              推理强度 (Reasoning Effort)
            </span>
            <select
              className="pub-input f-mono text-xs"
              value={defaultReasoning}
              onChange={(e) => setDefaultReasoning(e.target.value as ReasoningEffort)}
            >
              {REASONING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {defaultModelNotice && (
          <div
            className="p-3 f-mono text-xs flex items-start justify-between gap-3"
            style={{
              border: '1px solid var(--signal)',
              background: 'var(--signal-tint)',
              color: 'var(--signal)',
            }}
            role="alert"
          >
            <div className="flex items-start gap-2 min-w-0">
              <span className="shrink-0 mt-0.5"><WarningIcon size={13} /></span>
              <div className="space-y-0.5">
                <div className="font-bold">
                  {defaultModelNotice.kind === 'confirm_required'
                    ? '需要确认 · 默认模型未自动保存'
                    : '默认模型保存未生效'}
                </div>
                <div style={{ color: 'var(--ink)' }}>{defaultModelNotice.message}</div>
              </div>
            </div>
            <button
              type="button"
              className="pub-btn-icon-sm shrink-0"
              aria-label="关闭提示"
              onClick={() => setDefaultModelNotice(null)}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            className="pub-btn-primary f-mono"
            disabled={savingDefault}
            onClick={() => void handleSaveDefaultModel()}
          >
            {savingDefault ? '保存中...' : '保存默认模型'}
          </button>
        </div>
      </section>

      {/* Section 2: Built-in 44 Official Model Providers & OAuth Subscription Login */}
      <ProvidersSection onToast={onToast} onProvidersChanged={() => void loadAll(true)} />

      {/* Section 3: Custom OpenAI/Anthropic/Codex Compatible Endpoints */}
      <section className="pub-panel space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="f-serif font-bold text-base m-0">自定义模型端点（第三方中转 / 私有网关）</h3>
            <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
              接入任意 OpenAI / Codex / Anthropic 兼容中转或自建服务，支持增删、一键激活与连通性校验；API Key 严格只写不回显。
            </p>
          </div>
          <button
            type="button"
            className="pub-btn-primary f-mono"
            style={{ minHeight: '32px', padding: '6px 12px' }}
            onClick={openCreateEndpoint}
          >
            <PlusIcon size={12} /> 新增端点
          </button>
        </div>

        {showEndpointForm && (
          <div
            className="p-4 space-y-3"
            style={{ background: 'var(--paper)', border: '1.5px solid var(--rule-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="f-mono text-xs font-bold">
                {epForm.editingExisting ? `编辑端点 · ${epForm.name}` : '新建自定义端点'}
              </span>
              <button
                type="button"
                className="pub-btn-icon-sm"
                aria-label="关闭表单"
                onClick={() => setShowEndpointForm(false)}
              >
                <CloseIcon size={12} />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  端点名称 *
                </span>
                <input
                  type="text"
                  className="pub-input f-mono text-xs"
                  value={epForm.name}
                  onChange={(e) => setEpForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="例如：内网网关"
                />
              </label>

              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  Base URL *
                </span>
                <input
                  type="url"
                  className="pub-input f-mono text-xs"
                  value={epForm.base_url}
                  onChange={(e) => setEpForm((p) => ({ ...p, base_url: e.target.value }))}
                  placeholder="https://api.example.com/v1"
                />
              </label>

              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  默认模型 ID *
                </span>
                <input
                  type="text"
                  className="pub-input f-mono text-xs"
                  value={epForm.model}
                  onChange={(e) => setEpForm((p) => ({ ...p, model: e.target.value }))}
                  placeholder="例如：gpt-4o / deepseek-chat"
                />
              </label>

              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  API Key（只写不回显）
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  className="pub-input f-mono text-xs"
                  value={epForm.api_key}
                  onChange={(e) => setEpForm((p) => ({ ...p, api_key: e.target.value }))}
                  placeholder={epForm.editingExisting ? '留空则保留现有密钥' : '输入新密钥（保存后永不回显）'}
                />
              </label>

              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  API 协议模式
                </span>
                <select
                  className="pub-input f-mono text-xs"
                  value={epForm.api_mode}
                  onChange={(e) =>
                    setEpForm((p) => ({
                      ...p,
                      api_mode: e.target.value as EndpointFormState['api_mode'],
                    }))
                  }
                >
                  {API_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                  上下文长度（可选）
                </span>
                <input
                  type="number"
                  min={1}
                  className="pub-input f-mono text-xs"
                  value={epForm.context_length}
                  onChange={(e) => setEpForm((p) => ({ ...p, context_length: e.target.value }))}
                  placeholder="留空自动识别"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs f-mono">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={epForm.discover_models}
                  onChange={(e) => setEpForm((p) => ({ ...p, discover_models: e.target.checked }))}
                />
                <span>自动发现模型列表</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={epForm.make_default}
                  onChange={(e) => setEpForm((p) => ({ ...p, make_default: e.target.checked }))}
                />
                <span>保存后立即设为默认</span>
              </label>
            </div>

            {formValidateResult && (
              <div className="inst-panel f-mono text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    style={{
                      color: formValidateResult.ok && formValidateResult.reachable ? 'var(--inst-ok)' : 'var(--inst-led)',
                    }}
                  >
                    {formValidateResult.ok && formValidateResult.reachable ? '● 连通正常' : '▲ 探测未通过'}
                    {formValidateResult.transport_checked ? ` · ${formValidateResult.transport_checked}` : ''}
                  </span>
                  <span style={{ color: 'var(--inst-muted)' }}>
                    发现 {formValidateResult.models.length} 个模型
                  </span>
                </div>
                {formValidateResult.message && (
                  <div style={{ color: 'var(--inst-ink)' }}>{formValidateResult.message}</div>
                )}
                {epForm.editingExisting &&
                  !epForm.api_key.trim() &&
                  (!formValidateResult.ok || !formValidateResult.reachable) &&
                  isAuthFailureMessage(formValidateResult.message) && (
                    <div style={{ color: 'var(--inst-led)' }}>
                      提示：编辑态留空 API Key 不会回传已存密钥。如需校验鉴权，可在上方临时填入 API Key 后点「测试连通性」（不会自动保存）。
                    </div>
                  )}
                {formValidateResult.models.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {formValidateResult.models.slice(0, 12).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className="px-2 py-0.5 border text-xs cursor-pointer"
                        style={{
                          borderColor: 'var(--inst-muted)',
                          color: 'var(--inst-ink)',
                          background: 'transparent',
                        }}
                        onClick={() => setEpForm((p) => ({ ...p, model: m }))}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                disabled={validatingId === '__form__'}
                onClick={() => void handleValidateFormEndpoint()}
              >
                {validatingId === '__form__' ? '探测中...' : '测试连通性'}
              </button>
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                onClick={() => setShowEndpointForm(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="pub-btn-primary f-mono"
                style={{ minHeight: '32px', padding: '6px 14px' }}
                disabled={savingEp}
                onClick={() => void handleSaveEndpoint()}
              >
                {savingEp ? '保存中...' : '保存端点'}
              </button>
            </div>
          </div>
        )}

        {endpoints.length === 0 ? (
          <div className="p-4 text-xs f-mono text-center" style={{ color: 'var(--ink-muted)', border: '1px dashed var(--rule)' }}>
            尚未配置自定义端点。点击右上角「新增端点」接入私有或第三方 OpenAI 兼容网关。
          </div>
        ) : (
          <div className="space-y-3">
            {endpoints.map((ep) => {
              const probe = validateResult[ep.id];
              return (
                <div
                  key={ep.id}
                  className="p-3.5 space-y-2.5"
                  style={{
                    background: ep.active ? 'var(--signal-tint)' : 'var(--paper)',
                    border: `1px solid ${ep.active ? 'var(--signal)' : 'var(--rule)'}`,
                  }}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm">{ep.name}</span>
                        <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                          #{ep.id}
                        </span>
                        {ep.active && (
                          <span
                            className="f-mono text-[11px] font-bold px-1.5 py-0.5"
                            style={{
                              border: '1px solid var(--signal)',
                              color: 'var(--signal)',
                              background: 'var(--paper)',
                            }}
                          >
                            当前激活
                          </span>
                        )}
                        <span
                          className="f-mono text-[11px] px-1.5 py-0.5 inline-flex items-center gap-1"
                          style={{
                            border: '1px solid var(--rule)',
                            color: ep.hasApiKey ? 'var(--ok)' : 'var(--ink-muted)',
                            background: 'var(--paper-alt)',
                          }}
                        >
                          <LockIcon size={11} />
                          {ep.hasApiKey ? '已配置密钥 · 只写不回显' : '未设密钥'}
                        </span>
                      </div>
                      <div className="f-mono text-xs break-all" style={{ color: 'var(--ink-muted)' }}>
                        {ep.base_url} · 模型：<strong style={{ color: 'var(--ink)' }}>{ep.model}</strong>
                        {ep.api_mode ? ` · ${ep.api_mode}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {!ep.active && (
                        <button
                          type="button"
                          className="pub-btn-primary f-mono"
                          style={{ minHeight: '30px', padding: '4px 10px' }}
                          disabled={activatingId === ep.id}
                          onClick={() => void handleActivateEndpoint(ep)}
                        >
                          {activatingId === ep.id ? '激活中...' : '激活'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="pub-btn-ghost f-mono"
                        disabled={validatingId === ep.id}
                        onClick={() => void handleValidateExistingEndpoint(ep)}
                      >
                        {validatingId === ep.id ? '测试中...' : '测试连通性'}
                      </button>
                      {ep.hasApiKey && (
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          data-active={testKeyOpenId === ep.id ? 'true' : 'false'}
                          onClick={() => {
                            if (testKeyOpenId === ep.id) {
                              setTestKeyOpenId(null);
                              setTestKeyById((prev) => {
                                const next = { ...prev };
                                delete next[ep.id];
                                return next;
                              });
                            } else {
                              setTestKeyOpenId(ep.id);
                            }
                          }}
                          title="输入一次性临时 API Key 用于连通性校验（不会持久化）"
                        >
                          <KeyIcon size={12} /> 临时密钥测试
                        </button>
                      )}
                      <button
                        type="button"
                        className="pub-btn-ghost f-mono"
                        onClick={() => openEditEndpoint(ep)}
                      >
                        <EditIcon size={12} /> 编辑
                      </button>
                      {confirmDeleteEpId === ep.id ? (
                        <>
                          <button
                            type="button"
                            className="pub-btn-danger f-mono"
                            disabled={deletingEpId === ep.id}
                            onClick={() => void handleDeleteEndpoint(ep.id)}
                          >
                            {deletingEpId === ep.id ? '删除中...' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono"
                            onClick={() => setConfirmDeleteEpId(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          onClick={() => setConfirmDeleteEpId(ep.id)}
                        >
                          <TrashIcon size={12} /> 删除
                        </button>
                      )}
                    </div>
                  </div>

                  {testKeyOpenId === ep.id && (
                    <div
                      className="p-3 space-y-2"
                      style={{
                        background: 'var(--paper-alt)',
                        border: `1px solid ${testKeyAuthHintById[ep.id] ? 'var(--signal)' : 'var(--rule-strong)'}`,
                      }}
                    >
                      <div
                        className="text-xs leading-relaxed"
                        style={{ color: testKeyAuthHintById[ep.id] ? 'var(--signal)' : 'var(--ink-muted)' }}
                      >
                        {testKeyAuthHintById[ep.id]
                          ? '上游返回鉴权失败（401/403）：由于已存 API Key 严格只写不回显，本次探测未附带旧密钥。可在此填入一次性临时 API Key 重新探测（仅本次校验使用，绝不保存）。'
                          : '输入一次性临时 API Key 用于本次连通性探测（仅内存临时使用，不会保存或覆写现有密钥）。'}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <input
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          className="pub-input f-mono text-xs flex-1 min-w-[200px]"
                          value={testKeyById[ep.id] || ''}
                          onChange={(e) =>
                            setTestKeyById((prev) => ({ ...prev, [ep.id]: e.target.value }))
                          }
                          placeholder="输入一次性临时 API Key（仅本次测试）"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleValidateExistingEndpoint(ep);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="pub-btn-primary f-mono"
                          style={{ minHeight: '32px', padding: '4px 12px' }}
                          disabled={validatingId === ep.id || !(testKeyById[ep.id] || '').trim()}
                          onClick={() => void handleValidateExistingEndpoint(ep)}
                        >
                          {validatingId === ep.id ? '探测中...' : '使用临时密钥重试'}
                        </button>
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          onClick={() => {
                            setTestKeyOpenId(null);
                            setTestKeyById((prev) => {
                              const next = { ...prev };
                              delete next[ep.id];
                              return next;
                            });
                          }}
                        >
                          收起
                        </button>
                      </div>
                    </div>
                  )}

                  {probe && (
                    <div className="inst-panel f-mono text-xs flex items-center justify-between gap-2 flex-wrap">
                      <span style={{ color: probe.ok && probe.reachable ? 'var(--inst-ok)' : 'var(--inst-led)' }}>
                        {probe.ok && probe.reachable ? '● 连通正常' : '▲ 连通失败'}
                        {probe.message ? ` · ${probe.message}` : ''}
                      </span>
                      <span style={{ color: 'var(--inst-muted)' }}>
                        {probe.transport_checked ? `${probe.transport_checked} · ` : ''}
                        {probe.models.length} 个可用模型
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Auxiliary Models */}
      <section className="pub-panel space-y-3">
        <div>
          <h3 className="f-serif font-bold text-base m-0">辅助模型分工（Auxiliary）</h3>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            按子任务单独指定视觉、压缩、审批或标题生成模型；留空时自动跟随全局默认模型。
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {(auxMoa?.tasks || []).map((task) => {
            const meta = AUX_TASK_LABELS[task.task];
            const isEditing = editingAuxTask === task.task;
            return (
              <div
                key={task.task}
                className="p-3 space-y-2"
                style={{
                  background: 'var(--paper)',
                  border: `1px solid ${isEditing ? 'var(--signal)' : 'var(--rule)'}`,
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold flex items-center gap-1.5 flex-wrap">
                      <span>{task.label || meta?.label || task.task}</span>
                      <span className="f-mono font-normal" style={{ color: 'var(--ink-muted)' }}>
                        {task.task}
                      </span>
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                      {task.hint || meta?.hint || '辅助推理槽位'}
                    </div>
                  </div>
                  {!isEditing && (
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '26px', padding: '2px 8px' }}
                      onClick={() => beginEditAux(task)}
                    >
                      调整
                    </button>
                  )}
                </div>

                {!isEditing ? (
                  <div className="f-mono text-xs" style={{ color: task.model ? 'var(--ink)' : 'var(--ink-muted)' }}>
                    {task.model ? `${task.provider} / ${task.model}` : '自动继承主模型 (auto)'}
                    {task.reasoning_effort ? ` · ${task.reasoning_effort}` : ''}
                  </div>
                ) : (
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        className="pub-input f-mono text-xs"
                        value={auxProvider}
                        onChange={(e) => setAuxProvider(e.target.value)}
                        placeholder="provider (auto/custom)"
                      />
                      <input
                        type="text"
                        className="pub-input f-mono text-xs"
                        value={auxModel}
                        onChange={(e) => setAuxModel(e.target.value)}
                        placeholder="model ID（留空继承）"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <select
                        className="pub-input f-mono text-xs"
                        style={{ width: 'auto', minWidth: '130px' }}
                        value={auxReasoning}
                        onChange={(e) => setAuxReasoning(e.target.value)}
                      >
                        <option value="">推理强度：默认</option>
                        {REASONING_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '3px 8px' }}
                          disabled={savingAux}
                          onClick={() => void handleResetAux(task.task)}
                        >
                          重置自动
                        </button>
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '3px 8px' }}
                          onClick={() => setEditingAuxTask(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="pub-btn-primary f-mono"
                          style={{ minHeight: '28px', padding: '3px 10px' }}
                          disabled={savingAux}
                          onClick={() => void handleSaveAux(task.task)}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 4: MoA (Mixture of Agents) */}
      {moaDraft && (
        <section className="pub-panel space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="f-serif font-bold text-base m-0">MOA 多模型聚合（Mixture of Agents）</h3>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                并发向多个参考模型征询回答，再由聚合模型综合定稿。
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {Object.keys(moaDraft.presets || {}).length > 0 && (
                <select
                  className="pub-input f-mono text-xs"
                  style={{ width: 'auto', minWidth: '140px' }}
                  aria-label="选择 MOA 预设"
                  value={moaDraft.active_preset || ''}
                  onChange={(e) => {
                    const nextPresetKey = e.target.value;
                    const chosen = nextPresetKey ? moaDraft.presets[nextPresetKey] : undefined;
                    setMoaDraft(
                      chosen
                        ? { ...moaDraft, ...chosen, active_preset: nextPresetKey }
                        : { ...moaDraft, active_preset: nextPresetKey }
                    );
                  }}
                >
                  <option value="">默认 / 未指定预设</option>
                  {Object.keys(moaDraft.presets).map((presetKey) => (
                    <option key={presetKey} value={presetKey}>
                      预设：{presetKey}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                data-active={moaDraft.enabled ? 'true' : 'false'}
                onClick={() => setMoaDraft({ ...moaDraft, enabled: !moaDraft.enabled })}
              >
                {moaDraft.enabled ? '● MOA 已启用' : '○ MOA 已关闭'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                聚合模型 Provider
              </span>
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={moaDraft.aggregator?.provider || ''}
                onChange={(e) => {
                  const nextProvider = e.target.value;
                  const curModel = moaDraft.aggregator?.model || '';
                  setMoaDraft({
                    ...moaDraft,
                    aggregator:
                      !nextProvider && !curModel
                        ? null
                        : {
                            ...(moaDraft.aggregator || {}),
                            provider: nextProvider,
                            model: curModel,
                          },
                  });
                }}
                placeholder="openrouter / custom（留空省略）"
              />
            </label>
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                聚合模型 ID
              </span>
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={moaDraft.aggregator?.model || ''}
                onChange={(e) => {
                  const nextModel = e.target.value;
                  const curProvider = moaDraft.aggregator?.provider || '';
                  setMoaDraft({
                    ...moaDraft,
                    aggregator:
                      !curProvider && !nextModel
                        ? null
                        : {
                            ...(moaDraft.aggregator || {}),
                            provider: curProvider,
                            model: nextModel,
                          },
                  });
                }}
                placeholder="例如：claude-sonnet（留空省略）"
              />
            </label>
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                参考失败降级策略
              </span>
              <select
                className="pub-input f-mono text-xs"
                value={moaDraft.degraded_reference_policy || 'loud'}
                onChange={(e) =>
                  setMoaDraft({ ...moaDraft, degraded_reference_policy: e.target.value })
                }
              >
                <option value="loud">显式提示降级 (loud)</option>
                <option value="silent">静默跳过失败参考 (silent)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                参考模型超时（秒，留空默认）
              </span>
              <input
                type="number"
                min={1}
                step="1"
                className="pub-input f-mono text-xs"
                value={moaDraft.reference_timeout ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  setMoaDraft({
                    ...moaDraft,
                    reference_timeout: val ? Number(val) : null,
                  });
                }}
                placeholder="例如：45"
              />
            </label>
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                扇出时机 (Fanout)
              </span>
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={moaDraft.fanout || 'user_turn'}
                onChange={(e) => setMoaDraft({ ...moaDraft, fanout: e.target.value })}
                placeholder="user_turn"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="f-mono text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
              参考模型槽位 ({moaDraft.reference_models.length})
            </div>
            <div className="space-y-1.5">
              {moaDraft.reference_models.map((slot, idx) => (
                <div
                  key={`${slot.provider}:${slot.model}:${idx}`}
                  className="flex items-center justify-between gap-2 px-3 py-2 f-mono text-xs"
                  style={{ background: 'var(--paper)', border: '1px solid var(--rule)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '24px', padding: '1px 6px' }}
                      data-active={slot.enabled ? 'true' : 'false'}
                      onClick={() => {
                        const next = moaDraft.reference_models.map((s, i) =>
                          i === idx ? { ...s, enabled: !s.enabled } : s
                        );
                        setMoaDraft({ ...moaDraft, reference_models: next });
                      }}
                    >
                      {slot.enabled ? '启用' : '停用'}
                    </button>
                    <span className="truncate">
                      {slot.provider} / <strong>{slot.model}</strong>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pub-btn-icon-sm"
                    aria-label="移除参考模型"
                    onClick={() => {
                      setMoaDraft({
                        ...moaDraft,
                        reference_models: moaDraft.reference_models.filter((_, i) => i !== idx),
                      });
                    }}
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={newRefProvider}
                onChange={(e) => setNewRefProvider(e.target.value)}
                placeholder="新增参考 Provider"
              />
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={newRefModel}
                onChange={(e) => setNewRefModel(e.target.value)}
                placeholder="新增参考 Model ID"
              />
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                onClick={handleAddMoaRefModel}
              >
                <PlusIcon size={12} /> 添加参考槽位
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              className="pub-btn-primary f-mono"
              disabled={savingMoa}
              onClick={() => void handleSaveMoa()}
            >
              {savingMoa ? '保存中...' : '保存 MOA 配置'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
};

// ============================================================================
// Sub-tab 2: Core ~12 Cards + 15-Category Searchable Schema Form
// ============================================================================

interface ConfigSchemaPanelProps {
  onToast: (msg: string) => void;
}

interface SchemaFieldControlProps {
  field: ConfigSchemaField;
  value: unknown;
  onChange: (nextVal: unknown) => void;
}

const SchemaFieldControl: FC<SchemaFieldControlProps> = ({ field, value, onChange }) => {
  const [numberText, setNumberText] = useState<string>(() =>
    value === undefined || value === null ? '' : String(value)
  );
  const [listText, setListText] = useState<string>(() =>
    Array.isArray(value)
      ? value.map((v) => String(v)).join(', ')
      : typeof value === 'string'
        ? value
        : ''
  );

  useEffect(() => {
    if (field.type !== 'number') return;
    const expected = value === undefined || value === null ? '' : String(value);
    const parsedLocal = numberText.trim() === '' ? null : Number(numberText.trim());
    if (parsedLocal !== value) {
      setNumberText(expected);
    }
  }, [field.type, value]);

  useEffect(() => {
    if (field.type !== 'list') return;
    const parsedLocal = listText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const targetArr = Array.isArray(value) ? value.map((v) => String(v)) : [];
    if (!valuesEqual(parsedLocal, targetArr)) {
      setListText(targetArr.join(', '));
    }
  }, [field.type, value]);

  if (field.type === 'boolean') {
    const boolVal = Boolean(value);
    return (
      <button
        type="button"
        className="pub-btn-ghost f-mono"
        data-active={boolVal ? 'true' : 'false'}
        style={{ minHeight: '30px', padding: '4px 12px' }}
        onClick={() => onChange(!boolVal)}
      >
        {boolVal ? '● 已开启' : '○ 已关闭'}
      </button>
    );
  }

  if (field.type === 'select' && field.options && field.options.length > 0) {
    const strVal = value === undefined || value === null ? '' : String(value);
    return (
      <select
        className="pub-input f-mono text-xs"
        value={strVal}
        onChange={(e) => onChange(e.target.value)}
      >
        {!field.options.includes(strVal) && (
          <option value={strVal}>{strVal || '（未设置）'}</option>
        )}
        {field.options.map((opt) => (
          <option key={opt} value={opt}>
            {opt || '（默认 / 空）'}
          </option>
        ))}
      </select>
    );
  }

  if (field.type === 'number') {
    return (
      <input
        type="number"
        step="any"
        className="pub-input f-mono text-xs"
        value={numberText}
        onChange={(e) => {
          const raw = e.target.value;
          setNumberText(raw);
          const trimmed = raw.trim();
          if (trimmed === '') {
            onChange(null);
            return;
          }
          const num = Number(trimmed);
          if (Number.isFinite(num)) onChange(num);
        }}
      />
    );
  }

  if (field.type === 'list') {
    return (
      <input
        type="text"
        className="pub-input f-mono text-xs"
        value={listText}
        placeholder="逗号分隔多项值"
        onChange={(e) => {
          const raw = e.target.value;
          setListText(raw);
          const items = raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          onChange(items);
        }}
      />
    );
  }

  return (
    <input
      type="text"
      className="pub-input f-mono text-xs"
      value={value === undefined || value === null ? '' : String(value)}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

const ConfigSchemaPanel: FC<ConfigSchemaPanelProps> = ({ onToast }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [schema, setSchema] = useState<ConfigSchemaSnapshot | null>(null);
  const [draftValues, setDraftValues] = useState<Record<string, unknown>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>({});
  const [showExtraCategories, setShowExtraCategories] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadSchema = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await settingsApi.getConfigSchema();
      setSchema(data);
      const initial: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(data.fields)) {
        initial[k] = f.value;
      }
      setDraftValues(initial);
    } catch (err) {
      setError(errorMessage(err, '加载 15 类配置 Schema 失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSchema();
  }, [loadSchema]);

  const dirtyEntries = useMemo(() => {
    if (!schema) return [] as Array<[string, unknown]>;
    const list: Array<[string, unknown]> = [];
    for (const [key, field] of Object.entries(schema.fields)) {
      const current = draftValues[key];
      if (!valuesEqual(current, field.value)) {
        list.push([key, current]);
      }
    }
    return list;
  }, [schema, draftValues]);

  const dirtySet = useMemo(() => new Set(dirtyEntries.map(([k]) => k)), [dirtyEntries]);

  const coreCards = useMemo(() => {
    if (!schema) return [] as Array<{ spec: CoreConfigSpec; field: ConfigSchemaField }>;
    const picked: Array<{ spec: CoreConfigSpec; field: ConfigSchemaField }> = [];
    for (const spec of CORE_CONFIG_CANDIDATES) {
      const field = schema.fields[spec.key];
      if (field) {
        picked.push({ spec, field });
      }
      if (picked.length >= 12) break;
    }
    if (picked.length < 6) {
      const pickedKeys = new Set(picked.map((p) => p.field.key));
      for (const field of Object.values(schema.fields)) {
        if (pickedKeys.has(field.key)) continue;
        picked.push({
          spec: { key: field.key, label: field.key, hint: field.description },
          field,
        });
        pickedKeys.add(field.key);
        if (picked.length >= 12) break;
      }
    }
    return picked;
  }, [schema]);

  const fieldsByCategory = useMemo(() => {
    const map = new Map<string, ConfigSchemaField[]>();
    if (!schema) return map;
    const q = searchQuery.trim().toLowerCase();
    for (const field of Object.values(schema.fields)) {
      if (q) {
        const catLabel = (CATEGORY_LABELS[field.category] || '').toLowerCase();
        const hay = `${field.key} ${field.description} ${field.category} ${catLabel}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const list = map.get(field.category) || [];
      list.push(field);
      map.set(field.category, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.key.localeCompare(b.key));
    }
    return map;
  }, [schema, searchQuery]);

  const primaryCategories = useMemo(
    () => (schema?.categories || []).filter((c) => c.primary && (fieldsByCategory.get(c.id)?.length || 0) > 0),
    [schema, fieldsByCategory]
  );

  const extraCategories = useMemo(
    () => (schema?.categories || []).filter((c) => !c.primary && (fieldsByCategory.get(c.id)?.length || 0) > 0),
    [schema, fieldsByCategory]
  );

  const handleFieldChange = (key: string, nextVal: unknown) => {
    setDraftValues((prev) => ({ ...prev, [key]: nextVal }));
  };

  const handleRevertField = (key: string) => {
    if (!schema || !schema.fields[key]) return;
    setDraftValues((prev) => ({ ...prev, [key]: schema.fields[key].value }));
  };

  const handleResetAll = () => {
    if (!schema) return;
    const initial: Record<string, unknown> = {};
    for (const [k, f] of Object.entries(schema.fields)) {
      initial[k] = f.value;
    }
    setDraftValues(initial);
    onToast('已还原全部未保存修改');
  };

  const handleSaveBatch = async () => {
    if (dirtyEntries.length === 0) return;
    setSaving(true);
    try {
      const nestedPatch = buildNestedConfigPatch(dirtyEntries);
      await settingsApi.updateConfig(nestedPatch);
      onToast(`已批量保存 ${dirtyEntries.length} 项配置改动`);
      await loadSchema();
    } catch (err) {
      onToast(`保存配置失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleCategory = (catId: string) => {
    setOpenCategories((prev) => ({ ...prev, [catId]: !prev[catId] }));
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="pub-panel animate-pulse space-y-2">
              <div className="h-3.5 w-28" style={{ background: 'var(--rule)' }} />
              <div className="h-8 w-full" style={{ background: 'var(--rule)' }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error || !schema) {
    return (
      <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
        <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          加载失败 · {error || '无配置数据'}
        </div>
        <button type="button" className="pub-btn-ghost f-mono" onClick={() => void loadSchema()}>
          <RefreshIcon size={12} /> 重试
        </button>
      </div>
    );
  }

  const isSearching = searchQuery.trim().length > 0;
  const totalMatchedFields = [...fieldsByCategory.values()].reduce((acc, arr) => acc + arr.length, 0);

  const renderCategoryAccordion = (catId: string, primary: boolean) => {
    const items = fieldsByCategory.get(catId) || [];
    const dirtyInCat = items.filter((f) => dirtySet.has(f.key)).length;
    const isOpen = isSearching || Boolean(openCategories[catId]);

    return (
      <div
        key={catId}
        style={{
          border: `1px solid ${dirtyInCat > 0 ? 'var(--signal)' : 'var(--rule)'}`,
          background: 'var(--paper-alt)',
        }}
      >
        <button
          type="button"
          className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left cursor-pointer"
          style={{ background: 'transparent', border: 0, color: 'var(--ink)' }}
          onClick={() => toggleCategory(catId)}
          aria-expanded={isOpen}
        >
          <div className="flex items-center gap-2 min-w-0">
            {isOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
            <span className="font-bold text-sm">{CATEGORY_LABELS[catId] || catId}</span>
            <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              {catId}
            </span>
            {!primary && (
              <span
                className="f-mono text-[10px] px-1.5 py-0.5"
                style={{ border: '1px solid var(--rule)', color: 'var(--ink-muted)' }}
              >
                扩展类
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0 f-mono text-xs">
            {dirtyInCat > 0 && (
              <span
                className="px-1.5 py-0.5 font-bold"
                style={{
                  border: '1px solid var(--signal)',
                  color: 'var(--signal)',
                  background: 'var(--signal-tint)',
                }}
              >
                {dirtyInCat} 项待保存
              </span>
            )}
            <span style={{ color: 'var(--ink-muted)' }}>{items.length} 项</span>
          </div>
        </button>

        {isOpen && (
          <div
            className="divide-y"
            style={{
              borderTop: '1px solid var(--rule)',
              borderColor: 'var(--rule)',
              background: 'var(--paper)',
            }}
          >
            {items.map((field) => {
              const isDirty = dirtySet.has(field.key);
              return (
                <div
                  key={field.key}
                  className="px-4 py-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                  style={{
                    borderColor: 'var(--rule)',
                    borderLeft: isDirty ? '3px solid var(--signal)' : '3px solid transparent',
                  }}
                >
                  <div className="md:col-span-7 min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <code className="f-mono text-xs font-bold break-all">{field.key}</code>
                      <span
                        className="f-mono text-[10px] px-1"
                        style={{ border: '1px solid var(--rule)', color: 'var(--ink-muted)' }}
                      >
                        {field.type}
                      </span>
                      {isDirty && (
                        <button
                          type="button"
                          className="f-mono text-[11px] underline cursor-pointer"
                          style={{ color: 'var(--signal)', background: 'transparent', border: 0 }}
                          onClick={() => handleRevertField(field.key)}
                        >
                          撤销改动
                        </button>
                      )}
                    </div>
                    {field.description && (
                      <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                        {field.description}
                      </p>
                    )}
                  </div>
                  <div className="md:col-span-5">
                    <SchemaFieldControl
                      field={field}
                      value={draftValues[field.key]}
                      onChange={(next) => handleFieldChange(field.key, next)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Action & Search Ribbon */}
      <div
        className="pub-panel flex items-center justify-between gap-3 flex-wrap"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 15,
          borderColor: dirtyEntries.length > 0 ? 'var(--signal)' : 'var(--rule-strong)',
        }}
      >
        <div className="relative flex-1 min-w-[220px]">
          <span
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--ink-muted)' }}
          >
            <SearchIcon size={14} />
          </span>
          <input
            type="text"
            className="pub-input f-mono text-xs"
            style={{ paddingLeft: '30px' }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="实时检索配置键名、说明或 15 类分类（如 max_turns、compression、timeout）..."
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="f-mono text-[11px] px-2 py-1 inline-flex items-center gap-1"
            style={{ border: '1px solid var(--rule)', color: 'var(--ink-muted)', background: 'var(--paper)' }}
          >
            <ShieldIcon size={12} />
            已硬屏蔽 {schema.filteredCount} 项敏感密钥字段
          </span>

          {dirtyEntries.length > 0 && (
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              disabled={saving}
              onClick={handleResetAll}
            >
              还原 ({dirtyEntries.length})
            </button>
          )}

          <button
            type="button"
            className="pub-btn-primary f-mono"
            style={{ minHeight: '34px', padding: '6px 14px' }}
            disabled={dirtyEntries.length === 0 || saving}
            onClick={() => void handleSaveBatch()}
          >
            {saving ? '保存中...' : `保存改动${dirtyEntries.length > 0 ? ` (${dirtyEntries.length})` : ''}`}
          </button>
        </div>
      </div>

      {/* Section A: High-Frequency Core Cards */}
      {!isSearching && coreCards.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="f-serif font-bold text-base m-0">高频核心配置精选</h3>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                最常用的核心运行参数，与下方全量 15 类表单同步，改动后统一点击右上角「保存改动」。
              </p>
            </div>
            <span className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              {coreCards.length} 项精选
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {coreCards.map(({ spec, field }) => {
              const isDirty = dirtySet.has(field.key);
              return (
                <div
                  key={field.key}
                  className="pub-panel space-y-2.5 flex flex-col justify-between"
                  style={{
                    borderColor: isDirty ? 'var(--signal)' : 'var(--rule)',
                    background: isDirty ? 'var(--signal-tint)' : 'var(--paper-alt)',
                  }}
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm">{spec.label}</span>
                      {isDirty && (
                        <button
                          type="button"
                          className="f-mono text-[11px] underline cursor-pointer"
                          style={{ color: 'var(--signal)', background: 'transparent', border: 0 }}
                          onClick={() => handleRevertField(field.key)}
                        >
                          撤销
                        </button>
                      )}
                    </div>
                    <code className="f-mono text-[11px] block break-all" style={{ color: 'var(--ink-muted)' }}>
                      {field.key}
                    </code>
                    <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                      {spec.hint || field.description}
                    </p>
                  </div>
                  <div>
                    <SchemaFieldControl
                      field={field}
                      value={draftValues[field.key]}
                      onChange={(next) => handleFieldChange(field.key, next)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Section B: Official 15 Categories + Searchable Accordion */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="f-serif font-bold text-base m-0">
              {isSearching ? `检索结果（命中 ${totalMatchedFields} 项）` : '15 大官方配置分类（Schema 驱动）'}
            </h3>
            <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
              所有含密钥、口令与凭据特征的字段已由后端递归剔除，亦不提供裸改 config.yaml 入口。
            </p>
          </div>
          {!isSearching && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="pub-btn-ghost f-mono"
                style={{ minHeight: '28px', padding: '3px 10px' }}
                onClick={() => {
                  const allOpen = primaryCategories.every((c) => openCategories[c.id]);
                  const next: Record<string, boolean> = {};
                  for (const c of primaryCategories) next[c.id] = !allOpen;
                  setOpenCategories(next);
                }}
              >
                {primaryCategories.every((c) => openCategories[c.id]) ? '全部折叠' : '展开 15 类'}
              </button>
            </div>
          )}
        </div>

        {totalMatchedFields === 0 ? (
          <div className="pub-panel f-mono text-xs text-center py-6" style={{ color: 'var(--ink-muted)' }}>
            未找到匹配「{searchQuery}」的配置项。
          </div>
        ) : (
          <div className="space-y-2">
            {primaryCategories.map((cat) => renderCategoryAccordion(cat.id, true))}

            {extraCategories.length > 0 && (
              <div className="pt-2 space-y-2">
                {!isSearching && (
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono w-full justify-between"
                    onClick={() => setShowExtraCategories((prev) => !prev)}
                  >
                    <span>更多扩展分类（{extraCategories.length} 类）</span>
                    {showExtraCategories ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                  </button>
                )}
                {(isSearching || showExtraCategories) &&
                  extraCategories.map((cat) => renderCategoryAccordion(cat.id, false))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};

// ============================================================================
// Sub-tab 3: Messaging Platforms (Independent Async), Pairing & Safe Webhooks
// ============================================================================

interface ChannelsPairingWebhooksPanelProps {
  onToast: (msg: string) => void;
  requestQqbotConfirm: (req: QqbotGuardRequest) => void;
  qqbotGuardOpen: boolean;
}

const ChannelsPairingWebhooksPanel: FC<ChannelsPairingWebhooksPanelProps> = ({
  onToast,
  requestQqbotConfirm,
  qqbotGuardOpen,
}) => {
  // 3 COMPLETELY INDEPENDENT concurrent states so slow platform probing NEVER blocks Pairing or Webhooks!
  const [platformsLoading, setPlatformsLoading] = useState(true);
  const [platformsSnap, setPlatformsSnap] = useState<MessagingPlatformsSnapshot | null>(null);
  const [platformsError, setPlatformsError] = useState<string | null>(null);
  const [platformFilter, setPlatformFilter] = useState<'active' | 'all'>('active');
  const [platformQuery, setPlatformQuery] = useState('');
  const [expandedPlatformId, setExpandedPlatformId] = useState<string | null>(null);
  const [platformEnvDrafts, setPlatformEnvDrafts] = useState<Record<string, Record<string, string>>>({});
  const [platformClearDrafts, setPlatformClearDrafts] = useState<Record<string, string[]>>({});
  const [savingPlatformId, setSavingPlatformId] = useState<string | null>(null);
  const [testingPlatformId, setTestingPlatformId] = useState<string | null>(null);
  const [platformTestResults, setPlatformTestResults] = useState<Record<string, PlatformTestResult>>({});

  // Pairing independent state
  const [pairingLoading, setPairingLoading] = useState(true);
  const [pairingSnap, setPairingSnap] = useState<PairingSnapshot | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [manualPairPlatform, setManualPairPlatform] = useState('');
  const [manualPairCode, setManualPairCode] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [confirmClearPending, setConfirmClearPending] = useState(false);
  const [confirmRevokeKey, setConfirmRevokeKey] = useState<string | null>(null);

  // Webhooks independent state
  const [webhooksLoading, setWebhooksLoading] = useState(true);
  const [webhooksSnap, setWebhooksSnap] = useState<WebhooksSnapshot | null>(null);
  const [webhooksError, setWebhooksError] = useState<string | null>(null);
  const [togglingWebhookMaster, setTogglingWebhookMaster] = useState(false);
  const [showWebhookForm, setShowWebhookForm] = useState(false);
  const [whName, setWhName] = useState('');
  const [whDesc, setWhDesc] = useState('');
  const [whEvents, setWhEvents] = useState('');
  const [whSignature, setWhSignature] = useState<'generic' | 'github' | 'gitlab' | 'linear'>('generic');
  const [whDeliver, setWhDeliver] = useState('log');
  const [whPrompt, setWhPrompt] = useState('');
  const [whSecret, setWhSecret] = useState('');
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [confirmDeleteWebhook, setConfirmDeleteWebhook] = useState<string | null>(null);
  const [busyWebhookName, setBusyWebhookName] = useState<string | null>(null);

  const loadPlatforms = useCallback(async () => {
    setPlatformsLoading(true);
    setPlatformsError(null);
    try {
      const data = await settingsApi.getMessagingPlatforms();
      setPlatformsSnap(data);
    } catch (err) {
      setPlatformsError(errorMessage(err, '探测消息通道失败'));
    } finally {
      setPlatformsLoading(false);
    }
  }, []);

  const loadPairing = useCallback(async () => {
    setPairingLoading(true);
    setPairingError(null);
    try {
      const data = await settingsApi.getPairing();
      setPairingSnap(data);
    } catch (err) {
      setPairingError(errorMessage(err, '加载配对列表失败'));
    } finally {
      setPairingLoading(false);
    }
  }, []);

  const loadWebhooks = useCallback(async () => {
    setWebhooksLoading(true);
    setWebhooksError(null);
    try {
      const data = await settingsApi.getWebhooks();
      setWebhooksSnap(data);
    } catch (err) {
      setWebhooksError(errorMessage(err, '加载 Webhook 失败'));
    } finally {
      setWebhooksLoading(false);
    }
  }, []);

  // Fire all 3 concurrently and independently!
  useEffect(() => {
    void loadPlatforms();
    void loadPairing();
    void loadWebhooks();
  }, [loadPlatforms, loadPairing, loadWebhooks]);

  useEffect(() => {
    if (qqbotGuardOpen) return;
    if (!showWebhookForm && !expandedPlatformId && !confirmDeleteWebhook) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDeleteWebhook) setConfirmDeleteWebhook(null);
        else if (showWebhookForm) setShowWebhookForm(false);
        else if (expandedPlatformId) setExpandedPlatformId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [qqbotGuardOpen, showWebhookForm, expandedPlatformId, confirmDeleteWebhook]);

  const executePlatformUpdate = async (
    platform: MessagingPlatformItem,
    payload: { enabled?: boolean; env?: Record<string, string>; clear_env?: string[] },
    confirmPlatform?: string
  ) => {
    setSavingPlatformId(platform.id);
    try {
      const res = await settingsApi.updateMessagingPlatform(platform.id, {
        ...payload,
        ...(confirmPlatform ? { confirmPlatform } : {}),
      });
      onToast(
        res.hot_served
          ? `通道「${platform.name}」已热更新生效`
          : `通道「${platform.name}」配置已保存`
      );
      setPlatformEnvDrafts((prev) => ({ ...prev, [platform.id]: {} }));
      setPlatformClearDrafts((prev) => ({ ...prev, [platform.id]: [] }));
      await loadPlatforms();
    } catch (err) {
      onToast(`更新通道失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingPlatformId(null);
    }
  };

  const handleTogglePlatform = (platform: MessagingPlatformItem) => {
    const nextEnabled = !platform.enabled;
    if (isQqbotEntity(platform.id)) {
      requestQqbotConfirm({
        title: nextEnabled ? '确认启用 QQBot 消息通道？' : '确认停用 QQBot 消息通道？',
        description:
          'QQBot 是当前在线生产通道。修改其启用状态将实时作用于网关适配器，请输入确认口令后继续。',
        targetLabel: `messaging platform · ${platform.id}`,
        confirmLabel: nextEnabled ? '确认启用 QQBot' : '确认停用 QQBot',
        onConfirm: async () => {
          await executePlatformUpdate(platform, { enabled: nextEnabled }, QQBOT_CONFIRM_WORD);
        },
      });
      return;
    }
    void executePlatformUpdate(platform, { enabled: nextEnabled });
  };

  const handleSavePlatformEnv = (platform: MessagingPlatformItem) => {
    const rawDraft = platformEnvDrafts[platform.id] || {};
    const envToSend: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawDraft)) {
      if (v.trim()) envToSend[k] = v.trim();
    }
    const clearList = platformClearDrafts[platform.id] || [];
    if (Object.keys(envToSend).length === 0 && clearList.length === 0) {
      onToast('未填写新的凭据或待清除项');
      return;
    }
    const payload = {
      ...(Object.keys(envToSend).length > 0 ? { env: envToSend } : {}),
      ...(clearList.length > 0 ? { clear_env: clearList } : {}),
    };
    const touchesQqbot =
      isQqbotEntity(platform.id) ||
      Object.keys(envToSend).some(isQqbotEnvKey) ||
      clearList.some(isQqbotEnvKey);
    if (touchesQqbot) {
      requestQqbotConfirm({
        title: '确认修改 QQBot 通道凭据？',
        description: '覆盖或清除 QQBot 凭据可能导致现有 QQBot 连接中断。请输入确认口令后执行。',
        targetLabel: `messaging platform · ${platform.id}`,
        confirmLabel: '确认更新 QQBot',
        onConfirm: async () => {
          await executePlatformUpdate(platform, payload, QQBOT_CONFIRM_WORD);
        },
      });
      return;
    }
    void executePlatformUpdate(platform, payload);
  };

  const handleTestPlatform = async (platform: MessagingPlatformItem) => {
    setTestingPlatformId(platform.id);
    try {
      const res = await settingsApi.testMessagingPlatform(platform.id);
      setPlatformTestResults((prev) => ({ ...prev, [platform.id]: res }));
      onToast(res.ok ? `「${platform.name}」连通正常` : `「${platform.name}」连通检测异常`);
    } catch (err) {
      onToast(`通道测试失败：${errorMessage(err, '请求超时或异常')}`);
    } finally {
      setTestingPlatformId(null);
    }
  };

  const handleApprovePairing = async (platform: string, code?: string, requestId?: string) => {
    setPairingBusy(true);
    try {
      await settingsApi.approvePairing({
        platform,
        ...(code ? { code } : {}),
        ...(requestId ? { request_id: requestId } : {}),
      });
      setManualPairCode('');
      onToast('已批准配对请求');
      await loadPairing();
    } catch (err) {
      onToast(`批准失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleRevokePairing = async (platform: string, userId: string) => {
    setPairingBusy(true);
    try {
      await settingsApi.revokePairing({ platform, user_id: userId });
      setConfirmRevokeKey(null);
      onToast('已撤销该用户配对权限');
      await loadPairing();
    } catch (err) {
      onToast(`撤销失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleClearPendingPairing = async () => {
    setPairingBusy(true);
    try {
      const res = await settingsApi.clearPendingPairing();
      setConfirmClearPending(false);
      onToast(`已清空待审批队列${typeof res.cleared === 'number' ? `（${res.cleared} 条）` : ''}`);
      await loadPairing();
    } catch (err) {
      onToast(`清空失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleToggleWebhooksMaster = async () => {
    if (!webhooksSnap) return;
    const nextEnabled = !webhooksSnap.enabled;
    setTogglingWebhookMaster(true);
    try {
      const res = await settingsApi.setWebhooksEnabled(nextEnabled);
      onToast(
        nextEnabled
          ? res.hot_served
            ? 'Webhook 通道已热启用（网关零重启）'
            : 'Webhook 通道已开启'
          : 'Webhook 通道已停用（网关零重启）'
      );
      await loadWebhooks();
    } catch (err) {
      onToast(`切换 Webhook 总开关失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setTogglingWebhookMaster(false);
    }
  };

  const handleCreateWebhook = async () => {
    const cleanName = whName.trim().toLowerCase();
    if (!WEBHOOK_NAME_CLIENT_RE.test(cleanName)) {
      onToast('订阅名称仅支持小写字母、数字、下划线和连字符');
      return;
    }
    setCreatingWebhook(true);
    try {
      const events = whEvents
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await settingsApi.createWebhook({
        name: cleanName,
        description: whDesc.trim() || undefined,
        events,
        signature: whSignature,
        deliver: whDeliver.trim() || 'log',
        prompt: whPrompt.trim() || undefined,
        secret: whSecret.trim() || undefined,
      });
      setShowWebhookForm(false);
      setWhName('');
      setWhDesc('');
      setWhEvents('');
      setWhPrompt('');
      setWhSecret('');
      onToast(`Webhook「${cleanName}」已创建`);
      await loadWebhooks();
    } catch (err) {
      onToast(`创建 Webhook 失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setCreatingWebhook(false);
    }
  };

  const handleToggleSingleWebhook = async (name: string, enabled: boolean) => {
    setBusyWebhookName(name);
    try {
      await settingsApi.toggleWebhookEnabled(name, enabled);
      onToast(`Webhook「${name}」已${enabled ? '启用' : '停用'}`);
      await loadWebhooks();
    } catch (err) {
      onToast(`操作失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setBusyWebhookName(null);
    }
  };

  const handleDeleteWebhook = async (name: string) => {
    setBusyWebhookName(name);
    try {
      await settingsApi.deleteWebhook(name);
      setConfirmDeleteWebhook(null);
      onToast(`已删除 Webhook「${name}」`);
      await loadWebhooks();
    } catch (err) {
      onToast(`删除失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setBusyWebhookName(null);
    }
  };

  const filteredPlatforms = useMemo(() => {
    const list = platformsSnap?.platforms || [];
    const q = platformQuery.trim().toLowerCase();
    return list
      .filter((p) => {
        if (platformFilter === 'active' && !p.configured && !p.enabled && !isQqbotEntity(p.id)) {
          return false;
        }
        if (q) {
          return `${p.id} ${p.name} ${p.description} ${p.state}`.toLowerCase().includes(q);
        }
        return true;
      })
      .sort((a, b) => {
        if (isQqbotEntity(a.id) !== isQqbotEntity(b.id)) return isQqbotEntity(a.id) ? -1 : 1;
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        if (a.configured !== b.configured) return a.configured ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }, [platformsSnap, platformFilter, platformQuery]);

  return (
    <div className="space-y-6">
      {/* Independent Section 1: Pairing & Webhooks (Render immediately without waiting for slow platform probe!) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Pairing Panel */}
        <section className="pub-panel space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="f-serif font-bold text-base m-0">通道配对审批（Pairing）</h3>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                审批外部通道用户绑定请求或撤销既有访问授权。
              </p>
            </div>
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 8px' }}
              onClick={() => void loadPairing()}
            >
              <RefreshIcon size={12} /> 刷新
            </button>
          </div>

          {pairingLoading ? (
            <div className="space-y-2 animate-pulse">
              <div className="h-8 w-full" style={{ background: 'var(--rule)' }} />
              <div className="h-8 w-3/4" style={{ background: 'var(--rule)' }} />
            </div>
          ) : pairingError ? (
            <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
              加载失败：{pairingError}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Quick manual approve */}
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="text"
                  className="pub-input f-mono text-xs"
                  style={{ flex: '1 1 100px' }}
                  value={manualPairPlatform}
                  onChange={(e) => setManualPairPlatform(e.target.value)}
                  placeholder="通道 (如 telegram)"
                />
                <input
                  type="text"
                  className="pub-input f-mono text-xs"
                  style={{ flex: '1 1 110px' }}
                  value={manualPairCode}
                  onChange={(e) => setManualPairCode(e.target.value)}
                  placeholder="配对码"
                />
                <button
                  type="button"
                  className="pub-btn-primary f-mono"
                  style={{ minHeight: '34px', padding: '5px 12px' }}
                  disabled={pairingBusy || !manualPairPlatform.trim() || !manualPairCode.trim()}
                  onClick={() => void handleApprovePairing(manualPairPlatform.trim(), manualPairCode.trim())}
                >
                  批准
                </button>
              </div>

              {/* Pending list */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="f-mono text-xs font-bold" style={{ color: 'var(--ink-muted)' }}>
                    待审批 ({pairingSnap?.pending.length || 0})
                  </span>
                  {(pairingSnap?.pending.length || 0) > 0 &&
                    (confirmClearPending ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="pub-btn-danger f-mono"
                          style={{ minHeight: '24px', padding: '2px 8px' }}
                          disabled={pairingBusy}
                          onClick={() => void handleClearPendingPairing()}
                        >
                          确认清空
                        </button>
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '24px', padding: '2px 8px' }}
                          onClick={() => setConfirmClearPending(false)}
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="f-mono text-[11px] underline cursor-pointer"
                        style={{ color: 'var(--signal)', background: 'transparent', border: 0 }}
                        onClick={() => setConfirmClearPending(true)}
                      >
                        清空待审批
                      </button>
                    ))}
                </div>
                {(pairingSnap?.pending || []).length === 0 ? (
                  <div className="f-mono text-xs py-2" style={{ color: 'var(--ink-muted)' }}>
                    暂无待审批配对请求
                  </div>
                ) : (
                  (pairingSnap?.pending || []).map((item) => (
                    <div
                      key={`${item.platform}:${item.request_id || item.code}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 f-mono text-xs"
                      style={{ background: 'var(--paper)', border: '1px solid var(--rule)' }}
                    >
                      <div className="min-w-0">
                        <strong>{item.platform}</strong> · {item.user_name || item.user_id || '新用户'} ·{' '}
                        <code style={{ color: 'var(--signal)' }}>{item.code || item.request_id}</code>
                      </div>
                      <button
                        type="button"
                        className="pub-btn-primary f-mono"
                        style={{ minHeight: '26px', padding: '2px 10px' }}
                        disabled={pairingBusy}
                        onClick={() =>
                          void handleApprovePairing(
                            item.platform,
                            item.code || undefined,
                            item.request_id || undefined
                          )
                        }
                      >
                        批准
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Approved list */}
              <div className="space-y-1.5">
                <span className="f-mono text-xs font-bold block" style={{ color: 'var(--ink-muted)' }}>
                  已批准用户 ({pairingSnap?.approved.length || 0})
                </span>
                {(pairingSnap?.approved || []).length === 0 ? (
                  <div className="f-mono text-xs py-1" style={{ color: 'var(--ink-muted)' }}>
                    暂无已批准配对用户
                  </div>
                ) : (
                  (pairingSnap?.approved || []).map((item) => {
                    const rowKey = `${item.platform}:${item.user_id}`;
                    return (
                      <div
                        key={rowKey}
                        className="flex items-center justify-between gap-2 px-3 py-2 f-mono text-xs"
                        style={{ background: 'var(--paper)', border: '1px solid var(--rule)' }}
                      >
                        <div className="min-w-0 truncate">
                          <strong>{item.platform}</strong> · {item.user_name || item.user_id}
                        </div>
                        {confirmRevokeKey === rowKey ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              className="pub-btn-danger f-mono"
                              style={{ minHeight: '24px', padding: '2px 8px' }}
                              disabled={pairingBusy}
                              onClick={() => void handleRevokePairing(item.platform, item.user_id)}
                            >
                              确认撤销
                            </button>
                            <button
                              type="button"
                              className="pub-btn-ghost f-mono"
                              style={{ minHeight: '24px', padding: '2px 8px' }}
                              onClick={() => setConfirmRevokeKey(null)}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '24px', padding: '2px 8px' }}
                            onClick={() => setConfirmRevokeKey(rowKey)}
                          >
                            撤销
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* Webhooks Panel (Gateway-Safe) */}
        <section className="pub-panel space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="f-serif font-bold text-base m-0">Webhook 订阅</h3>
              <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                开关走平台热调和路径，不重启网关进程，零中断在线通道。
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {webhooksSnap && (
                <button
                  type="button"
                  className="pub-btn-ghost f-mono"
                  style={{ minHeight: '28px', padding: '2px 10px' }}
                  data-active={webhooksSnap.enabled ? 'true' : 'false'}
                  disabled={togglingWebhookMaster}
                  onClick={() => void handleToggleWebhooksMaster()}
                >
                  {togglingWebhookMaster
                    ? '切换中...'
                    : webhooksSnap.enabled
                      ? '● 总开关已开启'
                      : '○ 总开关已关闭'}
                </button>
              )}
              <button
                type="button"
                className="pub-btn-primary f-mono"
                style={{ minHeight: '28px', padding: '2px 10px' }}
                onClick={() => setShowWebhookForm((prev) => !prev)}
              >
                <PlusIcon size={12} /> 新建
              </button>
            </div>
          </div>

          {webhooksLoading ? (
            <div className="space-y-2 animate-pulse">
              <div className="h-8 w-full" style={{ background: 'var(--rule)' }} />
              <div className="h-8 w-2/3" style={{ background: 'var(--rule)' }} />
            </div>
          ) : webhooksError ? (
            <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
              加载失败：{webhooksError}
            </div>
          ) : (
            <div className="space-y-3">
              {webhooksSnap?.base_url && (
                <div className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  接收基址：<code>{webhooksSnap.base_url}</code>
                </div>
              )}

              {showWebhookForm && (
                <div
                  className="p-3 space-y-2.5"
                  style={{ background: 'var(--paper)', border: '1.5px solid var(--rule-strong)' }}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      className="pub-input f-mono text-xs"
                      value={whName}
                      onChange={(e) => setWhName(e.target.value)}
                      placeholder="名称 (如 github-ci)"
                    />
                    <select
                      className="pub-input f-mono text-xs"
                      value={whSignature}
                      onChange={(e) =>
                        setWhSignature(e.target.value as 'generic' | 'github' | 'gitlab' | 'linear')
                      }
                    >
                      <option value="generic">generic 签名</option>
                      <option value="github">github 签名</option>
                      <option value="gitlab">gitlab 签名</option>
                      <option value="linear">linear 签名</option>
                    </select>
                    <input
                      type="text"
                      className="pub-input f-mono text-xs"
                      value={whEvents}
                      onChange={(e) => setWhEvents(e.target.value)}
                      placeholder="事件类型（逗号分隔，如 push,release）"
                    />
                    <input
                      type="text"
                      className="pub-input f-mono text-xs"
                      value={whDeliver}
                      onChange={(e) => setWhDeliver(e.target.value)}
                      placeholder="投递目标 (默认 log)"
                    />
                  </div>
                  <input
                    type="text"
                    className="pub-input f-mono text-xs"
                    value={whDesc}
                    onChange={(e) => setWhDesc(e.target.value)}
                    placeholder="描述（可选）"
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    className="pub-input f-mono text-xs"
                    value={whSecret}
                    onChange={(e) => setWhSecret(e.target.value)}
                    placeholder="自定义签名密钥（只写不回显，留空自动生成）"
                  />
                  <textarea
                    rows={2}
                    className="pub-input f-mono text-xs"
                    value={whPrompt}
                    onChange={(e) => setWhPrompt(e.target.value)}
                    placeholder="触发提示词模板（可选）"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      onClick={() => setShowWebhookForm(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="pub-btn-primary f-mono"
                      style={{ minHeight: '30px', padding: '4px 12px' }}
                      disabled={creatingWebhook}
                      onClick={() => void handleCreateWebhook()}
                    >
                      {creatingWebhook ? '创建中...' : '创建订阅'}
                    </button>
                  </div>
                </div>
              )}

              {(webhooksSnap?.subscriptions || []).length === 0 ? (
                <div className="f-mono text-xs py-2" style={{ color: 'var(--ink-muted)' }}>
                  暂无 Webhook 订阅条目
                </div>
              ) : (
                <div className="space-y-2">
                  {(webhooksSnap?.subscriptions || []).map((sub) => (
                    <div
                      key={sub.name}
                      className="p-3 space-y-1.5"
                      style={{ background: 'var(--paper)', border: '1px solid var(--rule)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0">
                          <code className="f-mono text-xs font-bold">{sub.name}</code>
                          <span
                            className="f-mono text-[10px] px-1.5 py-0.5"
                            style={{ border: '1px solid var(--rule)', color: 'var(--ink-muted)' }}
                          >
                            {sub.signature}
                          </span>
                          {sub.secret_set && (
                            <span className="f-mono text-[10px]" style={{ color: 'var(--ok)' }}>
                              已设签名密钥
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '24px', padding: '1px 8px' }}
                            data-active={sub.enabled ? 'true' : 'false'}
                            disabled={busyWebhookName === sub.name}
                            onClick={() => void handleToggleSingleWebhook(sub.name, !sub.enabled)}
                          >
                            {sub.enabled ? '启用' : '停用'}
                          </button>
                          {confirmDeleteWebhook === sub.name ? (
                            <>
                              <button
                                type="button"
                                className="pub-btn-danger f-mono"
                                style={{ minHeight: '24px', padding: '1px 8px' }}
                                disabled={busyWebhookName === sub.name}
                                onClick={() => void handleDeleteWebhook(sub.name)}
                              >
                                确认删
                              </button>
                              <button
                                type="button"
                                className="pub-btn-ghost f-mono"
                                style={{ minHeight: '24px', padding: '1px 8px' }}
                                onClick={() => setConfirmDeleteWebhook(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="pub-btn-icon-sm"
                              aria-label={`删除 ${sub.name}`}
                              onClick={() => setConfirmDeleteWebhook(sub.name)}
                            >
                              <TrashIcon size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                      {sub.url && (
                        <div className="flex items-center gap-1.5 f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          <span className="truncate">{sub.url}</span>
                          <button
                            type="button"
                            className="pub-btn-icon-sm shrink-0"
                            title="复制 Webhook URL"
                            onClick={() => {
                              void navigator.clipboard?.writeText(sub.url);
                              onToast('已复制 Webhook 地址');
                            }}
                          >
                            <CopyIcon size={11} />
                          </button>
                        </div>
                      )}
                      {(sub.events.length > 0 || sub.deliver) && (
                        <div className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          投递：{sub.deliver}
                          {sub.events.length > 0 ? ` · 事件：${sub.events.join(', ')}` : ''}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Independent Section 2: Messaging Platforms (15s timeout, independent skeleton & graceful degradation) */}
      <section className="pub-panel space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="f-serif font-bold text-base m-0">消息通道状态与凭据</h3>
            <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--ink-muted)' }}>
              独立异步探测（15 秒超时降级，绝不阻塞上方配对与 Webhook）；修改 QQBot 通道强制二次确认。
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
              data-active={platformFilter === 'active' ? 'true' : 'false'}
              onClick={() => setPlatformFilter('active')}
            >
              已配置 / 活跃
            </button>
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
              data-active={platformFilter === 'all' ? 'true' : 'false'}
              onClick={() => setPlatformFilter('all')}
            >
              全部通道 ({platformsSnap?.platforms.length || 0})
            </button>
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '28px', padding: '2px 10px' }}
              disabled={platformsLoading}
              onClick={() => void loadPlatforms()}
            >
              <RefreshIcon size={12} /> {platformsLoading ? '探测中...' : '重新探测'}
            </button>
          </div>
        </div>

        <div className="relative">
          <span
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--ink-muted)' }}
          >
            <SearchIcon size={14} />
          </span>
          <input
            type="text"
            className="pub-input f-mono text-xs"
            style={{ paddingLeft: '30px' }}
            value={platformQuery}
            onChange={(e) => setPlatformQuery(e.target.value)}
            placeholder="筛选消息通道（如 qqbot、telegram、discord、slack）..."
          />
        </div>

        {platformsLoading ? (
          <div className="space-y-3" aria-busy="true" aria-label="正在探测消息通道状态">
            <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
              正在异步探测各消息通道运行状态（可能需要数秒，不影响上方配对与 Webhook 操作）...
            </div>
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="p-3.5 animate-pulse space-y-2"
                style={{ background: 'var(--paper)', border: '1px solid var(--rule)' }}
              >
                <div className="flex justify-between">
                  <div className="h-4 w-36" style={{ background: 'var(--rule)' }} />
                  <div className="h-6 w-24" style={{ background: 'var(--rule)' }} />
                </div>
                <div className="h-3 w-2/3" style={{ background: 'var(--rule)' }} />
              </div>
            ))}
          </div>
        ) : platformsError || platformsSnap?.degraded ? (
          <div
            className="p-4 space-y-2.5"
            style={{ background: 'var(--signal-tint)', border: '1px solid var(--signal)' }}
          >
            <div className="f-mono text-xs font-bold flex items-center gap-1.5" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={14} />
              <span>通道探测暂时不可用（已优雅降级）</span>
            </div>
            <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
              {platformsError || platformsSnap?.detail || '上游通道探测超时，上方配对审批与 Webhook 仍可正常使用。'}
            </p>
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              onClick={() => void loadPlatforms()}
            >
              <RefreshIcon size={12} /> 重新探测通道
            </button>
          </div>
        ) : filteredPlatforms.length === 0 ? (
          <div className="f-mono text-xs text-center py-5" style={{ color: 'var(--ink-muted)' }}>
            当前筛选条件下无匹配通道，可切换至「全部通道」查看。
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredPlatforms.map((platform) => {
              const isQq = isQqbotEntity(platform.id);
              const isExpanded = expandedPlatformId === platform.id;
              const testRes = platformTestResults[platform.id];
              const statusColor = platformStatusColor(platform.state, platform.enabled);
              const envDraft = platformEnvDrafts[platform.id] || {};
              const clearDraft = platformClearDrafts[platform.id] || [];

              return (
                <div
                  key={platform.id}
                  className="p-3.5 space-y-3"
                  style={{
                    background: isQq ? 'var(--signal-tint)' : 'var(--paper)',
                    border: `1px solid ${isQq ? 'var(--signal)' : 'var(--rule)'}`,
                  }}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="w-2 h-2 rounded-full inline-block shrink-0"
                          style={{ background: statusColor }}
                        />
                        <span className="font-bold text-sm">{platform.name}</span>
                        <code className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {platform.id}
                        </code>
                        <span
                          className="f-mono text-[11px] px-1.5 py-0.5"
                          style={{
                            border: `1px solid ${statusColor}`,
                            color: statusColor,
                            background: 'var(--paper)',
                          }}
                        >
                          {platformStateLabel(platform.state, platform.enabled)}
                        </span>
                        {isQq && (
                          <span
                            className="f-mono text-[11px] font-bold px-1.5 py-0.5 inline-flex items-center gap-1"
                            style={{
                              border: '1px solid var(--signal)',
                              color: 'var(--signal)',
                              background: 'var(--paper)',
                            }}
                          >
                            <ShieldIcon size={11} alert /> QQBot 护栏保护
                          </span>
                        )}
                      </div>
                      {platform.description && (
                        <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                          {platform.description}
                        </p>
                      )}
                      {platform.error_message && (
                        <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
                          {platform.error_message}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        className={isQq && platform.enabled ? 'pub-btn-danger f-mono' : 'pub-btn-ghost f-mono'}
                        style={{ minHeight: '28px', padding: '2px 10px' }}
                        data-active={!isQq && platform.enabled ? 'true' : 'false'}
                        disabled={savingPlatformId === platform.id}
                        onClick={() => handleTogglePlatform(platform)}
                      >
                        {savingPlatformId === platform.id
                          ? '处理中...'
                          : platform.enabled
                            ? '停用通道'
                            : '启用通道'}
                      </button>
                      <button
                        type="button"
                        className="pub-btn-ghost f-mono"
                        style={{ minHeight: '28px', padding: '2px 10px' }}
                        disabled={testingPlatformId === platform.id}
                        onClick={() => void handleTestPlatform(platform)}
                      >
                        {testingPlatformId === platform.id ? '测试中...' : '测试连通性'}
                      </button>
                      {platform.env_vars.length > 0 && (
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '2px 10px' }}
                          onClick={() =>
                            setExpandedPlatformId(isExpanded ? null : platform.id)
                          }
                        >
                          <KeyIcon size={12} /> {isExpanded ? '收起凭据' : `配置凭据 (${platform.env_vars.length})`}
                        </button>
                      )}
                    </div>
                  </div>

                  {testRes && (
                    <div className="inst-panel f-mono text-xs flex items-center justify-between gap-2 flex-wrap">
                      <span style={{ color: testRes.ok ? 'var(--inst-ok)' : 'var(--inst-led)' }}>
                        {testRes.ok ? '● 通道探测通过' : '▲ 通道探测失败'}
                        {testRes.state ? ` · ${testRes.state}` : ''}
                        {testRes.message ? ` · ${testRes.message}` : ''}
                      </span>
                      {testRes.auth_posture && (
                        <span style={{ color: 'var(--inst-muted)' }}>
                          授权模式：{testRes.auth_posture}
                        </span>
                      )}
                    </div>
                  )}

                  {isExpanded && platform.env_vars.length > 0 && (
                    <div
                      className="p-3 space-y-3"
                      style={{ background: 'var(--paper-alt)', border: '1px solid var(--rule)' }}
                    >
                      <div className="f-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        所有通道凭据均为只写不回显模式，留空将保持原值不变。
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {platform.env_vars.map((ev) => {
                          const markedClear = clearDraft.includes(ev.key);
                          return (
                            <div key={ev.key} className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <code className="f-mono text-xs font-bold">{ev.key}</code>
                                <span
                                  className="f-mono text-[10px]"
                                  style={{ color: ev.is_set ? 'var(--ok)' : 'var(--ink-muted)' }}
                                >
                                  {ev.is_set ? `已配置 ${ev.redacted_value}` : '未设置'}
                                </span>
                              </div>
                              <input
                                type="password"
                                autoComplete="new-password"
                                disabled={markedClear}
                                className="pub-input f-mono text-xs"
                                value={envDraft[ev.key] || ''}
                                onChange={(e) =>
                                  setPlatformEnvDrafts((prev) => ({
                                    ...prev,
                                    [platform.id]: {
                                      ...(prev[platform.id] || {}),
                                      [ev.key]: e.target.value,
                                    },
                                  }))
                                }
                                placeholder={
                                  markedClear
                                    ? '将在保存时清除该项'
                                    : ev.is_set
                                      ? '输入新值覆盖（只写不回显）'
                                      : ev.prompt || '输入值'
                                }
                              />
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                  {ev.description || ev.prompt}
                                </span>
                                {ev.is_set && !ev.required && (
                                  <label className="f-mono text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0">
                                    <input
                                      type="checkbox"
                                      checked={markedClear}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setPlatformClearDrafts((prev) => {
                                          const cur = prev[platform.id] || [];
                                          const next = checked
                                            ? [...new Set([...cur, ev.key])]
                                            : cur.filter((k) => k !== ev.key);
                                          return { ...prev, [platform.id]: next };
                                        });
                                      }}
                                    />
                                    <span style={{ color: 'var(--signal)' }}>清除</span>
                                  </label>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          onClick={() => setExpandedPlatformId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className={isQq ? 'pub-btn-danger f-mono' : 'pub-btn-primary f-mono'}
                          style={{ minHeight: '32px', padding: '5px 14px' }}
                          disabled={savingPlatformId === platform.id}
                          onClick={() => handleSavePlatformEnv(platform)}
                        >
                          {savingPlatformId === platform.id ? '保存中...' : '保存通道凭据'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

// ============================================================================
// Sub-tab 4: .env Secrets (Strict Write-Only, No Reveal, QQ_* Guard)
// ============================================================================

interface EnvSecretsPanelProps {
  onToast: (msg: string) => void;
  requestQqbotConfirm: (req: QqbotGuardRequest) => void;
  qqbotGuardOpen: boolean;
}

const EnvSecretsPanel: FC<EnvSecretsPanelProps> = ({
  onToast,
  requestQqbotConfirm,
  qqbotGuardOpen,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snap, setSnap] = useState<EnvVarsSnapshot | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [onlySet, setOnlySet] = useState(false);

  // Add new / overwrite custom env drawer
  const [showAddForm, setShowAddForm] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);

  // Inline row overwrite & delete confirm
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const loadEnv = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await settingsApi.getEnvVars();
      setSnap(data);
    } catch (err) {
      setError(errorMessage(err, '加载 .env 变量列表失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEnv();
  }, [loadEnv]);

  useEffect(() => {
    if (qqbotGuardOpen) return;
    if (!showAddForm && !editingKey && !confirmDeleteKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirmDeleteKey) setConfirmDeleteKey(null);
        else if (editingKey) {
          setEditingKey(null);
          setEditingValue('');
        } else if (showAddForm) {
          setShowAddForm(false);
          setNewValue('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [qqbotGuardOpen, showAddForm, editingKey, confirmDeleteKey]);

  const executePutEnv = async (key: string, value: string, confirmPlatform?: string) => {
    setSavingKey(key);
    try {
      await settingsApi.putEnvVar({
        key,
        value,
        ...(confirmPlatform ? { confirmPlatform } : {}),
      });
      setEditingKey(null);
      setEditingValue('');
      setNewKey('');
      setNewValue('');
      setShowAddForm(false);
      onToast(`环境变量「${key}」已写入（只写不回显）`);
      await loadEnv();
    } catch (err) {
      onToast(`写入失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingKey(null);
    }
  };

  const executeDeleteEnv = async (key: string, confirmPlatform?: string) => {
    setSavingKey(key);
    try {
      await settingsApi.deleteEnvVar({
        key,
        ...(confirmPlatform ? { confirmPlatform } : {}),
      });
      setConfirmDeleteKey(null);
      onToast(`已删除环境变量「${key}」`);
      await loadEnv();
    } catch (err) {
      onToast(`删除失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingKey(null);
    }
  };

  const requestPutEnv = (rawKey: string, value: string) => {
    const key = rawKey.trim().toUpperCase();
    if (!ENV_KEY_CLIENT_RE.test(key)) {
      onToast('变量名须匹配 ^[A-Z][A-Z0-9_]{1,127}$');
      return;
    }
    if (!value.trim()) {
      onToast('请输入要写入的新值');
      return;
    }
    if (isQqbotEnvKey(key)) {
      requestQqbotConfirm({
        title: `确认覆盖 QQBot 密钥变量 ${key}？`,
        description: '覆盖 QQ_* 环境变量会直接影响在线 QQBot 通道认证凭据。请输入确认口令后继续。',
        targetLabel: `.env · ${key}`,
        confirmLabel: '确认覆盖写入',
        onConfirm: async () => {
          await executePutEnv(key, value.trim(), QQBOT_CONFIRM_WORD);
        },
      });
      return;
    }
    void executePutEnv(key, value.trim());
  };

  const requestDeleteEnv = (item: EnvVarItem) => {
    if (isQqbotEnvKey(item.key) || item.qqbotProtected) {
      requestQqbotConfirm({
        title: `确认删除 QQBot 环境变量 ${item.key}？`,
        description: '删除 QQ_* 环境变量可能导致 QQBot 无法认证或断连。请输入确认口令后执行。',
        targetLabel: `.env · ${item.key}`,
        confirmLabel: '确认删除变量',
        onConfirm: async () => {
          await executeDeleteEnv(item.key, QQBOT_CONFIRM_WORD);
        },
      });
      return;
    }
    void executeDeleteEnv(item.key);
  };

  const filteredItems = useMemo(() => {
    const items = snap?.items || [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (onlySet && !item.is_set) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (q) {
        const hay = `${item.key} ${item.description} ${item.provider_label} ${item.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [snap, searchQuery, categoryFilter, onlySet]);

  if (loading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="pub-panel animate-pulse h-14" />
        ))}
      </div>
    );
  }

  if (error || !snap) {
    return (
      <div className="pub-panel space-y-3" style={{ borderColor: 'var(--signal)' }}>
        <div className="f-mono text-xs font-bold" style={{ color: 'var(--signal)' }}>
          加载失败 · {error || '无环境变量数据'}
        </div>
        <button type="button" className="pub-btn-ghost f-mono" onClick={() => void loadEnv()}>
          <RefreshIcon size={12} /> 重试
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Write-Only Security Notice Banner */}
      <div
        className="pub-panel flex items-center justify-between gap-3 flex-wrap"
        style={{ borderColor: 'var(--rule-strong)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <LockIcon size={16} />
          <div className="text-xs">
            <strong className="f-mono">严格只写不回显模式</strong>
            <span style={{ color: 'var(--ink-muted)' }}>
              {' '}
              · 服务端已禁用任何明文查看接口，所有已设密钥均以固定掩码呈现；覆盖或删除{' '}
              <code className="f-mono">QQ_*</code> 将触发 QQBot 二次确认。
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 f-mono text-xs shrink-0">
          <span style={{ color: 'var(--ink-muted)' }}>
            已设 <strong style={{ color: 'var(--ok)' }}>{snap.setCount}</strong> / {snap.total}
          </span>
          <button
            type="button"
            className="pub-btn-primary f-mono"
            style={{ minHeight: '32px', padding: '5px 12px' }}
            onClick={() => setShowAddForm((prev) => !prev)}
          >
            <PlusIcon size={12} /> 新增 / 覆盖变量
          </button>
        </div>
      </div>

      {/* Add / Overwrite Form */}
      {showAddForm && (
        <div
          className="p-4 space-y-3"
          style={{ background: 'var(--paper)', border: '1.5px solid var(--rule-strong)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="f-mono text-xs font-bold">写入环境变量（只写不回显）</span>
            <button
              type="button"
              className="pub-btn-icon-sm"
              aria-label="关闭新增表单"
              onClick={() => setShowAddForm(false)}
            >
              <CloseIcon size={12} />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                变量名（大写字母/数字/下划线）
              </span>
              <input
                type="text"
                className="pub-input f-mono text-xs"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value.toUpperCase())}
                placeholder="例如：OPENAI_API_KEY"
              />
            </label>
            <label className="space-y-1">
              <span className="f-mono text-xs block" style={{ color: 'var(--ink-muted)' }}>
                变量值（保存后不回显）
              </span>
              <input
                type="password"
                autoComplete="new-password"
                className="pub-input f-mono text-xs"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder="输入新值"
              />
            </label>
          </div>
          {isQqbotEnvKey(newKey) && (
            <div className="f-mono text-xs flex items-center gap-1.5" style={{ color: 'var(--signal)' }}>
              <WarningIcon size={13} />
              <span>检测到 QQBot 相关环境变量，提交时将弹出 qqbot 二次确认护栏。</span>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="pub-btn-ghost f-mono"
              onClick={() => setShowAddForm(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={isQqbotEnvKey(newKey) ? 'pub-btn-danger f-mono' : 'pub-btn-primary f-mono'}
              style={{ minHeight: '32px', padding: '5px 14px' }}
              disabled={savingKey !== null}
              onClick={() => requestPutEnv(newKey, newValue)}
            >
              {savingKey ? '写入中...' : '确认写入'}
            </button>
          </div>
        </div>
      )}

      {/* Search & Category Filter */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <span
              className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--ink-muted)' }}
            >
              <SearchIcon size={14} />
            </span>
            <input
              type="text"
              className="pub-input f-mono text-xs"
              style={{ paddingLeft: '30px' }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索变量名、供应商或用途说明..."
            />
          </div>
          <button
            type="button"
            className="pub-btn-ghost f-mono"
            data-active={onlySet ? 'true' : 'false'}
            onClick={() => setOnlySet((prev) => !prev)}
          >
            仅看已配置 ({snap.setCount})
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap f-mono">
          <button
            type="button"
            className="pub-btn-ghost f-mono"
            style={{ minHeight: '26px', padding: '2px 9px' }}
            data-active={categoryFilter === 'all' ? 'true' : 'false'}
            onClick={() => setCategoryFilter('all')}
          >
            全部分类
          </button>
          {snap.categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className="pub-btn-ghost f-mono"
              style={{ minHeight: '26px', padding: '2px 9px' }}
              data-active={categoryFilter === cat ? 'true' : 'false'}
              onClick={() => setCategoryFilter(cat)}
            >
              {ENV_CATEGORY_LABELS[cat] || cat}
            </button>
          ))}
        </div>
      </div>

      {/* Env Var List */}
      <div
        className="divide-y"
        style={{ border: '1px solid var(--rule)', background: 'var(--paper-alt)', borderColor: 'var(--rule)' }}
      >
        {filteredItems.length === 0 ? (
          <div className="p-6 f-mono text-xs text-center" style={{ color: 'var(--ink-muted)' }}>
            没有匹配的环境变量。
          </div>
        ) : (
          filteredItems.map((item) => {
            const isQq = isQqbotEnvKey(item.key) || item.qqbotProtected;
            const isEditing = editingKey === item.key;

            return (
              <div
                key={item.key}
                className="px-4 py-3 space-y-2"
                style={{
                  borderColor: 'var(--rule)',
                  background: isQq ? 'var(--signal-tint)' : 'transparent',
                }}
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <code className="f-mono text-xs font-bold break-all">{item.key}</code>
                      <span
                        className="f-mono text-[10px] px-1.5 py-0.5"
                        style={{
                          border: `1px solid ${item.is_set ? 'var(--ok)' : 'var(--rule)'}`,
                          color: item.is_set ? 'var(--ok)' : 'var(--ink-muted)',
                          background: 'var(--paper)',
                        }}
                      >
                        {item.is_set ? `已配置 · ${item.redacted_value || '••••••••'}` : '未设置'}
                      </span>
                      <span
                        className="f-mono text-[10px] px-1.5 py-0.5"
                        style={{ border: '1px solid var(--rule)', color: 'var(--ink-muted)' }}
                      >
                        {ENV_CATEGORY_LABELS[item.category] || item.category}
                      </span>
                      {item.provider_label && (
                        <span className="f-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {item.provider_label}
                        </span>
                      )}
                      {isQq && (
                        <span
                          className="f-mono text-[10px] font-bold px-1.5 py-0.5"
                          style={{
                            border: '1px solid var(--signal)',
                            color: 'var(--signal)',
                            background: 'var(--paper)',
                          }}
                        >
                          QQBot 护栏
                        </span>
                      )}
                    </div>
                    {item.description && (
                      <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                        {item.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      style={{ minHeight: '28px', padding: '2px 10px' }}
                      onClick={() => {
                        if (isEditing) {
                          setEditingKey(null);
                          setEditingValue('');
                        } else {
                          setEditingKey(item.key);
                          setEditingValue('');
                          setConfirmDeleteKey(null);
                        }
                      }}
                    >
                      {isEditing ? '收起' : item.is_set ? '覆盖写入' : '设置'}
                    </button>
                    {item.is_set &&
                      (isQq ? (
                        <button
                          type="button"
                          className="pub-btn-danger f-mono"
                          style={{ minHeight: '28px', padding: '2px 10px' }}
                          disabled={savingKey === item.key}
                          onClick={() => requestDeleteEnv(item)}
                        >
                          <TrashIcon size={12} /> 删除
                        </button>
                      ) : confirmDeleteKey === item.key ? (
                        <>
                          <button
                            type="button"
                            className="pub-btn-danger f-mono"
                            style={{ minHeight: '28px', padding: '2px 10px' }}
                            disabled={savingKey === item.key}
                            onClick={() => requestDeleteEnv(item)}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono"
                            style={{ minHeight: '28px', padding: '2px 8px' }}
                            onClick={() => setConfirmDeleteKey(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono"
                          style={{ minHeight: '28px', padding: '2px 8px' }}
                          onClick={() => setConfirmDeleteKey(item.key)}
                        >
                          <TrashIcon size={12} />
                        </button>
                      ))}
                  </div>
                </div>

                {isEditing && (
                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    <input
                      type="password"
                      autoComplete="new-password"
                      className="pub-input f-mono text-xs flex-1 min-w-[200px]"
                      value={editingValue}
                      onChange={(e) => setEditingValue(e.target.value)}
                      placeholder={`输入 ${item.key} 的新值（只写不回显）`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          requestPutEnv(item.key, editingValue);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className={isQq ? 'pub-btn-danger f-mono' : 'pub-btn-primary f-mono'}
                      style={{ minHeight: '34px', padding: '5px 14px' }}
                      disabled={savingKey === item.key || !editingValue.trim()}
                      onClick={() => requestPutEnv(item.key, editingValue)}
                    >
                      <CheckIcon size={13} /> {savingKey === item.key ? '保存中...' : '写入'}
                    </button>
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono"
                      onClick={() => {
                        setEditingKey(null);
                        setEditingValue('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

// ============================================================================
// Main SettingsWorkspace Component
// ============================================================================

const SettingsWorkspace: FC<WorkbenchWorkspaceProps> = ({
  agentName,
  onToast,
  onNavigateWorkbench,
  initialSubTab,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>(() => normalizeSubTab(initialSubTab));
  const [qqbotGuard, setQqbotGuard] = useState<QqbotGuardRequest | null>(null);
  const [qqbotBusy, setQqbotBusy] = useState(false);

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(normalizeSubTab(initialSubTab));
    }
  }, [initialSubTab]);

  const requestQqbotConfirm = useCallback((req: QqbotGuardRequest) => {
    setQqbotGuard(req);
  }, []);

  const handleConfirmQqbot = async () => {
    if (!qqbotGuard) return;
    setQqbotBusy(true);
    try {
      await qqbotGuard.onConfirm();
      setQqbotGuard(null);
    } finally {
      setQqbotBusy(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="subtab-strip f-mono" role="tablist" aria-label="设置中心子面板">
        {SUBTABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            className={`subtab-btn${subTab === t.id ? ' active' : ''}`}
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-5">
        <div className="max-w-5xl space-y-5">
          <div className="flex items-center justify-between gap-2 flex-wrap strong-b">
            <div>
              <h2 className="f-serif font-bold text-xl m-0">设置中心</h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                管理「{agentName}」模型与自定义端点、15 类脱敏配置、消息通道与只写密钥变量。
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateWorkbench('chat')}
              className="pub-btn-ghost f-mono"
            >
              返回对话
            </button>
          </div>

          {subTab === 'models' && (
            <ModelsEndpointsPanel onToast={onToast} qqbotGuardOpen={Boolean(qqbotGuard)} />
          )}
          {subTab === 'config' && <ConfigSchemaPanel onToast={onToast} />}
          {subTab === 'channels' && (
            <ChannelsPairingWebhooksPanel
              onToast={onToast}
              requestQqbotConfirm={requestQqbotConfirm}
              qqbotGuardOpen={Boolean(qqbotGuard)}
            />
          )}
          {subTab === 'env' && (
            <EnvSecretsPanel
              onToast={onToast}
              requestQqbotConfirm={requestQqbotConfirm}
              qqbotGuardOpen={Boolean(qqbotGuard)}
            />
          )}
        </div>
      </div>

      <QqbotGuardModal
        open={Boolean(qqbotGuard)}
        title={qqbotGuard?.title}
        description={qqbotGuard?.description}
        targetLabel={qqbotGuard?.targetLabel}
        confirmLabel={qqbotGuard?.confirmLabel}
        busy={qqbotBusy}
        onConfirm={handleConfirmQqbot}
        onCancel={() => {
          if (!qqbotBusy) setQqbotGuard(null);
        }}
      />
    </div>
  );
};

export default SettingsWorkspace;

