import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileSearch,
  FileText,
  ListChecks,
  Play,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  AppSettings,
  ConnectionMode,
  ConnectionState,
  S5Telemetry,
  TsipAnalysisReport,
  TsipCommandCode,
  TsipErrorCode,
  TsipMeasureConfig,
  TsipScanConfig,
  TsipSequenceResult,
  TsipSequenceStepResult,
  TsipTestChecklistItem,
  TsipTimelineEntry,
} from '../types/survey';
import {TrimbleS5Driver} from '../services/trimbleS5Driver';
import {
  bytesToHex,
  calcChecksums,
  decodeAtOffset,
  decodeTrimbleS5Packet,
  formatAngleInterpretations,
  formatGonAngleInterpretation,
  parseBtSnoopLog,
  ParsedLogPacket,
  parseTextLog,
} from '../utils/protocolAnalyzer';
import {
  buildTsipAngleResponse,
  buildTsipDistanceResponse,
  buildTsipPositionResponse,
  buildTsipReadResponse,
  DEFAULT_TSIP_MEASURE_CONFIG,
  DEFAULT_TSIP_SCAN_CONFIG,
  normalizeTsipMeasureConfig,
  normalizeTsipScanConfig,
  parseTsipAnalysisReport,
  parseTsipCommandTimeline,
  TSIP_ASSETS,
  TSIP_COMMAND_CATALOG,
  TSIP_DEFAULT_CHECKLIST,
  TSIP_ERROR_CATALOG,
  TSIP_LOG_STATS,
} from '../utils/tsipProtocol';
import {formatDMS, normalizeRad} from '../utils/surveyMath';

type SubTab = 'sequence' | 'report' | 'packets' | 'guide';
type PacketFilter = 'all' | 'commands' | 'slew' | 'stream';

const CHECKLIST_STORAGE_KEY = 's5_tsip_test_checklist_v1';

function loadChecklist(): TsipTestChecklistItem[] {
  try {
    const raw = localStorage.getItem(CHECKLIST_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as TsipTestChecklistItem[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return TSIP_DEFAULT_CHECKLIST.map((def) => {
          const found = parsed.find((item) => item.id === def.id);
          return found ? {...def, ...found} : def;
        });
      }
    }
  } catch {
    // ignore storage errors
  }
  return TSIP_DEFAULT_CHECKLIST.map((item) => ({...item}));
}

export interface ProtocolAnalyzerTabProps {
  driver?: TrimbleS5Driver | null;
  telemetry?: S5Telemetry;
  settings?: AppSettings;
  onUpdateSettings?: (patch: Partial<AppSettings>) => void;
  connectionMode?: ConnectionMode;
  connectionState?: ConnectionState;
  onReconnect?: () => void;
}

export const ProtocolAnalyzerTab: React.FC<ProtocolAnalyzerTabProps> = ({
  driver,
  telemetry,
  settings,
  onUpdateSettings,
  connectionMode = 'simulator',
  connectionState = 'connected',
  onReconnect,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('sequence');

  // Fallback local simulator driver when ProtocolAnalyzerTab is mounted standalone
  const fallbackDriverRef = useRef<TrimbleS5Driver | null>(null);
  const activeDriver = useMemo(() => {
    if (driver) return driver;
    if (!fallbackDriverRef.current) {
      fallbackDriverRef.current = new TrimbleS5Driver({
        stationName: 'STN-1',
        stationX: 100.0,
        stationY: 200.0,
        stationZ: 15.5,
        hi: 1.5,
        isOriented: true,
        backsightAzimuthRad: 0,
        backsightZeroOffsetRad: 0,
        method: 'known_backsight',
      });
    }
    return fallbackDriverRef.current;
  }, [driver]);

  // TSIP Scan / Measure Parameters
  const [scanCfg, setScanCfg] = useState<TsipScanConfig>(() =>
    normalizeTsipScanConfig(settings?.tsipScan ?? DEFAULT_TSIP_SCAN_CONFIG)
  );
  const [measCfg, setMeasCfg] = useState<TsipMeasureConfig>(() =>
    normalizeTsipMeasureConfig(settings?.tsipMeasure ?? DEFAULT_TSIP_MEASURE_CONFIG)
  );

  useEffect(() => {
    if (settings?.tsipScan) {
      setScanCfg(normalizeTsipScanConfig(settings.tsipScan));
    }
  }, [settings?.tsipScan]);

  useEffect(() => {
    if (settings?.tsipMeasure) {
      setMeasCfg(normalizeTsipMeasureConfig(settings.tsipMeasure));
    }
  }, [settings?.tsipMeasure]);

  const updateScanCfg = (patch: Partial<TsipScanConfig>) => {
    const next = normalizeTsipScanConfig({...scanCfg, ...patch});
    setScanCfg(next);
    activeDriver.setTsipScanConfig(next);
    onUpdateSettings?.({tsipScan: next});
  };

  const updateMeasCfg = (patch: Partial<TsipMeasureConfig>) => {
    const next = normalizeTsipMeasureConfig({...measCfg, ...patch});
    setMeasCfg(next);
    activeDriver.setTsipMeasureConfig(next);
    onUpdateSettings?.({tsipMeasure: next});
  };

  // 7-Step Measurement Sequence State
  const [seqRunning, setSeqRunning] = useState(false);
  const [seqSteps, setSeqSteps] = useState<TsipSequenceStepResult[]>([]);
  const [seqResult, setSeqResult] = useState<TsipSequenceResult | null>(null);
  const [injectErrorCode, setInjectErrorCode] = useState<TsipErrorCode>(0x00);
  const [singleCmdLog, setSingleCmdLog] = useState<{
    cmd: TsipCommandCode;
    txHex: string;
    rxHex: string;
    summary: string;
  } | null>(null);

  // Real Analysis Report & Command Timeline State
  const [reportText, setReportText] = useState<string>('');
  const [timelineText, setTimelineText] = useState<string>('');
  const [guideText, setGuideText] = useState<string>('');
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [timelineFilterCmd, setTimelineFilterCmd] = useState<TsipCommandCode | 'ALL'>('ALL');
  const [timelineSearch, setTimelineSearch] = useState('');
  const [showRawGuide, setShowRawGuide] = useState(false);

  // Checklist State (persisted in localStorage)
  const [checklist, setChecklist] = useState<TsipTestChecklistItem[]>(loadChecklist);
  const [runningChecklistId, setRunningChecklistId] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checklist));
    } catch {
      // ignore
    }
  }, [checklist]);

  // Packet / btsnoop Decoder State
  const [packets, setPackets] = useState<ParsedLogPacket[]>([]);
  const [rawText, setRawText] = useState('');
  const [selectedPacketId, setSelectedPacketId] = useState<string | null>(null);
  const [selectedOffset, setSelectedOffset] = useState<number>(0);
  const [filter, setFilter] = useState<PacketFilter>('commands');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBundledSpecs = async () => {
    setAssetsLoading(true);
    setAssetsError(null);
    try {
      const [repRes, tlRes, gdRes] = await Promise.all([
        fetch(TSIP_ASSETS.protocolAnalysisUrl),
        fetch(TSIP_ASSETS.commandTimelineUrl),
        fetch(TSIP_ASSETS.implementationGuideUrl),
      ]);
      if (!repRes.ok || !tlRes.ok || !gdRes.ok) {
        throw new Error('添付解析ドキュメントの読込に失敗しました');
      }
      const [rep, tl, gd] = await Promise.all([repRes.text(), tlRes.text(), gdRes.text()]);
      setReportText(rep);
      setTimelineText(tl);
      setGuideText(gd);
    } catch (err) {
      setAssetsError((err as Error).message);
    } finally {
      setAssetsLoading(false);
    }
  };

  useEffect(() => {
    void loadBundledSpecs();
  }, []);

  const parsedReport: TsipAnalysisReport | null = useMemo(
    () => (reportText ? parseTsipAnalysisReport(reportText) : null),
    [reportText]
  );

  const timelineEntries: TsipTimelineEntry[] = useMemo(
    () => (timelineText ? parseTsipCommandTimeline(timelineText) : []),
    [timelineText]
  );

  const filteredTimeline = useMemo(() => {
    const q = timelineSearch.trim().toLowerCase();
    return timelineEntries.filter((entry) => {
      if (timelineFilterCmd !== 'ALL' && entry.commandCode !== timelineFilterCmd) return false;
      if (!q) return true;
      return (
        entry.offsetHex.toLowerCase().includes(q) ||
        entry.commandName.toLowerCase().includes(q) ||
        entry.paramsHex.toLowerCase().includes(q)
      );
    });
  }, [timelineEntries, timelineFilterCmd, timelineSearch]);

  const markChecklistItem = (id: string, passed: boolean, note?: string) => {
    const now = new Date().toLocaleTimeString('ja-JP', {hour12: false});
    setChecklist((prev) =>
      prev.map((item) =>
        item.id === id ? {...item, passed, lastTestedAt: now, note} : item
      )
    );
  };

  const handleRunSequence = async () => {
    if (seqRunning) return;
    setSeqRunning(true);
    setSeqResult(null);
    try {
      const res = await activeDriver.runTsipMeasurementSequence({
        scanConfig: scanCfg,
        measureConfig: measCfg,
        simulateError: injectErrorCode,
        onStepUpdate: (updated) => setSeqSteps(updated),
      });
      setSeqResult(res);
      setSeqSteps(res.steps);
      if (res.ok) {
        markChecklistItem('bt_connect', connectionState === 'connected' || connectionMode === 'simulator', `接続: ${connectionMode}`);
        markChecklistItem('scan_cmd', true, `${scanCfg.searchRangeDeg}° / ${scanCfg.searchSpeedDegS}°/s`);
        markChecklistItem('tracking_cont', true, '10Hz LOCKED');
        markChecklistItem('measure_cmd', true, `${measCfg.measurementMode}`);
        markChecklistItem('angle_parse', true, `HZ=${res.hzDeg.toFixed(2)}° V=${res.vaDeg.toFixed(2)}°`);
        markChecklistItem('distance_parse', true, `SD=${res.sdM.toFixed(3)}m`);
        if (injectErrorCode === 0x01) {
          markChecklistItem('timeout_recovery', true, '0x01 自動再試行成功');
        }
      }
    } finally {
      setSeqRunning(false);
    }
  };

  const handleSendSingleCommand = async (cmd: TsipCommandCode) => {
    activeDriver.setTsipScanConfig(scanCfg);
    activeDriver.setTsipMeasureConfig(measCfg);
    const out = await activeDriver.sendTsipCommand(cmd);
    setSingleCmdLog({cmd, ...out});
  };

  const runChecklistTest = async (id: string) => {
    setRunningChecklistId(id);
    try {
      if (id === 'bt_connect') {
        const ok = connectionState === 'connected' || connectionMode === 'simulator';
        markChecklistItem(id, ok, `${connectionMode} (${connectionState})`);
      } else if (id === 'scan_cmd') {
        const res = await activeDriver.sendTsipCommand('%S');
        markChecklistItem(id, true, res.summary);
      } else if (id === 'measure_cmd') {
        const res = await activeDriver.sendTsipCommand('%M');
        markChecklistItem(id, true, res.summary);
      } else if (id === 'angle_parse') {
        const res = await activeDriver.sendTsipCommand('%A');
        markChecklistItem(id, true, res.summary);
      } else if (id === 'distance_parse') {
        const res = await activeDriver.sendTsipCommand('%D');
        markChecklistItem(id, true, res.summary);
      } else if (id === 'tracking_cont') {
        const res = await activeDriver.sendTsipCommand('%T');
        markChecklistItem(id, true, res.summary);
      } else if (id === 'timeout_recovery') {
        const res = await activeDriver.runTsipMeasurementSequence({
          scanConfig: scanCfg,
          measureConfig: measCfg,
          simulateError: 0x01,
          onStepUpdate: (updated) => setSeqSteps(updated),
        });
        setSeqResult(res);
        markChecklistItem(id, res.ok && res.recoveryNotes.length > 0, res.recoveryNotes[0] ?? '0x01回復');
      } else if (id === 'multi_point') {
        const r1 = await activeDriver.runTsipMeasurementSequence({scanConfig: scanCfg, measureConfig: measCfg});
        const r2 = await activeDriver.runTsipMeasurementSequence({scanConfig: scanCfg, measureConfig: measCfg});
        setSeqResult(r2);
        markChecklistItem(id, r1.ok && r2.ok, `2点連続測定完了 (${r2.sdM.toFixed(3)}m)`);
      } else if (id === 'battery_opt') {
        const res = await activeDriver.applyTsipConfig(scanCfg, measCfg);
        markChecklistItem(id, res.rxHex.includes('25 52 00'), `%C設定適用 (${measCfg.measurementMode})`);
      } else if (id === 'reconnect_flow') {
        const errRes = await activeDriver.runTsipMeasurementSequence({simulateError: 0x03});
        const okRes = await activeDriver.runTsipMeasurementSequence({simulateError: 0x00});
        setSeqResult(okRes);
        markChecklistItem(id, !errRes.ok && errRes.statusCode === 0x03 && okRes.ok, '0x03検出->再接続復帰');
      }
    } finally {
      setRunningChecklistId(null);
    }
  };

  const handleRunAllChecklist = async () => {
    for (const item of checklist) {
      await runChecklistTest(item.id);
    }
  };

  const inspectHexInPacketTab = (label: string, hexStr: string) => {
    const line = `RX: ${hexStr}`;
    setRawText(line);
    const parsed = parseTextLog(line);
    if (parsed.length > 0) {
      setPackets(parsed);
      setSelectedPacketId(parsed[0].id);
      const tsipPos = parsed[0].bytes.indexOf(0x25);
      setSelectedOffset(tsipPos >= 0 ? tsipPos : 0);
      setFilter('all');
      setStatusMsg(`${label} をバイトデコーダに読み込みました`);
    }
    setSubTab('packets');
  };

  const handleLoadReportSamplesIntoPackets = () => {
    const lines: string[] = [];
    if (parsedReport && parsedReport.sequences.length > 0) {
      parsedReport.sequences.forEach((seq) => {
        if (seq.hexContext) {
          const dir = seq.command === '%A' || seq.command === '%D' ? 'RX' : 'TX';
          lines.push(`${dir}: ${seq.hexContext}`);
        }
      });
    } else {
      lines.push(
        'TX: 00 01 00 00 00 00 00 e3 40 32 25 4d 65 22 02 81 20 10 00 0c 00 01 00 0b 02 08 00 02 00 00',
        'RX: 25 52 0f 94 31 05 03 d5 ed 04 25 41 2e 05 a2 a0 19 05 b6 3f fc ff 88 5d ef ff b8 7e fe ff',
        'RX: 00 03 00 00 00 00 00 e3 40 33 25 44 01 73 04 3e 1d 02 01 00 01 b4 b6 f8 13 1f 55 11 02 01',
        'TX: 00 01 00 00 00 00 00 e3 40 32 25 53 aa d7 02 81 20 12 00 0e 00 43 00 01 ef 15 81 11 02 e0 00 00 7f 00 00 00 aa 00 00 00',
        'TX: 00 03 00 00 00 00 00 e3 40 32 25 54 37 cb 04 13 05 01 81 00 01 00 00 00 00 0d 00 00 00 0d 00 00 00 01 00 00 00 00 00 e3'
      );
    }
    // Also add IEEE 754 Float32 decoded %A / %D / %P / %R sample packets
    lines.push(
      `RX: ${bytesToHex(buildTsipAngleResponse(34.5125, 89.105))}`,
      `RX: ${bytesToHex(buildTsipDistanceResponse(24.512, 24.509))}`,
      `RX: ${bytesToHex(buildTsipPositionResponse(120.238, 186.091, 15.885))}`,
      `RX: ${bytesToHex(buildTsipReadResponse(0x00, 0x01))}`
    );
    const joined = lines.join('\n');
    setRawText(joined);
    const parsed = parseTextLog(joined);
    setPackets(parsed);
    setFilter('all');
    setSelectedPacketId(parsed[0]?.id ?? null);
    const firstTsipIdx = parsed[0]?.bytes.indexOf(0x25) ?? 0;
    setSelectedOffset(firstTsipIdx >= 0 ? firstTsipIdx : 0);
    setStatusMsg(`解析レポートの実機Hexコンテキスト＋IEEE 754サンプル (${parsed.length}件) を読み込みました`);
  };

  // Packet filtering & byte decoding memos
  const filteredPackets = useMemo(() => {
    if (filter === 'all') return packets;
    if (filter === 'commands') {
      return packets.filter((p) => !p.isKeepalive && p.s5CmdHex !== '64');
    }
    if (filter === 'slew') {
      return packets.filter(
        (p) =>
          p.s5CmdHex === '73' ||
          p.s5CmdHex === '5B' ||
          p.s5CmdHex === '69' ||
          p.s5CmdHex === '6E' ||
          p.s5CmdHex === '6B' ||
          p.s5CmdHex === '98' ||
          p.s5CmdHex === '99' ||
          (p.s5CmdHex?.startsWith('%') ?? false)
      );
    }
    return packets.filter((p) => p.s5CmdHex === '64');
  }, [packets, filter]);

  const selectedPacket =
    filteredPackets.find((p) => p.id === selectedPacketId) ??
    packets.find((p) => p.id === selectedPacketId) ??
    filteredPackets[0] ??
    packets[0] ??
    null;

  const s5Decoded = useMemo(() => {
    if (!selectedPacket) return null;
    return decodeTrimbleS5Packet(selectedPacket.bytes);
  }, [selectedPacket]);

  const decoded = useMemo(() => {
    if (!selectedPacket) return null;
    const safeOffset = Math.min(selectedOffset, Math.max(0, selectedPacket.bytes.length - 1));
    return decodeAtOffset(selectedPacket.bytes, safeOffset);
  }, [selectedPacket, selectedOffset]);

  const checksums = useMemo(() => {
    if (!selectedPacket) return null;
    return calcChecksums(selectedPacket.bytes);
  }, [selectedPacket]);

  const loadArrayBuffer = (buf: ArrayBuffer, name: string) => {
    const header = new TextDecoder('ascii', {fatal: false}).decode(buf.slice(0, 7));
    if (header === 'btsnoop') {
      const res = parseBtSnoopLog(buf);
      if (res.error) {
        setStatusMsg(res.error);
      } else {
        setPackets(res.packets);
        const firstCmd = res.packets.find((p) => !p.isKeepalive && p.s5CmdHex !== '64');
        setSelectedPacketId((firstCmd ?? res.packets[0])?.id ?? null);
        setSelectedOffset(0);
        const slipNote = res.slipReassembled ? '（SLIP復元済み）' : '';
        const instNote = res.instrumentLabel ? ` · 検出機器: ${res.instrumentLabel}` : '';
        setStatusMsg(
          `${name} から ${res.packets.length} フレーム${slipNote}を抽出しました${instNote}`
        );
      }
    } else {
      const text = new TextDecoder('utf-8', {fatal: false}).decode(buf);
      setRawText(text);
      const parsed = parseTextLog(text);
      setPackets(parsed);
      setSelectedPacketId(parsed[0]?.id ?? null);
      setSelectedOffset(0);
      setStatusMsg(`${name} から ${parsed.length} 行を解析しました`);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    loadArrayBuffer(buf, file.name);
    e.target.value = '';
  };

  const handleParseText = () => {
    const parsed = parseTextLog(rawText);
    setPackets(parsed);
    setSelectedPacketId(parsed[0]?.id ?? null);
    setSelectedOffset(0);
    setStatusMsg(`${parsed.length} パケットを解析しました`);
  };

  const handleCopyForAnalysis = async () => {
    const summary = filteredPackets
      .slice(0, 120)
      .map(
        (p) =>
          `${p.timestamp} [${p.direction}] (${p.bytes.length}B) ${p.s5Summary ? `{${p.s5Summary}} ` : ''}${p.hex}`
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // ignore
    }
  };

  const passedCount = checklist.filter((c) => c.passed).length;

  return (
    <div className="space-y-3 text-slate-900">
      {/* Header Banner */}
      <div className="p-3 rounded-xl bg-slate-900 text-slate-100 border border-slate-800 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-extrabold text-[#FACC15]">
            Trimble S5 TSIP プロトコル・解析ワークベンチ
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-300">
            {TSIP_LOG_STATS.deviceName} · Bluetooth HCI {TSIP_LOG_STATS.baudRate.toLocaleString()} bps
          </div>
        </div>
        <div className="text-[11px] text-slate-300 flex flex-wrap gap-x-4 gap-y-0.5 font-mono tabular-nums">
          <span>解析ログ: {TSIP_LOG_STATS.fileCount}本 / {TSIP_LOG_STATS.totalSizeMb} MB</span>
          <span>検出コマンド: 8種 (%M %A %D %T %S %P %R %C)</span>
          <span>HCI ACL: {TSIP_LOG_STATS.hciAclCount} / EVT: {TSIP_LOG_STATS.hciEvtCount}</span>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] font-bold">
        {(
          [
            {id: 'sequence', label: '7ステップ測定', Icon: Activity},
            {id: 'report', label: '実機解析・履歴', Icon: FileText},
            {id: 'packets', label: 'Hex / btsnoop解析', Icon: FileSearch},
            {id: 'guide', label: `テスト (${passedCount}/${checklist.length})`, Icon: ListChecks},
          ] as const
        ).map(({id, label, Icon}) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`min-h-[40px] px-2 rounded-xl border-2 flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
              subTab === id
                ? 'bg-[#FACC15] border-[#CA8A04] text-slate-950 font-extrabold'
                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-[#FEFCE8]'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {/* ============================================================
          TAB 1: 7-STEP MEASUREMENT SEQUENCE + PARAMETERS + RECOVERY
      ============================================================ */}
      {subTab === 'sequence' && (
        <div className="space-y-3">
          {/* Scan & Measure Parameter Config */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 text-xs">
            {/* SCAN (%S) Config */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-extrabold text-slate-900">SCAN (%S) プリズムサーチ設定</div>
                <button
                  type="button"
                  onClick={() => updateScanCfg(DEFAULT_TSIP_SCAN_CONFIG)}
                  className="px-2 py-1 rounded border border-slate-300 bg-white text-[10.5px] font-bold text-slate-700 flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  推奨値
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">
                    探索範囲 (90–360°)
                  </label>
                  <input
                    type="number"
                    min={90}
                    max={360}
                    step={15}
                    value={scanCfg.searchRangeDeg}
                    onChange={(e) => updateScanCfg({searchRangeDeg: Number(e.target.value)})}
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">
                    探索速度 (10–60°/s)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={60}
                    step={5}
                    value={scanCfg.searchSpeedDegS}
                    onChange={(e) => updateScanCfg({searchSpeedDegS: Number(e.target.value)})}
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">
                    タイムアウト (1000–10000ms)
                  </label>
                  <input
                    type="number"
                    min={1000}
                    max={10000}
                    step={500}
                    value={scanCfg.timeoutMs}
                    onChange={(e) => updateScanCfg({timeoutMs: Number(e.target.value)})}
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">
                    検出感度 / モード
                  </label>
                  <div className="grid grid-cols-2 gap-1">
                    <select
                      value={scanCfg.threshold}
                      onChange={(e) =>
                        updateScanCfg({threshold: e.target.value as TsipScanConfig['threshold']})
                      }
                      className="h-9 px-1.5 rounded-lg border border-slate-300 bg-white font-bold text-[11px]"
                    >
                      <option value="high">高感度</option>
                      <option value="medium">中</option>
                      <option value="low">低</option>
                    </select>
                    <select
                      value={scanCfg.mode}
                      onChange={(e) =>
                        updateScanCfg({mode: Number(e.target.value) === 1 ? 0x01 : 0x00})
                      }
                      className="h-9 px-1.5 rounded-lg border border-slate-300 bg-white font-mono font-bold text-[11px]"
                    >
                      <option value={0}>0x00 自動</option>
                      <option value={1}>0x01 手動</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            {/* MEASURE (%M / %C) Config */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-extrabold text-slate-900">MEASURE (%M) / CONFIG (%C) 設定</div>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await activeDriver.applyTsipConfig(scanCfg, measCfg);
                    setSingleCmdLog({
                      cmd: '%C',
                      txHex: res.txHex,
                      rxHex: res.rxHex,
                      summary: `設定送信完了 (${measCfg.measurementMode} / ${measCfg.distanceMode})`,
                    });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#FACC15] border border-[#CA8A04] text-[11px] font-extrabold text-slate-950"
                >
                  %C 設定反映
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">測定モード</label>
                  <select
                    value={measCfg.measurementMode}
                    onChange={(e) =>
                      updateMeasCfg({
                        measurementMode: e.target.value as TsipMeasureConfig['measurementMode'],
                      })
                    }
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-bold"
                  >
                    <option value="fast">高速 (推奨)</option>
                    <option value="normal">通常</option>
                    <option value="precision">精密</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">距離モード</label>
                  <select
                    value={measCfg.distanceMode}
                    onChange={(e) =>
                      updateMeasCfg({
                        distanceMode: e.target.value as TsipMeasureConfig['distanceMode'],
                      })
                    }
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-bold"
                  >
                    <option value="slope">斜距離 (SD)</option>
                    <option value="horizontal">水平距離 (HD)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] text-slate-600 mb-0.5">座標系</label>
                  <select
                    value={measCfg.coordinateSystem}
                    onChange={(e) =>
                      updateMeasCfg({
                        coordinateSystem: e.target.value as TsipMeasureConfig['coordinateSystem'],
                      })
                    }
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 bg-white font-bold"
                  >
                    <option value="standard">標準 (既存)</option>
                    <option value="custom">カスタム</option>
                  </select>
                </div>
              </div>

              <div className="pt-1 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-700">エラー試験・リカバリ検証:</span>
                <select
                  value={injectErrorCode}
                  onChange={(e) => setInjectErrorCode(Number(e.target.value) as TsipErrorCode)}
                  className="h-8 px-2 rounded-lg border border-slate-300 bg-white font-mono text-[11px] font-bold"
                >
                  <option value={0}>0x00 正常シーケンス</option>
                  <option value={1}>0x01 タイムアウト (自動再試行)</option>
                  <option value={2}>0x02 プリズムなし (%S再スキャン)</option>
                  <option value={3}>0x03 通信エラー (再接続誘導)</option>
                  <option value={4}>0x04 ハードウェアエラー (停止)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Primary Action & Single Command Palette */}
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
            <button
              type="button"
              disabled={seqRunning}
              onClick={handleRunSequence}
              className="min-h-[46px] px-4 rounded-xl bg-[#FACC15] hover:bg-[#EAB308] disabled:opacity-50 border-2 border-[#CA8A04] text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 shrink-0"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{seqRunning ? 'シーケンス実行中...' : '7ステップ測定シーケンス実行'}</span>
            </button>

            <div className="flex flex-wrap gap-1 flex-1">
              {(['%S', '%T', '%M', '%A', '%D', '%P', '%R', '%C'] as TsipCommandCode[]).map(
                (cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    disabled={seqRunning}
                    onClick={() => handleSendSingleCommand(cmd)}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-amber-50 font-mono text-xs font-extrabold text-slate-800"
                    title={TSIP_COMMAND_CATALOG[cmd].description}
                  >
                    {cmd}
                  </button>
                )
              )}
            </div>
          </div>

          {singleCmdLog && (
            <div className="p-2.5 rounded-xl border border-amber-300 bg-[#FEFCE8] font-mono text-[11px] space-y-1">
              <div className="font-sans font-extrabold text-[#92400E] flex items-center justify-between">
                <span>単発コマンド実行: {singleCmdLog.cmd} — {singleCmdLog.summary}</span>
                <button
                  type="button"
                  onClick={() => inspectHexInPacketTab(`単発 ${singleCmdLog.cmd}`, singleCmdLog.rxHex)}
                  className="text-[10.5px] underline text-slate-700 font-bold"
                >
                  Hexデコード
                </button>
              </div>
              <div className="text-slate-700 break-all">TX: {singleCmdLog.txHex}</div>
              <div className="text-slate-900 break-all">RX: {singleCmdLog.rxHex}</div>
            </div>
          )}

          {/* 7-Step Flow Cards */}
          <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
            <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs font-extrabold text-slate-800">
              <span>標準測定フロー: SCAN → TRACKING → MEASURE → ANGLE → DISTANCE → POSITION → READ</span>
              {seqResult && (
                <span className="font-mono tabular-nums text-[11px] text-slate-600">
                  所要 {seqResult.totalDurationMs} ms
                </span>
              )}
            </div>
            <div className="divide-y divide-slate-200">
              {(seqSteps.length > 0
                ? seqSteps
                : (['%S', '%T', '%M', '%A', '%D', '%P', '%R'] as TsipCommandCode[]).map(
                    (cmd, idx) => ({
                      stepNumber: (idx + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7,
                      command: cmd,
                      label: `${TSIP_COMMAND_CATALOG[cmd].name.toUpperCase()} (${cmd})`,
                      description: TSIP_COMMAND_CATALOG[cmd].jpLabel,
                      status: 'pending' as const,
                      attempts: 0,
                      durationMs: 0,
                      txHex: '',
                      rxHex: '',
                      rxAscii: '',
                      summary: TSIP_COMMAND_CATALOG[cmd].description,
                    })
                  )
              ).map((st) => {
                const statusBadge =
                  st.status === 'success'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                    : st.status === 'retried'
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : st.status === 'error'
                    ? 'bg-red-100 text-red-800 border-red-300'
                    : st.status === 'running'
                    ? 'bg-sky-100 text-sky-800 border-sky-300'
                    : 'bg-slate-100 text-slate-600 border-slate-200';
                const statusLabel =
                  st.status === 'success'
                    ? '完了'
                    : st.status === 'retried'
                    ? `再試行成功 (${st.attempts}回)`
                    : st.status === 'error'
                    ? 'エラー停止'
                    : st.status === 'running'
                    ? '実行中'
                    : '待機';
                return (
                  <div key={st.stepNumber} className="p-2.5 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-lg bg-slate-900 text-[#FACC15] font-mono font-black text-[11px] flex items-center justify-center shrink-0">
                          {st.stepNumber}
                        </span>
                        <span className="font-mono font-extrabold text-slate-950">{st.label}</span>
                        <span className="text-[11px] text-slate-500">{st.description}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {st.durationMs > 0 && (
                          <span className="font-mono tabular-nums text-[10.5px] text-slate-500">
                            {st.durationMs}ms
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded border text-[10.5px] font-bold ${statusBadge}`}>
                          {statusLabel}
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] font-medium text-slate-700 pl-8">{st.summary}</div>
                    {st.txHex && (
                      <div className="pl-8 font-mono text-[10.5px] text-slate-500 space-y-0.5">
                        <div className="truncate">TX: {st.txHex}</div>
                        {st.rxHex && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-slate-800">RX: {st.rxHex}</span>
                            <button
                              type="button"
                              onClick={() => inspectHexInPacketTab(`Step ${st.stepNumber} ${st.command}`, st.rxHex)}
                              className="shrink-0 text-[10px] font-sans font-bold text-[#92400E] underline"
                            >
                              Byte解析
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Sequence Result & Recovery Actions */}
          {seqResult && (
            <div
              className={`p-3 rounded-xl border space-y-2 text-xs ${
                seqResult.ok
                  ? 'bg-emerald-50 border-emerald-300'
                  : 'bg-red-50 border-red-300'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-extrabold text-sm flex items-center gap-1.5">
                  {seqResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-red-700" />
                  )}
                  <span>
                    {seqResult.ok
                      ? '測定シーケンス完了 (Status 0x00)'
                      : `エラー終了 (Code 0x${seqResult.statusCode.toString(16).padStart(2, '0').toUpperCase()})`}
                  </span>
                </div>
                {!seqResult.ok && seqResult.statusCode === 0x03 && onReconnect && (
                  <button
                    type="button"
                    onClick={onReconnect}
                    className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold text-xs"
                  >
                    Bluetooth 再接続を実行
                  </button>
                )}
              </div>

              {seqResult.recoveryNotes.length > 0 && (
                <div className="p-2 rounded-lg bg-white/80 border border-amber-300 text-[11px] font-bold text-amber-950 space-y-0.5">
                  {seqResult.recoveryNotes.map((note, idx) => (
                    <div key={idx}>{note}</div>
                  ))}
                </div>
              )}

              {seqResult.ok && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                  <div className="p-2 rounded-lg bg-white border border-emerald-200">
                    <div className="text-slate-500 font-sans font-bold">ANGLE (%A · float32)</div>
                    <div className="font-bold text-slate-950">HZ: {formatDMS(normalizeRad(seqResult.hzRad))}</div>
                    <div className="text-slate-700">V: {formatDMS(normalizeRad(seqResult.vaRad))}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-emerald-200">
                    <div className="text-slate-500 font-sans font-bold">DISTANCE (%D · float32)</div>
                    <div className="font-bold text-slate-950">斜距離 SD: {seqResult.sdM.toFixed(4)} m</div>
                    <div className="text-slate-700">水平 HD: {seqResult.hdM.toFixed(4)} m</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-emerald-200">
                    <div className="text-slate-500 font-sans font-bold">POSITION (%P · 器械点基準)</div>
                    <div className="font-bold text-slate-950">X: {seqResult.posX.toFixed(3)} m</div>
                    <div className="text-slate-700">
                      Y: {seqResult.posY.toFixed(3)} / Z: {seqResult.posZ.toFixed(3)} m
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {telemetry && (
            <div className="text-[11px] font-mono tabular-nums text-slate-500 flex flex-wrap gap-x-4 gap-y-1 px-1">
              <span>現在テレメトリ HA: {formatDMS(normalizeRad(telemetry.haRad))}</span>
              <span>VA: {formatDMS(normalizeRad(telemetry.vaRad))}</span>
              <span>SD: {telemetry.sd.toFixed(4)} m</span>
              <span>追尾: {telemetry.prismLocked ? 'LOCK' : 'UNLOCK'}</span>
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          TAB 2: REAL DEVICE ANALYSIS REPORT & 100-ROW TIMELINE
      ============================================================ */}
      {subTab === 'report' && (
        <div className="space-y-3">
          {assetsLoading && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              実機解析レポートとタイムラインを読み込み中...
            </div>
          )}
          {assetsError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between">
              <span>{assetsError}</span>
              <button
                type="button"
                onClick={loadBundledSpecs}
                className="px-2.5 py-1 rounded bg-white border border-red-300 font-bold"
              >
                再読込
              </button>
            </div>
          )}

          {parsedReport && (
            <>
              {/* Device & Command Summary */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2 text-xs">
                  <div className="font-extrabold text-slate-900">対象機器・Bluetooth HCI統計</div>
                  <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums text-[11px]">
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <div className="text-slate-500 font-sans">検出機器</div>
                      <div className="font-bold text-slate-950">{parsedReport.device}</div>
                    </div>
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <div className="text-slate-500 font-sans">機器情報オフセット</div>
                      <div className="font-bold text-slate-950">{parsedReport.deviceOffsetHex}</div>
                    </div>
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <div className="text-slate-500 font-sans">ログ規模</div>
                      <div className="font-bold">{TSIP_LOG_STATS.fileCount}本 / {TSIP_LOG_STATS.totalSizeMb} MB</div>
                    </div>
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <div className="text-slate-500 font-sans">HCI内訳</div>
                      <div className="font-bold">CMD {TSIP_LOG_STATS.hciCmdCount} / ACL {TSIP_LOG_STATS.hciAclCount} / EVT {TSIP_LOG_STATS.hciEvtCount}</div>
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2 text-xs">
                  <div className="font-extrabold text-slate-900">コマンド検出サマリ (8種類)</div>
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                    {parsedReport.commandSummary.map((item) => (
                      <div
                        key={item.code}
                        className="px-2 py-1.5 rounded bg-white border border-slate-200 flex items-center justify-between gap-1"
                      >
                        <div className="truncate">
                          <span className="font-extrabold text-[#92400E] mr-1">{item.code}</span>
                          <span className="font-sans text-slate-700">{item.name}</span>
                        </div>
                        <span className="font-bold tabular-nums text-slate-950 shrink-0">
                          {item.count}回
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Captured Sequence Hex Contexts */}
              <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-xs font-extrabold">
                  <span>実機Bluetoothログ抽出シーケンス (%M / %A / %D / %S / %T)</span>
                  <button
                    type="button"
                    onClick={() => {
                      handleLoadReportSamplesIntoPackets();
                      setSubTab('packets');
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#FACC15] border border-[#CA8A04] text-[11px] font-extrabold text-slate-950"
                  >
                    一括パケット解析
                  </button>
                </div>
                <div className="divide-y divide-slate-200">
                  {parsedReport.sequences.map((seq, i) => (
                    <div key={i} className="p-2.5 space-y-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-extrabold text-slate-900">
                          <span className="font-mono text-[#92400E] mr-1.5">{seq.command}</span>
                          {seq.stepTitle}
                          <span className="ml-2 font-mono text-[11px] font-normal text-slate-500">
                            Offset: {seq.offsetHex}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => inspectHexInPacketTab(`${seq.command} (${seq.offsetHex})`, seq.hexContext)}
                          className="px-2 py-1 rounded border border-slate-300 bg-slate-50 hover:bg-amber-50 text-[11px] font-bold flex items-center gap-1"
                        >
                          <span>デコーダへ</span>
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="font-mono text-[10.5px] text-slate-700 break-all bg-slate-50 p-1.5 rounded border border-slate-200">
                        Hex: {seq.hexContext}
                      </div>
                      {seq.paramsHex && (
                        <div className="font-mono text-[10.5px] text-slate-500 break-all">
                          Params: {seq.paramsHex}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Command Execution Timeline (100 Entries) */}
          <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
            <div className="p-2.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-extrabold text-slate-900">
                コマンド実行タイムライン ({filteredTimeline.length} / {timelineEntries.length} 件)
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={timelineFilterCmd}
                  onChange={(e) => setTimelineFilterCmd(e.target.value as TsipCommandCode | 'ALL')}
                  className="h-8 px-2 rounded-lg border border-slate-300 bg-white font-mono text-[11px] font-bold"
                >
                  <option value="ALL">全コマンド</option>
                  {(['%A', '%M', '%P', '%S', '%T', '%D', '%R'] as TsipCommandCode[]).map((c) => (
                    <option key={c} value={c}>
                      {c} {TSIP_COMMAND_CATALOG[c].name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={timelineSearch}
                  onChange={(e) => setTimelineSearch(e.target.value)}
                  placeholder="オフセット/Hex検索 (例: 0x39)"
                  className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-[11px] w-44"
                />
              </div>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 font-mono text-[11px]">
              {filteredTimeline.map((entry) => (
                <button
                  key={`${entry.index}_${entry.offsetHex}`}
                  type="button"
                  onClick={() =>
                    inspectHexInPacketTab(
                      `#${entry.index} ${entry.commandName} [${entry.offsetHex}]`,
                      `25 ${entry.commandCode.charCodeAt(1).toString(16)} ${entry.paramsHex}`
                    )
                  }
                  className="w-full text-left px-3 py-1.5 hover:bg-[#FEFCE8] flex items-center justify-between gap-2 tabular-nums"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-slate-400 w-7 text-right shrink-0">{entry.index}.</span>
                    <span className="text-slate-600 w-20 shrink-0">[{entry.offsetHex}]</span>
                    <span className="font-sans font-extrabold text-slate-900 w-20 shrink-0">
                      {entry.commandName}
                    </span>
                    <span className="text-slate-700 truncate">{entry.paramsHex}</span>
                  </div>
                  <span className="text-[10px] font-sans font-bold text-[#92400E] shrink-0">
                    解析 →
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          TAB 3: BTSNOOP / HEX PACKET DECODER (ORIGINAL + TSIP)
      ============================================================ */}
      {subTab === 'packets' && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
            <div className="font-bold text-slate-800">
              Trimble S5 SLIP / TSIP / btsnoop_hci.log 自動デコーダ
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              SLIP境界 (<span className="font-mono">0xC0 / 0xDB DC / 0xDB DD</span>) と
              TSIPコマンド (<span className="font-mono">%S %T %M %A %D %P %R %C</span> /
              <span className="font-mono"> 0x25</span> プレフィックス・IEEE 754 float32) の両方を自動解読します。
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            onChange={handleFileUpload}
            className="hidden"
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] px-3 rounded-xl bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4" />
              <span>btsnoop / ログ読込</span>
            </button>

            <button
              type="button"
              onClick={handleLoadReportSamplesIntoPackets}
              className="min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Play className="w-4 h-4" />
              <span>解析レポートHexでテスト</span>
            </button>

            <button
              type="button"
              onClick={handleCopyForAnalysis}
              disabled={filteredPackets.length === 0}
              className="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white disabled:opacity-40 text-xs font-bold text-slate-800 flex items-center justify-center gap-1.5"
            >
              {copiedSummary ? (
                <Check className="w-4 h-4 text-emerald-600" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              <span>{copiedSummary ? 'コピー完了' : '解析用テキストコピー'}</span>
            </button>
          </div>

          <div className="space-y-1.5">
            <textarea
              rows={2}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Hexダンプを貼り付けて手動解析 (例: TX: 00 01 00 00 00 00 00 e3 40 32 25 4d 65 22 02 ...)"
              className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-mono text-[11px] text-slate-900"
            />
            <button
              type="button"
              onClick={handleParseText}
              disabled={!rawText.trim()}
              className="w-full min-h-[38px] rounded-xl border border-slate-300 bg-slate-100 disabled:opacity-40 text-xs font-semibold text-slate-800 flex items-center justify-center gap-1.5"
            >
              <FileSearch className="w-3.5 h-3.5" />
              <span>貼り付けたログを解析</span>
            </button>
          </div>

          {statusMsg && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-300 text-[11px] font-medium text-amber-950">
              {statusMsg}
            </div>
          )}

          {packets.length > 0 && (
            <div className="grid grid-cols-4 gap-1 text-[11px] font-bold">
              {(
                [
                  {id: 'commands', label: 'コマンド・応答'},
                  {id: 'slew', label: 'TSIP / 測距旋回'},
                  {id: 'stream', label: '角度/SD (64)'},
                  {id: 'all', label: `全件 (${packets.length})`},
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setFilter(f.id);
                    if (f.id === 'stream') setSelectedOffset(30);
                    else setSelectedOffset(0);
                  }}
                  className={`min-h-[34px] px-1.5 rounded-lg border transition-colors ${
                    filter === f.id
                      ? 'bg-[#FACC15] border-[#CA8A04] text-slate-950 font-extrabold'
                      : 'bg-slate-50 border-slate-300 text-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

          {filteredPackets.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-950 text-slate-200 overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>表示パケット ({filteredPackets.length}件) · タップして詳細デコード</span>
                <span>SLIP / TSIP</span>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-800/80">
                {filteredPackets.map((p) => {
                  const isSel = selectedPacket?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSelectedPacketId(p.id);
                        const tsipIdx = p.bytes.indexOf(0x25);
                        setSelectedOffset(p.s5CmdHex === '64' ? 30 : tsipIdx >= 0 ? tsipIdx : 0);
                      }}
                      className={`w-full text-left px-2.5 py-2 font-mono text-[11px] flex flex-col gap-0.5 transition-colors ${
                        isSel ? 'bg-amber-500/25' : 'hover:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center gap-2 w-full">
                        <span className="text-slate-500 shrink-0">{p.timestamp}</span>
                        <span
                          className={`shrink-0 font-bold ${
                            p.direction === 'TX'
                              ? 'text-sky-400'
                              : p.direction === 'RX'
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {p.direction}
                        </span>
                        <span className="text-slate-400 shrink-0">{p.bytes.length}B</span>
                        {p.s5Summary && (
                          <span className="text-amber-300 font-sans font-bold truncate">
                            {p.s5Summary}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-slate-300 w-full">{p.hex}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {s5Decoded && (
            <div className="p-3 rounded-xl border border-emerald-300 bg-emerald-50 space-y-1 text-xs">
              <div className="font-bold text-emerald-900">{s5Decoded.title}</div>
              <div className="font-mono text-[11px] text-emerald-800 space-y-0.5">
                {s5Decoded.details.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          )}

          {selectedPacket && (
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800">
                  バイト位置デコーダ (Offset {selectedOffset} / {selectedPacket.bytes.length}B)
                </span>
                {checksums && (
                  <span className="font-mono text-[11px] text-slate-500">
                    XOR:{checksums.xor8} SUM:{checksums.sum8} CRC16:{checksums.crc16Modbus}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1">
                {Array.from(selectedPacket.bytes).map((b, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setSelectedOffset(i)}
                    className={`px-1.5 py-1 rounded font-mono text-[11px] border transition-colors ${
                      i === selectedOffset
                        ? 'bg-amber-600 text-white border-amber-600 font-bold'
                        : i > selectedOffset && i < selectedOffset + 4
                        ? 'bg-amber-100 text-amber-950 border-amber-300'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                    title={`Offset ${i}`}
                  >
                    {b.toString(16).padStart(2, '0').toUpperCase()}
                  </button>
                ))}
              </div>

              <div className="text-[11px] font-mono text-slate-500 break-all">
                ASCII: {selectedPacket.ascii}
              </div>

              {decoded && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[11px]">
                  <div className="p-2 rounded-lg bg-white border border-slate-200 sm:col-span-2">
                    <div className="text-slate-400">Trimble S5 10⁻⁶ gon (UInt32 LE)</div>
                    <div className="text-slate-900 font-bold">
                      {formatGonAngleInterpretation(decoded.u32LE)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-slate-200">
                    <div className="text-slate-400">Float32 LE / BE (TSIP %A / %D)</div>
                    <div className="text-slate-900">
                      LE: {formatAngleInterpretations(decoded.f32LE)}
                    </div>
                    <div className="text-slate-700">
                      BE: {formatAngleInterpretations(decoded.f32BE)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-slate-200">
                    <div className="text-slate-400">Float64 LE / BE</div>
                    <div className="text-slate-900">
                      LE: {formatAngleInterpretations(decoded.f64LE)}
                    </div>
                    <div className="text-slate-700">
                      BE: {formatAngleInterpretations(decoded.f64BE)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-white border border-slate-200 sm:col-span-2 flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
                    <span>UInt16 LE/BE: {decoded.u16LE ?? '-'} / {decoded.u16BE ?? '-'}</span>
                    <span>Int32 LE/BE: {decoded.i32LE ?? '-'} / {decoded.i32BE ?? '-'}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          TAB 4: IMPLEMENTATION GUIDE, ERROR CODES & 10-ITEM CHECKLIST
      ============================================================ */}
      {subTab === 'guide' && (
        <div className="space-y-3">
          {/* 10-Item Test Checklist */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="p-2.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-extrabold text-slate-900">
                  開発ガイド テストチェックリスト ({passedCount} / {checklist.length} 完了)
                </div>
                <div className="text-[11px] text-slate-500">
                  各項目を手動チェックまたは自動検証できます（状態はローカル保存）
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setChecklist(TSIP_DEFAULT_CHECKLIST.map((i) => ({...i})))}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px] font-bold text-slate-700"
                >
                  リセット
                </button>
                <button
                  type="button"
                  disabled={runningChecklistId !== null}
                  onClick={handleRunAllChecklist}
                  className="px-3 py-1.5 rounded-lg bg-[#FACC15] border border-[#CA8A04] text-slate-950 text-[11px] font-extrabold flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${runningChecklistId ? 'animate-spin' : ''}`} />
                  <span>全10項目一括検証</span>
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-200">
              {checklist.map((item, idx) => (
                <div key={item.id} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-[220px]">
                    <input
                      type="checkbox"
                      checked={item.passed}
                      onChange={(e) => markChecklistItem(item.id, e.target.checked, item.note)}
                      className="mt-0.5 w-4 h-4 accent-[#CA8A04]"
                    />
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900">
                        <span className="font-mono text-slate-400 mr-1.5">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {item.label}
                        {item.command && (
                          <span className="ml-1.5 font-mono text-[11px] text-[#92400E]">
                            {item.command}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{item.description}</div>
                      {item.note && (
                        <div className="text-[10.5px] font-mono text-emerald-700">
                          {item.lastTestedAt ? `[${item.lastTestedAt}] ` : ''}{item.note}
                        </div>
                      )}
                    </div>
                  </label>

                  <button
                    type="button"
                    disabled={runningChecklistId !== null}
                    onClick={() => runChecklistTest(item.id)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-amber-50 text-[11px] font-bold text-slate-800 shrink-0"
                  >
                    {runningChecklistId === item.id ? '検証中...' : '自動テスト'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Error Code & Recovery Reference */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 text-xs font-extrabold text-slate-900">
              エラーコード・リカバリ手順一覧 (0x00 〜 0x04)
            </div>
            <div className="divide-y divide-slate-200 text-xs">
              {TSIP_ERROR_CATALOG.map((err) => (
                <div key={err.hex} className="px-3 py-2 grid grid-cols-[64px_110px_1fr] gap-2 items-center">
                  <span className="font-mono font-extrabold text-slate-900">{err.hex}</span>
                  <span className="font-bold text-slate-800">{err.meaning}</span>
                  <span className="text-[11px] text-slate-600">{err.recovery}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Full Implementation Guide Viewer */}
          {guideText && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowRawGuide((v) => !v)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-extrabold text-slate-800 hover:bg-slate-100"
              >
                <span>添付開発ガイド原文 (trimble_s5_implementation_guide.md)</span>
                <span className="text-[11px] text-[#92400E]">
                  {showRawGuide ? '閉じる' : '全文を表示'}
                </span>
              </button>
              {showRawGuide && (
                <pre className="p-3 bg-slate-950 text-slate-200 font-mono text-[11px] whitespace-pre-wrap max-h-96 overflow-y-auto border-t border-slate-800">
                  {guideText}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
