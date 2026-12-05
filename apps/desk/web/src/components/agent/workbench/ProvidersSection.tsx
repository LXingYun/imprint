import { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import {
  settingsApi,
  type EnvVarItem,
  type OAuthProviderItem,
  type OAuthStartResult,
  type ProviderValidateResult,
} from '../../../api/workbench-settings';
import {
  ArrowUpRightIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  LockIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon,
} from '../../Icons';

interface ProvidersSectionProps {
  onToast: (msg: string) => void;
  onProvidersChanged: () => void;
}

interface BuiltinProviderGroup {
  id: string;
  label: string;
  items: EnvVarItem[];
  anySet: boolean;
  setCount: number;
  docsUrl: string | null;
  primaryKeyItem: EnvVarItem | null;
  baseUrlItem: EnvVarItem | null;
}

type ProviderFilterMode = 'featured' | 'all' | 'configured';

// Curated priority order so mainstream providers surface immediately without a 44-card wall
const FEATURED_PROVIDER_IDS = [
  'openai-api',
  'anthropic',
  'gemini',
  'deepseek',
  'openrouter',
  'alibaba',
  'alibaba-cn',
  'alibaba-coding-plan-cn',
  'kimi-coding',
  'kimi-coding-cn',
  'zai',
  'minimax',
  'minimax-cn',
  'xai',
  'xiaomi',
  'nvidia',
  'ollama-cloud',
  'lmstudio',
];

const FEATURED_RANK = new Map(FEATURED_PROVIDER_IDS.map((id, idx) => [id, idx]));

const PROVIDER_CN_HINTS: Record<string, string> = {
  'openai-api': 'OpenAI 官方 API · GPT / o 系列',
  anthropic: 'Anthropic 官方 · Claude 系列',
  gemini: 'Google AI Studio · Gemini 系列',
  deepseek: 'DeepSeek 官方 · R1 / V3 系列',
  openrouter: 'OpenRouter 多模型聚合网关',
  alibaba: '阿里云百炼 DashScope · 通义千问',
  'alibaba-cn': '阿里云百炼（中国区）',
  'alibaba-coding-plan-cn': '阿里云百炼 Coding Plan（中国区）',
  'kimi-coding': '月之暗面 Kimi / Coding Plan',
  'kimi-coding-cn': '月之暗面 Kimi（中国区）',
  zai: '智谱 Z.AI · GLM 系列',
  minimax: 'MiniMax 国际版',
  'minimax-cn': 'MiniMax（中国区）',
  xai: 'xAI 官方 · Grok 系列',
  xiaomi: '小米 MiMo 大模型',
  nvidia: 'NVIDIA NIM 推理接口',
  'ollama-cloud': 'Ollama Cloud 托管模型',
  lmstudio: 'LM Studio 本地服务',
};

const OAUTH_CN_SUBTITLES: Record<string, string> = {
  'openai-codex': '使用 ChatGPT / Codex 订阅账号免 Key 授权登录',
  nous: '使用 Nous Portal 账号设备码登录',
  'minimax-oauth': '使用 MiniMax 订阅账号设备码登录',
  'xai-oauth': '使用 xAI SuperGrok / Premium+ 订阅账号登录',
  anthropic: '通过宿主机 CLI 完成 Anthropic OAuth 授权',
  'claude-code': '复用宿主机 Claude Code 订阅凭据',
  'qwen-oauth': '旧版 Qwen CLI 凭据（外部托管）',
};

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export const ProvidersSection: FC<ProvidersSectionProps> = ({ onToast, onProvidersChanged }) => {
  const [envItems, setEnvItems] = useState<EnvVarItem[]>([]);
  const [oauthProviders, setOauthProviders] = useState<OAuthProviderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Built-in provider filter & inline drawer state
  const [filterMode, setFilterMode] = useState<ProviderFilterMode>('featured');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeProviderId, setActiveProviderId] = useState<string | null>(null);
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [validatingKey, setValidatingKey] = useState(false);
  const [validateResult, setValidateResult] = useState<ProviderValidateResult | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);
  const [confirmClearId, setConfirmClearId] = useState<string | null>(null);
  const [clearingProvider, setClearingProvider] = useState(false);

  // OAuth interactive login state
  const [showExternalOAuth, setShowExternalOAuth] = useState(false);
  const [startingOAuthId, setStartingOAuthId] = useState<string | null>(null);
  const [activeOAuth, setActiveOAuth] = useState<{
    provider: OAuthProviderItem;
    session: OAuthStartResult;
    status: string;
    error: string | null;
    model: string | null;
  } | null>(null);
  const [pkceCode, setPkceCode] = useState('');
  const [submittingPkce, setSubmittingPkce] = useState(false);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const [envRes, oauthRes] = await Promise.all([
        settingsApi.getEnvVars(),
        settingsApi.getOAuthProviders().catch(() => ({ providers: [] })),
      ]);
      setEnvItems(envRes.items || []);
      setOauthProviders(oauthRes.providers || []);
    } catch (err) {
      if (!silent) {
        setLoadError(errorMessage(err, '加载模型厂商目录失败'));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    return () => {
      stopPolling();
    };
  }, [loadData, stopPolling]);

  // Esc closes inline provider form or OAuth flow
  useEffect(() => {
    if (!activeProviderId && !activeOAuth) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.stopPropagation();
      if (activeProviderId) {
        setActiveProviderId(null);
        setValidateResult(null);
        setConfirmClearId(null);
      } else if (activeOAuth) {
        stopPolling();
        const sid = activeOAuth.status === 'pending' ? activeOAuth.session.session_id : '';
        setActiveOAuth(null);
        setPkceCode('');
        if (sid) void settingsApi.cancelOAuthSession(sid).catch(() => {});
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeProviderId, activeOAuth, stopPolling]);

  // Group built-in LLM providers from sanitized /api/agent/env metadata
  const providerGroups = useMemo<BuiltinProviderGroup[]>(() => {
    const map = new Map<string, BuiltinProviderGroup>();
    for (const item of envItems) {
      if (!item.provider) continue;
      let grp = map.get(item.provider);
      if (!grp) {
        grp = {
          id: item.provider,
          label: item.provider_label || item.provider,
          items: [],
          anySet: false,
          setCount: 0,
          docsUrl: null,
          primaryKeyItem: null,
          baseUrlItem: null,
        };
        map.set(item.provider, grp);
      }
      grp.items.push(item);
      if (item.is_set) {
        grp.anySet = true;
        grp.setCount += 1;
      }
      if (!grp.docsUrl && item.url) {
        grp.docsUrl = item.url;
      }
    }

    const list = [...map.values()].map((grp) => {
      // Put primary API key / password fields first, then base_url / region fields
      grp.items.sort((a, b) => {
        const aIsKey = /(_API_KEY|_TOKEN|_KEY)$/i.test(a.key) || a.is_password ? 0 : 1;
        const bIsKey = /(_API_KEY|_TOKEN|_KEY)$/i.test(b.key) || b.is_password ? 0 : 1;
        if (aIsKey !== bIsKey) return aIsKey - bIsKey;
        return a.key.localeCompare(b.key);
      });
      grp.primaryKeyItem =
        grp.items.find((i) => i.is_password || /(_API_KEY|_TOKEN)$/i.test(i.key)) || grp.items[0] || null;
      grp.baseUrlItem = grp.items.find((i) => /BASE_URL$/i.test(i.key)) || null;
      return grp;
    });

    list.sort((a, b) => {
      if (a.anySet !== b.anySet) return a.anySet ? -1 : 1;
      const ra = FEATURED_RANK.has(a.id) ? FEATURED_RANK.get(a.id)! : 999;
      const rb = FEATURED_RANK.has(b.id) ? FEATURED_RANK.get(b.id)! : 999;
      if (ra !== rb) return ra - rb;
      return a.label.localeCompare(b.label);
    });
    return list;
  }, [envItems]);

  const configuredCount = useMemo(
    () => providerGroups.filter((g) => g.anySet).length,
    [providerGroups]
  );

  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return providerGroups.filter((g) => {
      if (q) {
        const hay = `${g.id} ${g.label} ${PROVIDER_CN_HINTS[g.id] || ''} ${g.items.map((i) => i.key).join(' ')}`.toLowerCase();
        return hay.includes(q);
      }
      if (filterMode === 'configured') return g.anySet;
      if (filterMode === 'featured') return g.anySet || FEATURED_RANK.has(g.id);
      return true;
    });
  }, [providerGroups, searchQuery, filterMode]);

  const activeGroup = useMemo(
    () => providerGroups.find((g) => g.id === activeProviderId) || null,
    [providerGroups, activeProviderId]
  );

  const interactiveOAuth = useMemo(
    () => oauthProviders.filter((p) => p.flow === 'device_code' || p.flow === 'pkce'),
    [oauthProviders]
  );
  const externalOAuth = useMemo(
    () => oauthProviders.filter((p) => p.flow !== 'device_code' && p.flow !== 'pkce'),
    [oauthProviders]
  );

  const openProviderConfig = (grp: BuiltinProviderGroup) => {
    if (activeProviderId === grp.id) {
      setActiveProviderId(null);
      setValidateResult(null);
      setConfirmClearId(null);
      return;
    }
    setActiveProviderId(grp.id);
    setFieldDrafts({});
    setValidateResult(null);
    setConfirmClearId(null);
  };

  const handleValidateProvider = async (grp: BuiltinProviderGroup) => {
    const baseItem = grp.baseUrlItem;
    const keyItem = grp.primaryKeyItem;
    const enteredBase = baseItem ? (fieldDrafts[baseItem.key] || '').trim() : '';
    const enteredKey = keyItem ? (fieldDrafts[keyItem.key] || '').trim() : '';

    // Support probing OPENAI_BASE_URL when user fills a custom OpenAI URL, otherwise probe primary API key
    let probeKey = '';
    let probeVal = '';
    let extraApiKey: string | undefined;
    if (baseItem?.key === 'OPENAI_BASE_URL' && enteredBase) {
      probeKey = 'OPENAI_BASE_URL';
      probeVal = enteredBase;
      if (enteredKey) extraApiKey = enteredKey;
    } else if (keyItem && enteredKey) {
      probeKey = keyItem.key;
      probeVal = enteredKey;
    } else {
      const anyFilled = grp.items.find((i) => (fieldDrafts[i.key] || '').trim().length > 0);
      if (anyFilled) {
        probeKey = anyFilled.key;
        probeVal = (fieldDrafts[anyFilled.key] || '').trim();
      }
    }

    if (!probeKey || !probeVal) {
      onToast('请先输入新的 API Key 或地址再执行验活');
      return;
    }

    setValidatingKey(true);
    setValidateResult(null);
    try {
      const res = await settingsApi.validateProviderCredential({
        key: probeKey,
        value: probeVal,
        ...(extraApiKey ? { api_key: extraApiKey } : {}),
      });
      setValidateResult(res);
      if (res.ok && res.reachable) {
        onToast(`「${grp.label}」密钥验证通过`);
      } else if (res.ok && !res.reachable) {
        onToast(`该厂商暂不支持在线探活，可直接保存生效`);
      } else {
        onToast(res.message || '密钥验证未通过，请核对后重试');
      }
    } catch (err) {
      onToast(`验活请求失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setValidatingKey(false);
    }
  };

  const handleSaveProvider = async (grp: BuiltinProviderGroup) => {
    const entries = grp.items
      .map((item) => ({ key: item.key, value: (fieldDrafts[item.key] || '').trim() }))
      .filter((e) => e.value.length > 0);

    if (entries.length === 0) {
      onToast('请至少填写一项新密钥或配置值再保存');
      return;
    }

    setSavingProvider(true);
    try {
      for (const entry of entries) {
        await settingsApi.putEnvVar({ key: entry.key, value: entry.value });
      }
      onToast(`已接入「${grp.label}」（更新 ${entries.length} 项配置）`);
      setFieldDrafts({});
      setValidateResult(null);
      setActiveProviderId(null);
      await loadData(true);
      onProvidersChanged();
    } catch (err) {
      onToast(`保存「${grp.label}」失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleClearProvider = async (grp: BuiltinProviderGroup) => {
    const configuredItems = grp.items.filter((i) => i.is_set);
    if (configuredItems.length === 0) {
      setConfirmClearId(null);
      return;
    }
    setClearingProvider(true);
    try {
      for (const item of configuredItems) {
        await settingsApi.deleteEnvVar({ key: item.key });
      }
      onToast(`已清空「${grp.label}」全部已配置凭据`);
      setConfirmClearId(null);
      setActiveProviderId(null);
      await loadData(true);
      onProvidersChanged();
    } catch (err) {
      onToast(`清空失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setClearingProvider(false);
    }
  };

  // OAuth Login Lifecycle
  const scheduleOAuthPoll = useCallback(
    (provider: OAuthProviderItem, sessionId: string, intervalSec: number) => {
      stopPolling();
      pollTimerRef.current = setTimeout(async () => {
        try {
          const poll = await settingsApi.pollOAuthSession(provider.id, sessionId);
          if (poll.status === 'approved') {
            stopPolling();
            setActiveOAuth((cur) =>
              cur && cur.session.session_id === sessionId
                ? { ...cur, status: 'approved', error: null, model: poll.model }
                : cur
            );
            onToast(`「${provider.name}」OAuth 授权登录成功`);
            await loadData(true);
            onProvidersChanged();
            return;
          }
          if (poll.status === 'pending') {
            scheduleOAuthPoll(provider, sessionId, intervalSec);
            return;
          }
          stopPolling();
          setActiveOAuth((cur) =>
            cur && cur.session.session_id === sessionId
              ? {
                  ...cur,
                  status: poll.status,
                  error: poll.error_message || poll.reason || `授权未完成（${poll.status}）`,
                }
              : cur
          );
        } catch (err) {
          stopPolling();
          setActiveOAuth((cur) =>
            cur && cur.session.session_id === sessionId
              ? { ...cur, status: 'error', error: errorMessage(err, '轮询授权状态失败') }
              : cur
          );
        }
      }, Math.max(2, intervalSec) * 1000);
    },
    [stopPolling, loadData, onProvidersChanged, onToast]
  );

  const handleStartOAuth = async (provider: OAuthProviderItem) => {
    stopPolling();
    setStartingOAuthId(provider.id);
    setPkceCode('');
    try {
      const session = await settingsApi.startOAuthLogin(provider.id);
      setActiveOAuth({
        provider,
        session,
        status: 'pending',
        error: null,
        model: null,
      });
      if (session.flow === 'device_code') {
        scheduleOAuthPoll(provider, session.session_id, session.poll_interval || 3);
      }
    } catch (err) {
      onToast(`启动「${provider.name}」登录失败：${errorMessage(err, '请稍后重试')}`);
    } finally {
      setStartingOAuthId(null);
    }
  };

  const handleCancelOAuth = async () => {
    stopPolling();
    const cur = activeOAuth;
    setActiveOAuth(null);
    setPkceCode('');
    if (cur && cur.status === 'pending' && cur.session.session_id) {
      await settingsApi.cancelOAuthSession(cur.session.session_id).catch(() => {});
    }
  };

  const handleSubmitPkceCode = async () => {
    if (!activeOAuth || !pkceCode.trim()) return;
    setSubmittingPkce(true);
    try {
      const res = await settingsApi.submitOAuthCode(
        activeOAuth.provider.id,
        activeOAuth.session.session_id,
        pkceCode.trim()
      );
      if (res.ok || res.status === 'approved') {
        setActiveOAuth((cur) => (cur ? { ...cur, status: 'approved', error: null } : cur));
        onToast(`「${activeOAuth.provider.name}」授权登录成功`);
        await loadData(true);
        onProvidersChanged();
      } else {
        setActiveOAuth((cur) => (cur ? { ...cur, status: 'error', error: res.message || '授权码无效' } : cur));
      }
    } catch (err) {
      onToast(`提交授权码失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setSubmittingPkce(false);
    }
  };

  const handleDisconnectOAuth = async (provider: OAuthProviderItem) => {
    setDisconnectingId(provider.id);
    try {
      await settingsApi.disconnectOAuthProvider(provider.id);
      onToast(`已断开「${provider.name}」OAuth 授权`);
      setConfirmDisconnectId(null);
      await loadData(true);
      onProvidersChanged();
    } catch (err) {
      onToast(`断开失败：${errorMessage(err, '未知错误')}`);
    } finally {
      setDisconnectingId(null);
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => onToast(`已复制${label}`))
      .catch(() => onToast('复制失败，请手动选中复制'));
  };

  return (
    <section className="pub-panel space-y-5" aria-label="模型厂商接入">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="f-serif font-bold text-base m-0">模型厂商接入（内置官方厂商 &amp; OAuth 订阅）</h3>
          <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
            按厂商直接填入 API Key 并一键验活（严格只写不回显），或通过 OAuth 绑定 ChatGPT / Codex、Nous、MiniMax、xAI 等订阅账号。
          </p>
        </div>
        <button
          type="button"
          className="pub-btn-ghost f-mono shrink-0"
          onClick={() => void loadData()}
          title="刷新厂商接入状态"
        >
          <RefreshIcon size={12} /> 刷新
        </button>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="p-3 animate-pulse space-y-2" style={{ border: '1px solid var(--rule)' }}>
              <div className="h-3.5 w-28" style={{ background: 'var(--rule)' }} />
              <div className="h-3 w-40" style={{ background: 'var(--rule)' }} />
            </div>
          ))}
        </div>
      ) : loadError ? (
        <div className="p-3 f-mono text-xs flex items-center justify-between gap-2" style={{ border: '1px solid var(--signal)', color: 'var(--signal)' }}>
          <span>{loadError}</span>
          <button type="button" className="pub-btn-ghost f-mono" onClick={() => void loadData()}>
            重试
          </button>
        </div>
      ) : (
        <>
          {/* Sub-area A: OAuth Subscription Providers */}
          {oauthProviders.length > 0 && (
            <div className="space-y-2.5 pb-4" style={{ borderBottom: '1px solid var(--rule)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="f-mono text-xs font-bold" style={{ color: 'var(--ink)' }}>
                  OAuth 订阅账号登录（免填 API Key）
                </span>
                {externalOAuth.length > 0 && (
                  <button
                    type="button"
                    className="pub-btn-ghost f-mono text-xs"
                    style={{ minHeight: '26px', padding: '2px 8px' }}
                    onClick={() => setShowExternalOAuth((v) => !v)}
                  >
                    {showExternalOAuth ? '收起外部 CLI 账号' : `展开外部 CLI 账号 (${externalOAuth.length})`}
                  </button>
                )}
              </div>

              {/* Active OAuth Device-Code / PKCE Flow Banner */}
              {activeOAuth && (
                <div
                  className="p-4 space-y-3"
                  style={{
                    border: '1.5px solid var(--signal)',
                    background: 'var(--paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="f-mono text-xs font-bold flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full inline-block ${activeOAuth.status === 'pending' ? 'led-live' : ''}`}
                        style={{
                          background:
                            activeOAuth.status === 'approved'
                              ? 'var(--ok)'
                              : activeOAuth.status === 'pending'
                                ? 'var(--signal-led)'
                                : 'var(--signal)',
                        }}
                      />
                      <span>{activeOAuth.provider.name} · OAuth 授权</span>
                    </div>
                    <button
                      type="button"
                      className="pub-btn-icon-sm"
                      aria-label="关闭 OAuth 登录"
                      onClick={() => void handleCancelOAuth()}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>

                  {activeOAuth.status === 'approved' ? (
                    <div className="f-mono text-xs flex items-center justify-between gap-2" style={{ color: 'var(--ok)' }}>
                      <span>
                        <CheckIcon size={13} /> 授权成功！已接通 {activeOAuth.provider.name}
                        {activeOAuth.model ? `（推荐模型：${activeOAuth.model}）` : ''}
                      </span>
                      <button type="button" className="pub-btn-primary f-mono" onClick={() => setActiveOAuth(null)}>
                        完成
                      </button>
                    </div>
                  ) : activeOAuth.session.flow === 'device_code' ? (
                    <div className="space-y-2.5">
                      <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                        1. 复制下方一次性设备码，点击打开官方授权页面并粘贴确认；完成后此处会自动感应完成：
                      </div>
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <code
                          className="f-mono text-base font-bold tracking-widest px-3 py-1.5 select-all"
                          style={{
                            background: 'var(--inst-bg)',
                            color: 'var(--inst-ink)',
                            border: '1px solid var(--rule-strong)',
                          }}
                        >
                          {activeOAuth.session.user_code || '—'}
                        </code>
                        {activeOAuth.session.user_code && (
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono"
                            onClick={() => copyText(activeOAuth.session.flow === 'device_code' ? activeOAuth.session.user_code : '', '设备码')}
                          >
                            <CopyIcon size={12} /> 复制设备码
                          </button>
                        )}
                        {activeOAuth.session.verification_url && (
                          <a
                            href={activeOAuth.session.verification_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pub-btn-primary f-mono no-underline inline-flex items-center gap-1"
                          >
                            打开官方授权页 <ArrowUpRightIcon className="shrink-0" />
                          </a>
                        )}
                      </div>
                      {activeOAuth.error ? (
                        <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
                          {activeOAuth.error}
                        </div>
                      ) : (
                        <div className="f-mono text-xs" style={{ color: 'var(--ink-muted)' }}>
                          等待浏览器完成授权（每 {activeOAuth.session.poll_interval} 秒自动检查）...
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <a
                          href={activeOAuth.session.auth_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="pub-btn-primary f-mono no-underline inline-flex items-center gap-1"
                        >
                          打开授权页面 <ArrowUpRightIcon className="shrink-0" />
                        </a>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          className="pub-input f-mono text-xs flex-1"
                          value={pkceCode}
                          onChange={(e) => setPkceCode(e.target.value)}
                          placeholder="粘贴授权完成后获得的回调码或回调链接..."
                        />
                        <button
                          type="button"
                          className="pub-btn-primary f-mono shrink-0"
                          disabled={submittingPkce || !pkceCode.trim()}
                          onClick={() => void handleSubmitPkceCode()}
                        >
                          {submittingPkce ? '提交中...' : '提交授权码'}
                        </button>
                      </div>
                      {activeOAuth.error && (
                        <div className="f-mono text-xs" style={{ color: 'var(--signal)' }}>
                          {activeOAuth.error}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* OAuth Provider Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {interactiveOAuth.map((p) => {
                  const loggedIn = p.status.logged_in;
                  const confirmingDisc = confirmDisconnectId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="p-3 flex items-start justify-between gap-2.5"
                      style={{
                        border: `1px solid ${loggedIn ? 'var(--ok)' : 'var(--rule)'}`,
                        background: 'var(--paper)',
                      }}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ background: loggedIn ? 'var(--ok)' : 'var(--ink-muted)' }}
                          />
                          <span className="f-mono text-xs font-bold truncate">{p.name}</span>
                          {loggedIn && (
                            <span
                              className="f-mono text-[10px] px-1.5 py-0.5"
                              style={{ border: '1px solid var(--ok)', color: 'var(--ok)' }}
                            >
                              已连接
                            </span>
                          )}
                        </div>
                        <div className="text-xs leading-snug" style={{ color: 'var(--ink-muted)' }}>
                          {OAUTH_CN_SUBTITLES[p.id] || p.status.source_label || p.id}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {loggedIn ? (
                          p.disconnectable ? (
                            confirmingDisc ? (
                              <>
                                <button
                                  type="button"
                                  className="pub-btn-ghost f-mono text-xs"
                                  style={{ borderColor: 'var(--signal)', color: 'var(--signal)' }}
                                  disabled={disconnectingId === p.id}
                                  onClick={() => void handleDisconnectOAuth(p)}
                                >
                                  {disconnectingId === p.id ? '断开中...' : '确认断开'}
                                </button>
                                <button
                                  type="button"
                                  className="pub-btn-ghost f-mono text-xs"
                                  onClick={() => setConfirmDisconnectId(null)}
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="pub-btn-ghost f-mono text-xs"
                                onClick={() => setConfirmDisconnectId(p.id)}
                              >
                                断开
                              </button>
                            )
                          ) : null
                        ) : (
                          <button
                            type="button"
                            className="pub-btn-primary f-mono text-xs"
                            style={{ minHeight: '28px', padding: '4px 10px' }}
                            disabled={startingOAuthId === p.id}
                            onClick={() => void handleStartOAuth(p)}
                          >
                            {startingOAuthId === p.id ? '启动中...' : 'OAuth 登录'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {showExternalOAuth && externalOAuth.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                  {externalOAuth.map((p) => (
                    <div
                      key={p.id}
                      className="p-2.5 space-y-1.5"
                      style={{ border: '1px dashed var(--rule)', background: 'var(--paper)' }}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="f-mono text-xs font-bold truncate">{p.name}</span>
                        <span
                          className="f-mono text-[10px] shrink-0"
                          style={{ color: p.status.logged_in ? 'var(--ok)' : 'var(--ink-muted)' }}
                        >
                          {p.status.logged_in ? '已连接' : 'CLI 托管'}
                        </span>
                      </div>
                      {p.cli_command && (
                        <div className="flex items-center justify-between gap-1.5">
                          <code className="f-mono text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                            {p.cli_command}
                          </code>
                          <button
                            type="button"
                            className="pub-btn-icon-sm shrink-0"
                            title="复制宿主机授权命令"
                            onClick={() => copyText(p.cli_command, '命令')}
                          >
                            <CopyIcon size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Sub-area B: 44 Built-in Official Model Providers */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2.5 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap f-mono text-xs">
                <button
                  type="button"
                  className={filterMode === 'featured' && !searchQuery ? 'pub-btn-primary f-mono' : 'pub-btn-ghost f-mono'}
                  style={{ minHeight: '28px', padding: '3px 10px' }}
                  onClick={() => {
                    setFilterMode('featured');
                    setSearchQuery('');
                  }}
                >
                  热门与已接入
                </button>
                <button
                  type="button"
                  className={filterMode === 'all' && !searchQuery ? 'pub-btn-primary f-mono' : 'pub-btn-ghost f-mono'}
                  style={{ minHeight: '28px', padding: '3px 10px' }}
                  onClick={() => {
                    setFilterMode('all');
                    setSearchQuery('');
                  }}
                >
                  全部官方厂商 ({providerGroups.length})
                </button>
                <button
                  type="button"
                  className={filterMode === 'configured' && !searchQuery ? 'pub-btn-primary f-mono' : 'pub-btn-ghost f-mono'}
                  style={{ minHeight: '28px', padding: '3px 10px' }}
                  onClick={() => {
                    setFilterMode('configured');
                    setSearchQuery('');
                  }}
                >
                  仅已接入 ({configuredCount})
                </button>
              </div>

              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <span
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <SearchIcon size={13} />
                </span>
                <input
                  type="search"
                  className="pub-input f-mono text-xs w-full"
                  style={{ paddingLeft: '28px', minHeight: '30px' }}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜厂商：DeepSeek / Kimi / 阿里云 / Gemini..."
                />
              </div>
            </div>

            {/* Inline Expanded Provider Config Drawer */}
            {activeGroup && (
              <div
                className="p-4 space-y-3.5"
                style={{
                  border: '1.5px solid var(--rule-strong)',
                  background: 'var(--paper)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="f-mono text-xs font-bold flex items-center gap-2 flex-wrap">
                      <span>接入模型厂商 · {activeGroup.label}</span>
                      <span
                        className="px-1.5 py-0.5 text-[10px]"
                        style={{
                          border: `1px solid ${activeGroup.anySet ? 'var(--ok)' : 'var(--rule)'}`,
                          color: activeGroup.anySet ? 'var(--ok)' : 'var(--ink-muted)',
                        }}
                      >
                        {activeGroup.anySet ? `已配置 ${activeGroup.setCount} 项` : '尚未配置'}
                      </span>
                      {activeGroup.docsUrl && (
                        <a
                          href={activeGroup.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 underline font-normal"
                          style={{ color: 'var(--signal)' }}
                        >
                          获取 API Key <ArrowUpRightIcon className="shrink-0" />
                        </a>
                      )}
                    </div>
                    <p className="text-xs m-0 mt-1" style={{ color: 'var(--ink-muted)' }}>
                      {PROVIDER_CN_HINTS[activeGroup.id] || `Provider ID: ${activeGroup.id}`} · 所有密钥严格只写不回显，留空字段保持原值不变。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="pub-btn-icon-sm shrink-0"
                    aria-label="关闭厂商配置"
                    onClick={() => {
                      setActiveProviderId(null);
                      setValidateResult(null);
                      setConfirmClearId(null);
                    }}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {activeGroup.items.map((item) => {
                    const isSecret = item.is_password || /(_KEY|_TOKEN|_SECRET)$/i.test(item.key);
                    return (
                      <label key={item.key} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 f-mono text-xs">
                          <span className="font-bold flex items-center gap-1 truncate">
                            {isSecret && <LockIcon size={11} />}
                            <span>{item.key}</span>
                          </span>
                          <span
                            className="shrink-0 text-[10px]"
                            style={{ color: item.is_set ? 'var(--ok)' : 'var(--ink-muted)' }}
                          >
                            {item.is_set ? '已配置 · 掩码保护' : '未设置'}
                          </span>
                        </div>
                        <input
                          type={isSecret ? 'password' : 'text'}
                          autoComplete="off"
                          className="pub-input f-mono text-xs w-full"
                          value={fieldDrafts[item.key] || ''}
                          onChange={(e) => {
                            setFieldDrafts((prev) => ({ ...prev, [item.key]: e.target.value }));
                            setValidateResult(null);
                          }}
                          placeholder={
                            item.is_set
                              ? '已配置（输入新值即可覆盖）'
                              : item.description || `输入 ${item.key}`
                          }
                        />
                        {item.description && (
                          <div className="text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                            {item.description}
                          </div>
                        )}
                      </label>
                    );
                  })}
                </div>

                {validateResult && (
                  <div
                    className="p-2.5 f-mono text-xs space-y-1"
                    style={{
                      border: `1px solid ${validateResult.ok ? 'var(--ok)' : 'var(--signal)'}`,
                      background: validateResult.ok ? 'transparent' : 'var(--signal-tint)',
                      color: validateResult.ok ? 'var(--ok)' : 'var(--signal)',
                    }}
                  >
                    <div className="font-bold">
                      {validateResult.ok && validateResult.reachable
                        ? '✓ 密钥连通性校验通过'
                        : validateResult.ok && !validateResult.reachable
                          ? '• 该厂商无自动探活接口，可直接点击保存'
                          : `✕ 校验未通过：${validateResult.message || '请核对密钥或网络'}`}
                    </div>
                    {validateResult.models.length > 0 && (
                      <div style={{ color: 'var(--ink-muted)' }}>
                        发现模型 ({validateResult.models.length})：{validateResult.models.slice(0, 6).join(', ')}
                        {validateResult.models.length > 6 ? ' ...' : ''}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                  <div className="flex items-center gap-2">
                    {activeGroup.anySet &&
                      (confirmClearId === activeGroup.id ? (
                        <>
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono text-xs"
                            style={{ borderColor: 'var(--signal)', color: 'var(--signal)' }}
                            disabled={clearingProvider}
                            onClick={() => void handleClearProvider(activeGroup)}
                          >
                            {clearingProvider ? '清空中...' : '确认清空全部凭据'}
                          </button>
                          <button
                            type="button"
                            className="pub-btn-ghost f-mono text-xs"
                            onClick={() => setConfirmClearId(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="pub-btn-ghost f-mono text-xs"
                          onClick={() => setConfirmClearId(activeGroup.id)}
                        >
                          <TrashIcon size={11} /> 清空已配凭据
                        </button>
                      ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="pub-btn-ghost f-mono text-xs"
                      disabled={validatingKey}
                      onClick={() => void handleValidateProvider(activeGroup)}
                    >
                      {validatingKey ? '验活中...' : '一键验活'}
                    </button>
                    <button
                      type="button"
                      className="pub-btn-primary f-mono text-xs"
                      disabled={savingProvider}
                      onClick={() => void handleSaveProvider(activeGroup)}
                    >
                      {savingProvider ? '保存中...' : '保存并接入'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Provider Card Grid */}
            {visibleGroups.length === 0 ? (
              <div className="p-4 text-center f-mono text-xs" style={{ border: '1px dashed var(--rule)', color: 'var(--ink-muted)' }}>
                未找到匹配的模型厂商，可切换「全部官方厂商」或直接在下方「自定义模型端点」接入任意兼容网关。
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {visibleGroups.map((grp) => {
                  const selected = activeProviderId === grp.id;
                  return (
                    <button
                      key={grp.id}
                      type="button"
                      onClick={() => openProviderConfig(grp)}
                      className="text-left p-3 cursor-pointer transition-colors space-y-1.5"
                      style={{
                        border: `1px solid ${selected ? 'var(--signal)' : grp.anySet ? 'var(--ok)' : 'var(--rule)'}`,
                        background: selected ? 'var(--signal-tint)' : 'var(--paper)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="f-mono text-xs font-bold truncate" style={{ color: 'var(--ink)' }}>
                          {grp.label}
                        </span>
                        <span
                          className="f-mono text-[10px] shrink-0 px-1.5 py-0.5"
                          style={{
                            border: `1px solid ${grp.anySet ? 'var(--ok)' : 'var(--rule)'}`,
                            color: grp.anySet ? 'var(--ok)' : 'var(--ink-muted)',
                          }}
                        >
                          {grp.anySet ? '已接入' : '接入'}
                        </span>
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--ink-muted)' }}>
                        {PROVIDER_CN_HINTS[grp.id] || grp.items.map((i) => i.key).slice(0, 2).join(' · ')}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
};
