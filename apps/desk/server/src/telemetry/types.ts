export interface MetricDatum {
  label: string;
  value: string;
  accent?: 'signal' | 'ok';
}

export interface ServiceTelemetry {
  status: 'ok' | 'degraded' | 'offline';
  latencyMs?: number;
  updatedAt: number;
  items: MetricDatum[];
}

export interface BeszelNodeStatus {
  id: string;
  name: string;
  status: 'up' | 'down' | 'paused' | 'pending';
  cpuPct: number;
  memPct: number;
  diskPct: number;
  updatedAt: string;
}

export interface FanTelemetry {
  timestamp: string;
  mode: string;
  pwm: number;
  floor: number;
  cpuC: number | null;
  gpuC: number | null;
  hddC: number | null;
  ssdC: number | null;
  inletC: number | null;
  fansRpm: number[];
}

export interface ArrayDiskInfo {
  id: string;
  name: string;
  status: string;
  spundown: boolean;
  tempC: number | null;
  usedPct: number;
}

export interface ArraySummary {
  totalTiB: number;
  usedTiB: number;
  usedPct: number;
  spundownCount: number;
  diskCount: number;
  disks: ArrayDiskInfo[];
  cache: ArrayDiskInfo | null;
}

export interface HostTelemetrySnapshot {
  collectedAt: number;
  nas: {
    reachable: boolean;
    uptimeSec: number | null;
    fan: FanTelemetry | null;
    flashBackup: { status: string; timestamp: string; retained: number } | null;
    array: ArraySummary;
    docker: { total: number; running: number; containers: Array<{ name: string; state: string; status: string }> };
  };
  agentHost: {
    gatewayService: string;
    dashboardService: string;
    backup: {
      status: string;
      timestamp: string;
      hermesVersion: string;
      sqliteVerifiedCount: number;
      remoteSha256Verified: boolean;
      retainedCount: number;
    };
  };
}

export interface WeatherTelemetry {
  tempC: number;
  condition: string;
  code: number;
  label: string;
  updatedAt: number;
}

export interface AgentBriefTelemetry {
  online: boolean;
  gatewayRunning: boolean;
  platformStatus: string;
  backupOk: boolean;
  backupTime: string;
  summary: string;
}

export interface TelemetrySnapshotResponse {
  updatedAt: number;
  instruments: {
    nodes: BeszelNodeStatus[];
    fan: FanTelemetry | null;
    array: ArraySummary | null;
    docker: { total: number; running: number } | null;
    weather: WeatherTelemetry | null;
    agentBrief: AgentBriefTelemetry | null;
  };
  serviceMetrics: Record<string, ServiceTelemetry>;
}
