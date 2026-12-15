import {
  TsipAnalysisReport,
  TsipCommandCode,
  TsipCommandSummaryItem,
  TsipErrorCode,
  TsipMeasureConfig,
  TsipScanConfig,
  TsipSequenceCaptureItem,
  TsipTestChecklistItem,
  TsipTimelineEntry,
} from '../types/survey';

export const TSIP_ASSETS = {
  protocolAnalysisUrl: '/assets/aistudio/trimble_s5_protocol_analysis_63acccfb.txt',
  commandTimelineUrl: '/assets/aistudio/trimble_s5_command_timeline_5dc5b1c0.txt',
  implementationGuideUrl: '/assets/aistudio/trimble_s5_implementation_guide_a19ffa95.md',
} as const;

export const TSIP_LOG_STATS = {
  deviceName: 'Trimble S5 36610038',
  deviceOffsetHex: '0x3910d',
  fileCount: 11,
  totalSizeMb: 19.8,
  baudRate: 115200,
  measurementInstances: 10,
  prismSearches: 2,
  trackingInstances: 3,
  hciCmdCount: 168,
  hciAclCount: 7205,
  hciEvtCount: 2627,
} as const;

export const DEFAULT_TSIP_SCAN_CONFIG: TsipScanConfig = {
  searchRangeDeg: 180,
  searchSpeedDegS: 30,
  mode: 0x00,
  timeoutMs: 5000,
  threshold: 'high',
};

export const DEFAULT_TSIP_MEASURE_CONFIG: TsipMeasureConfig = {
  measurementMode: 'fast',
  distanceMode: 'slope',
  coordinateSystem: 'standard',
};

export function normalizeTsipScanConfig(raw?: Partial<TsipScanConfig>): TsipScanConfig {
  const range = typeof raw?.searchRangeDeg === 'number' && Number.isFinite(raw.searchRangeDeg)
    ? Math.min(360, Math.max(90, Math.round(raw.searchRangeDeg)))
    : DEFAULT_TSIP_SCAN_CONFIG.searchRangeDeg;
  const speed = typeof raw?.searchSpeedDegS === 'number' && Number.isFinite(raw.searchSpeedDegS)
    ? Math.min(60, Math.max(10, Math.round(raw.searchSpeedDegS)))
    : DEFAULT_TSIP_SCAN_CONFIG.searchSpeedDegS;
  const timeout = typeof raw?.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
    ? Math.min(10000, Math.max(1000, Math.round(raw.timeoutMs)))
    : DEFAULT_TSIP_SCAN_CONFIG.timeoutMs;
  const mode: 0x00 | 0x01 = raw?.mode === 0x01 ? 0x01 : 0x00;
  const threshold: 'low' | 'medium' | 'high' =
    raw?.threshold === 'low' || raw?.threshold === 'medium' || raw?.threshold === 'high'
      ? raw.threshold
      : 'high';
  return {searchRangeDeg: range, searchSpeedDegS: speed, mode, timeoutMs: timeout, threshold};
}

export function normalizeTsipMeasureConfig(raw?: Partial<TsipMeasureConfig>): TsipMeasureConfig {
  const measurementMode: TsipMeasureConfig['measurementMode'] =
    raw?.measurementMode === 'normal' || raw?.measurementMode === 'precision'
      ? raw.measurementMode
      : 'fast';
  const distanceMode: TsipMeasureConfig['distanceMode'] =
    raw?.distanceMode === 'horizontal' ? 'horizontal' : 'slope';
  const coordinateSystem: TsipMeasureConfig['coordinateSystem'] =
    raw?.coordinateSystem === 'custom' ? 'custom' : 'standard';
  return {measurementMode, distanceMode, coordinateSystem};
}

export interface TsipErrorDefinition {
  code: TsipErrorCode;
  hex: string;
  meaning: string;
  recovery: string;
}

export const TSIP_ERROR_CATALOG: TsipErrorDefinition[] = [
  {code: 0x00, hex: '0x00', meaning: '成功', recovery: '通常終了（リトライ不要）'},
  {code: 0x01, hex: '0x01', meaning: 'タイムアウト', recovery: '再試行（最大2回自動リトライ）'},
  {code: 0x02, hex: '0x02', meaning: 'プリズムなし', recovery: 'SCAN (%S) を再実行してプリズム再探索'},
  {code: 0x03, hex: '0x03', meaning: '通信エラー', recovery: 'Bluetooth / SPP セッション再接続'},
  {code: 0x04, hex: '0x04', meaning: 'ハードウェアエラー', recovery: 'S5 本体の状態確認・再起動'},
];

export function getTsipErrorInfo(code: TsipErrorCode): TsipErrorDefinition {
  return TSIP_ERROR_CATALOG.find((e) => e.code === code) ?? TSIP_ERROR_CATALOG[0];
}

export interface TsipCommandMeta {
  code: TsipCommandCode;
  name: string;
  jpLabel: string;
  description: string;
  sequenceOrder?: number;
}

export const TSIP_COMMAND_CATALOG: Record<TsipCommandCode, TsipCommandMeta> = {
  '%S': {
    code: '%S',
    name: 'Scan',
    jpLabel: 'プリズム自動探索',
    description: '範囲・速度・タイムアウト・感度を指定してプリズム探索開始',
    sequenceOrder: 1,
  },
  '%T': {
    code: '%T',
    name: 'Tracking',
    jpLabel: 'プリズム追跡',
    description: 'ターゲットロックの維持と追跡パラメータ更新',
    sequenceOrder: 2,
  },
  '%M': {
    code: '%M',
    name: 'Measure',
    jpLabel: '測定実行',
    description: '水平角・垂直角・距離の同時測定トリガ',
    sequenceOrder: 3,
  },
  '%A': {
    code: '%A',
    name: 'Angle',
    jpLabel: '角度データ読込',
    description: 'IEEE 754 float32 形式で水平角(HZ)・垂直角(V)を読込',
    sequenceOrder: 4,
  },
  '%D': {
    code: '%D',
    name: 'Distance',
    jpLabel: '距離データ読込',
    description: 'IEEE 754 float32 形式で斜距離(SD)・水平距離(HD)を読込',
    sequenceOrder: 5,
  },
  '%P': {
    code: '%P',
    name: 'Position',
    jpLabel: '座標情報',
    description: '器械点基準の X / Y / Z 3次元座標を算出・取得',
    sequenceOrder: 6,
  },
  '%R': {
    code: '%R',
    name: 'Read',
    jpLabel: '結果・完了確認',
    description: '測定完了フラグ・エラーステータス(0x00〜0x04)確認',
    sequenceOrder: 7,
  },
  '%C': {
    code: '%C',
    name: 'Config',
    jpLabel: '設定変更',
    description: '測距モード・距離モード・座標系などの動作パラメータ設定',
  },
};

export const TSIP_DEFAULT_CHECKLIST: TsipTestChecklistItem[] = [
  {id: 'bt_connect', label: 'Bluetooth接続確立', description: 'Classic HCI / BLE / FTConnect または SIM 接続の確立確認', passed: false},
  {id: 'scan_cmd', label: 'SCAN コマンド送信と応答確認', description: '%S フレーム送信と 180°/30°/s/5000ms パラメータ応答', command: '%S', passed: false},
  {id: 'measure_cmd', label: 'MEASURE コマンド実行', description: '%M フレームによる測距・測角同時トリガ', command: '%M', passed: false},
  {id: 'angle_parse', label: 'ANGLE データ解析', description: '%A<HZ><V><chk> (IEEE 754 float32×2) デコード確認', command: '%A', passed: false},
  {id: 'distance_parse', label: 'DISTANCE データ解析', description: '%D<SD><HD><chk> (IEEE 754 float32×2) デコード確認', command: '%D', passed: false},
  {id: 'tracking_cont', label: 'TRACKING 継続動作', description: '%T によるプリズム追跡ロック状態維持', command: '%T', passed: false},
  {id: 'timeout_recovery', label: 'タイムアウト処理', description: '0x01 タイムアウト時の自動再試行リカバリ検証', command: '%R', passed: false},
  {id: 'multi_point', label: '複数ポイント連続測定', description: '7ステップ測定シーケンスの連続実行と座標更新', command: '%P', passed: false},
  {id: 'battery_opt', label: 'バッテリー消費最適化', description: '高速/通常/精密モード切替と不要ポーリング抑制 (%C)', command: '%C', passed: false},
  {id: 'reconnect_flow', label: '再接続フロー', description: '0x03 通信エラー検出後のセッション再接続手順確認', command: '%R', passed: false},
];

export function computeXorChecksum(bytes: Uint8Array | number[]): number {
  let xor = 0;
  for (let i = 0; i < bytes.length; i++) {
    xor ^= bytes[i] & 0xff;
  }
  return xor & 0xff;
}

function finalizeTsipFrame(bodyBytes: number[]): Uint8Array {
  const chk = computeXorChecksum(bodyBytes);
  return new Uint8Array([...bodyBytes, chk, 0x0d, 0x0a]);
}

function cmdBytes(code: TsipCommandCode): [number, number] {
  return [code.charCodeAt(0), code.charCodeAt(1)];
}

/**
 * %S <search_range_u16> <speed_u16> <mode_u8> <timeout_u16> <threshold_u8> <chk>\r\n
 */
export function buildTsipScanFrame(cfg: TsipScanConfig): Uint8Array {
  const norm = normalizeTsipScanConfig(cfg);
  const thrByte = norm.threshold === 'high' ? 0x03 : norm.threshold === 'medium' ? 0x02 : 0x01;
  const buf = new Uint8Array(13);
  const view = new DataView(buf.buffer);
  const [c0, c1] = cmdBytes('%S');
  buf[0] = c0;
  buf[1] = c1;
  view.setUint16(2, norm.searchRangeDeg, true);
  view.setUint16(4, norm.searchSpeedDegS, true);
  buf[6] = norm.mode;
  view.setUint16(7, norm.timeoutMs, true);
  buf[9] = thrByte;
  buf[10] = computeXorChecksum(buf.subarray(0, 10));
  buf[11] = 0x0d;
  buf[12] = 0x0a;
  return buf;
}

/**
 * %T <target_id_u8> <track_mode_u8> <update_rate_hz_u8> <lock_flag_u8> <chk>\r\n
 */
export function buildTsipTrackingFrame(
  targetId = 0x01,
  trackMode: 0x00 | 0x01 | 0x02 = 0x01,
  updateRateHz = 10
): Uint8Array {
  const [c0, c1] = cmdBytes('%T');
  return finalizeTsipFrame([
    c0,
    c1,
    targetId & 0xff,
    trackMode & 0xff,
    updateRateHz & 0xff,
    0x01,
  ]);
}

/**
 * %M <meas_mode_u8> <dist_mode_u8> <coord_sys_u8> <chk>\r\n
 */
export function buildTsipMeasureFrame(cfg: TsipMeasureConfig): Uint8Array {
  const norm = normalizeTsipMeasureConfig(cfg);
  const measByte =
    norm.measurementMode === 'fast' ? 0x01 : norm.measurementMode === 'normal' ? 0x02 : 0x03;
  const distByte = norm.distanceMode === 'horizontal' ? 0x02 : 0x01;
  const coordByte = norm.coordinateSystem === 'custom' ? 0x02 : 0x01;
  const [c0, c1] = cmdBytes('%M');
  return finalizeTsipFrame([c0, c1, measByte, distByte, coordByte]);
}

export function buildTsipQueryFrame(code: '%A' | '%D' | '%P' | '%R'): Uint8Array {
  const [c0, c1] = cmdBytes(code);
  return finalizeTsipFrame([c0, c1]);
}

export function buildTsipConfigFrame(
  scanCfg: TsipScanConfig,
  measCfg: TsipMeasureConfig
): Uint8Array {
  const s = normalizeTsipScanConfig(scanCfg);
  const m = normalizeTsipMeasureConfig(measCfg);
  const measByte =
    m.measurementMode === 'fast' ? 0x01 : m.measurementMode === 'normal' ? 0x02 : 0x03;
  const distByte = m.distanceMode === 'horizontal' ? 0x02 : 0x01;
  const coordByte = m.coordinateSystem === 'custom' ? 0x02 : 0x01;
  const [c0, c1] = cmdBytes('%C');
  return finalizeTsipFrame([
    c0,
    c1,
    measByte,
    distByte,
    coordByte,
    s.mode,
    s.threshold === 'high' ? 0x03 : s.threshold === 'medium' ? 0x02 : 0x01,
  ]);
}

/**
 * %A<HZ_float32><V_float32><chk>\r\n
 */
export function buildTsipAngleResponse(hzDeg: number, vDeg: number): Uint8Array {
  const buf = new Uint8Array(13);
  const view = new DataView(buf.buffer);
  buf[0] = 0x25;
  buf[1] = 0x41;
  view.setFloat32(2, hzDeg, true);
  view.setFloat32(6, vDeg, true);
  buf[10] = computeXorChecksum(buf.subarray(0, 10));
  buf[11] = 0x0d;
  buf[12] = 0x0a;
  return buf;
}

/**
 * %D<slope_float32><horiz_float32><chk>\r\n
 */
export function buildTsipDistanceResponse(slopeDistM: number, horizDistM: number): Uint8Array {
  const buf = new Uint8Array(13);
  const view = new DataView(buf.buffer);
  buf[0] = 0x25;
  buf[1] = 0x44;
  view.setFloat32(2, slopeDistM, true);
  view.setFloat32(6, horizDistM, true);
  buf[10] = computeXorChecksum(buf.subarray(0, 10));
  buf[11] = 0x0d;
  buf[12] = 0x0a;
  return buf;
}

/**
 * %P<X_float32><Y_float32><Z_float32><chk>\r\n
 */
export function buildTsipPositionResponse(x: number, y: number, z: number): Uint8Array {
  const buf = new Uint8Array(17);
  const view = new DataView(buf.buffer);
  buf[0] = 0x25;
  buf[1] = 0x50;
  view.setFloat32(2, x, true);
  view.setFloat32(6, y, true);
  view.setFloat32(10, z, true);
  buf[14] = computeXorChecksum(buf.subarray(0, 14));
  buf[15] = 0x0d;
  buf[16] = 0x0a;
  return buf;
}

/**
 * %R<status_u8><ready_u8><chk>\r\n
 */
export function buildTsipReadResponse(statusCode: TsipErrorCode, readyFlag = 0x01): Uint8Array {
  return finalizeTsipFrame([0x25, 0x52, statusCode & 0xff, readyFlag & 0xff]);
}

export interface ParsedTsipResponse {
  command: TsipCommandCode;
  hzVal?: number;
  vVal?: number;
  slopeDist?: number;
  horizDist?: number;
  posX?: number;
  posY?: number;
  posZ?: number;
  statusCode?: TsipErrorCode;
  readyFlag?: number;
  checksumOk?: boolean;
}

/**
 * Parses TSIP ASCII+binary frame or %<cmd> embedded payload starting with 0x25 ('%').
 */
export function parseTsipPayload(bytes: Uint8Array): ParsedTsipResponse | null {
  const idx = bytes.indexOf(0x25);
  if (idx < 0 || idx + 1 >= bytes.length) return null;
  const cmdChar = String.fromCharCode(bytes[idx + 1]).toUpperCase();
  const validCmds = ['S', 'T', 'M', 'A', 'D', 'P', 'R', 'C'];
  if (!validCmds.includes(cmdChar)) return null;
  const command = `%${cmdChar}` as TsipCommandCode;
  const slice = bytes.subarray(idx);
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);

  if (command === '%A' && slice.length >= 10) {
    const hzVal = view.getFloat32(2, true);
    const vVal = view.getFloat32(6, true);
    const checksumOk =
      slice.length >= 11 ? (slice[10] & 0xff) === computeXorChecksum(slice.subarray(0, 10)) : undefined;
    if (Number.isFinite(hzVal) && Number.isFinite(vVal)) {
      return {command, hzVal, vVal, checksumOk};
    }
  }

  if (command === '%D' && slice.length >= 10) {
    const slopeDist = view.getFloat32(2, true);
    const horizDist = view.getFloat32(6, true);
    const checksumOk =
      slice.length >= 11 ? (slice[10] & 0xff) === computeXorChecksum(slice.subarray(0, 10)) : undefined;
    if (Number.isFinite(slopeDist) && Number.isFinite(horizDist)) {
      return {command, slopeDist, horizDist, checksumOk};
    }
  }

  if (command === '%P' && slice.length >= 14) {
    const posX = view.getFloat32(2, true);
    const posY = view.getFloat32(6, true);
    const posZ = view.getFloat32(10, true);
    const checksumOk =
      slice.length >= 15 ? (slice[14] & 0xff) === computeXorChecksum(slice.subarray(0, 14)) : undefined;
    if (Number.isFinite(posX) && Number.isFinite(posY) && Number.isFinite(posZ)) {
      return {command, posX, posY, posZ, checksumOk};
    }
  }

  if (command === '%R' && slice.length >= 4) {
    const rawCode = slice[2];
    const statusCode: TsipErrorCode =
      rawCode <= 0x04 ? (rawCode as TsipErrorCode) : 0x03;
    const readyFlag = slice[3];
    const checksumOk =
      slice.length >= 5 ? (slice[4] & 0xff) === computeXorChecksum(slice.subarray(0, 4)) : undefined;
    return {command, statusCode, readyFlag, checksumOk};
  }

  return {command};
}

/**
 * Parses `trimble_s5_protocol_analysis_*.txt` into structured data for the UI.
 */
export function parseTsipAnalysisReport(text: string): TsipAnalysisReport {
  const lines = text.split(/\r?\n/);
  let device = 'Trimble S5 36610038';
  let deviceOffsetHex = '0x3910d';
  let note = 'Protocol based on Trimble Standard Interface Protocol (TSIP)';
  let currentSection = '';
  const sequences: TsipSequenceCaptureItem[] = [];
  const commandSummary: TsipCommandSummaryItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('Device:')) {
      device = line.replace('Device:', '').trim();
    } else if (line.startsWith('Offset:') && sequences.length === 0) {
      deviceOffsetHex = line.replace('Offset:', '').trim();
    } else if (line.startsWith('NOTE:')) {
      note = line.replace('NOTE:', '').trim();
    } else if (line.startsWith('【') && line.endsWith('】')) {
      currentSection = line.slice(1, -1);
    } else {
      const seqMatch = line.match(/^\d+\.\s+(.+?)\s+\((%[STMADPRC])\)$/);
      if (seqMatch) {
        const stepTitle = seqMatch[1];
        const command = seqMatch[2] as TsipCommandCode;
        let offsetHex = '';
        let hexContext = '';
        let paramsHex: string | undefined;
        for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
          const sub = lines[j].trim();
          if (sub.startsWith('Offset:')) offsetHex = sub.replace('Offset:', '').trim();
          else if (sub.startsWith('Hex Context:')) hexContext = sub.replace('Hex Context:', '').trim();
          else if (sub.startsWith('Parameters (hex):')) paramsHex = sub.replace('Parameters (hex):', '').trim();
        }
        sequences.push({
          section: currentSection || 'MEASUREMENT SEQUENCE',
          stepTitle,
          command,
          offsetHex,
          hexContext,
          paramsHex,
        });
      }

      const sumMatch = line.match(/^(%[STMADPRC])\s+(\S+)\s+-\s+(.+?)\s+\(found\s+(\d+)\s+times\)$/);
      if (sumMatch) {
        commandSummary.push({
          code: sumMatch[1] as TsipCommandCode,
          name: sumMatch[2],
          description: sumMatch[3].trim(),
          count: parseInt(sumMatch[4], 10),
        });
      }
    }
  }

  return {device, deviceOffsetHex, sequences, commandSummary, note};
}

const NAME_TO_TSIP_CODE: Record<string, TsipCommandCode> = {
  Scan: '%S',
  Tracking: '%T',
  Measure: '%M',
  Angle: '%A',
  Distance: '%D',
  Position: '%P',
  Read: '%R',
  Config: '%C',
};

/**
 * Parses `trimble_s5_command_timeline_*.txt` 100-entry timeline lines.
 */
export function parseTsipCommandTimeline(text: string): TsipTimelineEntry[] {
  const entries: TsipTimelineEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const match = rawLine.match(
      /^\s*(\d+)\.\s+\[\s*(0x[0-9a-fA-F]+)\]\s+([A-Za-z]+)\s*\|\s*Params:\s*(.+?)\s*$/
    );
    if (!match) continue;
    const index = parseInt(match[1], 10);
    const offsetHex = match[2];
    const offsetNum = parseInt(offsetHex, 16);
    const commandName = match[3];
    const paramsHex = match[4].trim();
    const commandCode = NAME_TO_TSIP_CODE[commandName] ?? '%R';
    entries.push({
      index,
      offsetHex,
      offsetNum,
      commandName,
      commandCode,
      paramsHex,
    });
  }
  return entries;
}
