import {
  ACadVersion,
  Arc,
  CadDocument,
  Circle,
  Color,
  DwgReader,
  DwgWriter,
  DxfReader,
  DxfWriter,
  Entity,
  Insert,
  Layer,
  Line,
  LwPolyline,
  LwPolylineVertex,
  MText,
  Point,
  Polyline,
  Polyline2D,
  Polyline3D,
  Spline,
  TextEntity,
  UnitsType,
  XY,
  XYZ,
} from '@node-projects/acad-ts';
import Encoding from 'encoding-japanese';
import {
  CadAxisOrder,
  CadDwgVersion,
  CadExchangeSettings,
  CadMemo,
  ImportSettings,
  LINE_COLOR_PRESETS,
  LineStyleType,
  PointType,
  SurveyJob,
  SurveyLine,
  SurveyPoint,
} from '../types/survey';

export const DEFAULT_CAD_EXCHANGE_SETTINGS: CadExchangeSettings = {
  axisOrder: 'ENU_CAD',
  dxfEncoding: 'utf8',
  dwgVersion: 'AC1024',
  textHeightM: 0.35,
  includeLabels: true,
  includeElevations: true,
  includeLines: true,
  includeMemosAndStructures: true,
  importLines: true,
  importMemos: false,
  importCircleCenters: true,
  associateNearbyText: true,
  textSnapRadiusM: 1.5,
};

export function normalizeCadExchangeSettings(
  raw?: Partial<CadExchangeSettings>
): CadExchangeSettings {
  const th = Number(raw?.textHeightM);
  const snap = Number(raw?.textSnapRadiusM);
  return {
    axisOrder: raw?.axisOrder === 'NE_SURVEY' ? 'NE_SURVEY' : 'ENU_CAD',
    dxfEncoding: raw?.dxfEncoding === 'sjis' ? 'sjis' : 'utf8',
    dwgVersion:
      raw?.dwgVersion === 'AC1021' || raw?.dwgVersion === 'AC1032'
        ? raw.dwgVersion
        : 'AC1024',
    textHeightM: Number.isFinite(th) && th > 0.01 && th <= 20 ? th : 0.35,
    includeLabels: raw?.includeLabels ?? true,
    includeElevations: raw?.includeElevations ?? true,
    includeLines: raw?.includeLines ?? true,
    includeMemosAndStructures: raw?.includeMemosAndStructures ?? true,
    importLines: raw?.importLines ?? true,
    importMemos: raw?.importMemos ?? false,
    importCircleCenters: raw?.importCircleCenters ?? true,
    associateNearbyText: raw?.associateNearbyText ?? true,
    textSnapRadiusM: Number.isFinite(snap) && snap >= 0 && snap <= 50 ? snap : 1.5,
  };
}

function toCadCoords(
  surveyX: number,
  surveyY: number,
  axisOrder: CadAxisOrder
): {cx: number; cy: number} {
  if (axisOrder === 'NE_SURVEY') {
    return {cx: surveyX, cy: surveyY};
  }
  return {cx: surveyY, cy: surveyX};
}

function fromCadCoords(
  cadX: number,
  cadY: number,
  axisOrder: CadAxisOrder,
  scale: number
): {x: number; y: number} {
  if (axisOrder === 'NE_SURVEY') {
    return {x: cadX * scale, y: cadY * scale};
  }
  return {x: cadY * scale, y: cadX * scale};
}

function resolveAcadVersion(ver: CadDwgVersion): ACadVersion {
  switch (ver) {
    case 'AC1021':
      return ACadVersion.AC1021;
    case 'AC1032':
      return ACadVersion.AC1032;
    default:
      return ACadVersion.AC1024;
  }
}

function hexToCadColor(hex?: string, fallbackAci = 7): Color {
  if (!hex) return new Color(fallbackAci);
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return new Color(fallbackAci);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) return new Color(fallbackAci);
  const idx = Color.approxIndex(r, g, b);
  return new Color(idx > 0 ? idx : fallbackAci);
}

function pointLayerName(type: PointType): string {
  switch (type) {
    case 'station':
      return 'SURVEY_STATION';
    case 'backsight':
      return 'SURVEY_BACKSIGHT';
    case 'control':
      return 'SURVEY_CONTROL';
    case 'stakeout':
      return 'SURVEY_STAKEOUT';
    default:
      return 'SURVEY_MEASURED';
  }
}

function lineStyleLayerName(style: LineStyleType): string {
  switch (style) {
    case 'boundary':
      return 'LINE_BOUNDARY';
    case 'road':
      return 'LINE_ROAD';
    case 'center':
      return 'LINE_CENTER';
    default:
      return 'LINE_STRUCTURE';
  }
}

export interface CadBuildStats {
  pointCount: number;
  lineCount: number;
  memoCount: number;
  structureCount: number;
  crossSectionCount: number;
  entityCount: number;
  layerCount: number;
}

function ensureLayer(doc: CadDocument, name: string, colorIndex: number): Layer {
  const existing = doc.layers?.tryGetValue?.(name);
  if (existing) return existing;
  const layer = new Layer(name);
  layer.color = new Color(colorIndex);
  doc.layers?.add(layer);
  return layer;
}

export function buildCadDocumentFromJob(
  job: SurveyJob,
  rawCadSettings?: Partial<CadExchangeSettings>,
  options?: {
    targetFormat: 'dxf' | 'dwg';
    pointIds?: string[];
  }
): {doc: CadDocument; stats: CadBuildStats} {
  const cfg = normalizeCadExchangeSettings(rawCadSettings);
  const isDxf = options?.targetFormat === 'dxf';
  const version = isDxf
    ? cfg.dxfEncoding === 'sjis'
      ? ACadVersion.AC1015
      : ACadVersion.AC1024
    : resolveAcadVersion(cfg.dwgVersion);

  const doc = new CadDocument(version, true);
  if (doc.header) {
    doc.header.insUnits = UnitsType.Meters;
    doc.header.codePage = isDxf && cfg.dxfEncoding === 'sjis' ? 'ANSI_932' : 'UTF-8';
  }

  const layers = {
    station: ensureLayer(doc, 'SURVEY_STATION', 2),
    backsight: ensureLayer(doc, 'SURVEY_BACKSIGHT', 3),
    control: ensureLayer(doc, 'SURVEY_CONTROL', 1),
    stakeout: ensureLayer(doc, 'SURVEY_STAKEOUT', 6),
    measured: ensureLayer(doc, 'SURVEY_MEASURED', 5),
    labelName: ensureLayer(doc, 'PT_LABEL_NAME', 7),
    labelMeta: ensureLayer(doc, 'PT_LABEL_Z_CODE', 8),
    boundary: ensureLayer(doc, 'LINE_BOUNDARY', 1),
    road: ensureLayer(doc, 'LINE_ROAD', 5),
    center: ensureLayer(doc, 'LINE_CENTER', 3),
    structureLine: ensureLayer(doc, 'LINE_STRUCTURE', 30),
    memos: ensureLayer(doc, 'CAD_MEMOS', 4),
    structures: ensureLayer(doc, 'CAD_STRUCTURES', 30),
    crossSection: ensureLayer(doc, 'CROSS_SECTION', 140),
  };

  const layerByPointType: Record<PointType, Layer> = {
    station: layers.station,
    backsight: layers.backsight,
    control: layers.control,
    stakeout: layers.stakeout,
    measured: layers.measured,
  };

  const layerByLineStyle: Record<LineStyleType, Layer> = {
    boundary: layers.boundary,
    road: layers.road,
    center: layers.center,
    structure: layers.structureLine,
  };

  const idSet =
    options?.pointIds && options.pointIds.length > 0 ? new Set(options.pointIds) : null;
  const exportPoints = idSet ? job.points.filter((p) => idSet.has(p.id)) : job.points;
  const pointById = new Map(job.points.map((p) => [p.id, p]));

  const th = cfg.textHeightM;
  const markerR = Math.max(0.05, th * 0.22);
  let entityCount = 0;

  // 1. Survey points + symbols + labels
  for (const pt of exportPoints) {
    const {cx, cy} = toCadCoords(pt.x, pt.y, cfg.axisOrder);
    const layer = layerByPointType[pt.type] ?? layers.measured;

    const cadPt = new Point(new XYZ(cx, cy, pt.z));
    cadPt.layer = layer;
    doc.entities?.add(cadPt);
    entityCount++;

    const ring = new Circle(new XYZ(cx, cy, pt.z), markerR);
    ring.layer = layer;
    doc.entities?.add(ring);
    entityCount++;

    if (cfg.includeLabels) {
      const nameTxt = new TextEntity();
      nameTxt.value = pt.name;
      nameTxt.insertPoint = new XYZ(cx + th * 0.45, cy + th * 0.35, pt.z);
      nameTxt.height = th;
      nameTxt.layer = layers.labelName;
      doc.entities?.add(nameTxt);
      entityCount++;
    }

    if (cfg.includeElevations) {
      const zLabel = `Z=${pt.z.toFixed(3)}${pt.code ? ` [${pt.code}]` : ''}`;
      const zTxt = new TextEntity();
      zTxt.value = zLabel;
      zTxt.insertPoint = new XYZ(cx + th * 0.45, cy - th * 0.65, pt.z);
      zTxt.height = Math.max(0.12, th * 0.72);
      zTxt.layer = layers.labelMeta;
      doc.entities?.add(zTxt);
      entityCount++;
    }
  }

  // Station symbol triangle if oriented
  if (job.station?.isOriented) {
    const {cx, cy} = toCadCoords(job.station.stationX, job.station.stationY, cfg.axisOrder);
    const r = markerR * 2.2;
    const tri = new LwPolyline();
    tri.isClosed = true;
    tri.elevation = job.station.stationZ;
    tri.vertices.push(
      new LwPolylineVertex(new XY(cx, cy + r)),
      new LwPolylineVertex(new XY(cx - r * 0.866, cy - r * 0.5)),
      new LwPolylineVertex(new XY(cx + r * 0.866, cy - r * 0.5))
    );
    tri.layer = layers.station;
    doc.entities?.add(tri);
    entityCount++;
  }

  // 2. Lines / Polylines
  let lineCount = 0;
  if (cfg.includeLines) {
    for (const ln of job.lines) {
      const rawPts: Array<{x: number; y: number}> =
        ln.coords && ln.coords.length >= 2
          ? ln.coords
          : ln.pointIds
              .map((pid) => pointById.get(pid))
              .filter((p): p is SurveyPoint => Boolean(p))
              .map((p) => ({x: p.x, y: p.y}));

      if (rawPts.length < 2) continue;
      if (idSet && ln.pointIds.length > 0 && !ln.pointIds.some((pid) => idSet.has(pid))) {
        continue;
      }

      const poly = new LwPolyline();
      poly.layer = layerByLineStyle[ln.style] ?? layers.structureLine;
      if (ln.color) {
        poly.color = hexToCadColor(ln.color, 7);
      }
      for (const vp of rawPts) {
        const {cx, cy} = toCadCoords(vp.x, vp.y, cfg.axisOrder);
        poly.vertices.push(new LwPolylineVertex(new XY(cx, cy)));
      }
      doc.entities?.add(poly);
      entityCount++;
      lineCount++;
    }
  }

  // 3. Memos & Structures & Cross-sections
  let memoCount = 0;
  let structureCount = 0;
  let crossSectionCount = 0;
  if (cfg.includeMemosAndStructures) {
    for (const memo of job.memos ?? []) {
      if (memo.text?.trim()) {
        const {cx, cy} = toCadCoords(memo.x, memo.y, cfg.axisOrder);
        const mt = new TextEntity();
        mt.value = memo.text.trim();
        mt.insertPoint = new XYZ(cx, cy, 0);
        mt.height = th * 1.1;
        mt.layer = layers.memos;
        if (memo.color) mt.color = hexToCadColor(memo.color, 4);
        doc.entities?.add(mt);
        entityCount++;
      }
      for (const stroke of memo.strokes ?? []) {
        if (stroke.length < 2) continue;
        const sp = new LwPolyline();
        sp.layer = layers.memos;
        if (memo.color) sp.color = hexToCadColor(memo.color, 4);
        for (const v of stroke) {
          const {cx, cy} = toCadCoords(v.x, v.y, cfg.axisOrder);
          sp.vertices.push(new LwPolylineVertex(new XY(cx, cy)));
        }
        doc.entities?.add(sp);
        entityCount++;
      }
      memoCount++;
    }

    for (const st of job.structures ?? []) {
      const {cx, cy} = toCadCoords(st.x, st.y, cfg.axisOrder);
      const wM = Math.max(0.2, (st.widthMm || 300) / 1000);
      const dM = Math.max(0.2, (st.depthMm || 300) / 1000);
      if (st.kind === 'manhole') {
        const c = new Circle(new XYZ(cx, cy, st.topZ), Math.max(0.15, (st.heightOrDiaMm || st.widthMm || 600) / 2000));
        c.layer = layers.structures;
        doc.entities?.add(c);
        entityCount++;
      } else {
        const box = new LwPolyline();
        box.isClosed = true;
        box.elevation = st.topZ;
        box.layer = layers.structures;
        box.vertices.push(
          new LwPolylineVertex(new XY(cx - wM / 2, cy - dM / 2)),
          new LwPolylineVertex(new XY(cx + wM / 2, cy - dM / 2)),
          new LwPolylineVertex(new XY(cx + wM / 2, cy + dM / 2)),
          new LwPolylineVertex(new XY(cx - wM / 2, cy + dM / 2))
        );
        doc.entities?.add(box);
        entityCount++;
      }
      const stTxt = new TextEntity();
      stTxt.value = `${st.label} (${st.widthMm}x${st.depthMm})`;
      stTxt.insertPoint = new XYZ(cx + wM * 0.6, cy, st.topZ);
      stTxt.height = Math.max(0.15, th * 0.85);
      stTxt.layer = layers.structures;
      doc.entities?.add(stTxt);
      entityCount++;
      structureCount++;
    }

    for (const sec of job.crossSections ?? []) {
      const sorted = [...sec.samples].sort((a, b) => a.offsetM - b.offsetM);
      if (sorted.length >= 2) {
        const secLine = new LwPolyline();
        secLine.layer = layers.crossSection;
        for (const s of sorted) {
          const {cx, cy} = toCadCoords(s.x, s.y, cfg.axisOrder);
          secLine.vertices.push(new LwPolylineVertex(new XY(cx, cy)));
        }
        doc.entities?.add(secLine);
        entityCount++;
      }
      const {cx, cy} = toCadCoords(sec.centerX, sec.centerY, cfg.axisOrder);
      const secTxt = new TextEntity();
      secTxt.value = sec.stationLabel;
      secTxt.insertPoint = new XYZ(cx, cy + th * 0.4, sec.centerZ);
      secTxt.height = th * 0.9;
      secTxt.layer = layers.crossSection;
      doc.entities?.add(secTxt);
      entityCount++;
      crossSectionCount++;
    }
  }

  return {
    doc,
    stats: {
      pointCount: exportPoints.length,
      lineCount,
      memoCount,
      structureCount,
      crossSectionCount,
      entityCount,
      layerCount: doc.layers ? Array.from(doc.layers).length : 0,
    },
  };
}

export function exportToDXF(
  job: SurveyJob,
  rawCadSettings?: Partial<CadExchangeSettings>,
  options?: {pointIds?: string[]}
): {
  text: string;
  bytes: Uint8Array;
  encoding: 'utf8' | 'sjis';
  stats: CadBuildStats;
} {
  const cfg = normalizeCadExchangeSettings(rawCadSettings);
  const {doc, stats} = buildCadDocumentFromJob(job, cfg, {
    targetFormat: 'dxf',
    pointIds: options?.pointIds,
  });

  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  DxfWriter.writeToStream(
    {
      write(chunk: string | Uint8Array) {
        chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      },
    },
    doc,
    false
  );

  const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const utf8Bytes = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    utf8Bytes.set(c, offset);
    offset += c.byteLength;
  }
  const text = new TextDecoder('utf-8').decode(utf8Bytes);

  if (cfg.dxfEncoding === 'sjis') {
    const sjisArr = Encoding.convert(Encoding.stringToCode(text), {
      to: 'SJIS',
      from: 'UNICODE',
    });
    return {
      text,
      bytes: new Uint8Array(sjisArr),
      encoding: 'sjis',
      stats,
    };
  }

  return {
    text,
    bytes: utf8Bytes,
    encoding: 'utf8',
    stats,
  };
}

export function exportToDWG(
  job: SurveyJob,
  rawCadSettings?: Partial<CadExchangeSettings>,
  options?: {pointIds?: string[]}
): {
  bytes: Uint8Array;
  version: CadDwgVersion;
  stats: CadBuildStats;
  summaryText: string;
} {
  const cfg = normalizeCadExchangeSettings(rawCadSettings);
  const {doc, stats} = buildCadDocumentFromJob(job, cfg, {
    targetFormat: 'dwg',
    pointIds: options?.pointIds,
  });

  const bytes = DwgWriter.writeToBuffer(doc);
  const versionLabel =
    cfg.dwgVersion === 'AC1021'
      ? 'AutoCAD 2007 (AC1021)'
      : cfg.dwgVersion === 'AC1032'
      ? 'AutoCAD 2018 (AC1032)'
      : 'AutoCAD 2010 (AC1024)';
  const axisLabel =
    cfg.axisOrder === 'NE_SURVEY' ? '測量そのまま (X=北, Y=東)' : '標準CAD (X=東Y, Y=北X)';

  const summaryText = [
    `[DWG バイナリ出力サマリー]`,
    `現場名       : ${job.name}`,
    `DWG形式      : ${versionLabel}`,
    `ファイル容量 : ${(bytes.byteLength / 1024).toFixed(1)} KB (${bytes.byteLength.toLocaleString()} bytes)`,
    `座標軸配置   : ${axisLabel}`,
    `レイヤー数   : ${stats.layerCount} 層`,
    `総エンティティ: ${stats.entityCount} 件`,
    `  - 座標点   : ${stats.pointCount} 点 (POINT + 円記号${cfg.includeLabels ? ' + 点名' : ''}${cfg.includeElevations ? ' + Z/コード' : ''})`,
    `  - 結線     : ${stats.lineCount} 本 (LWPOLYLINE)`,
    `  - CADメモ  : ${stats.memoCount} 件`,
    `  - 構造物   : ${stats.structureCount} 件`,
    `  - 縦横断   : ${stats.crossSectionCount} 断面`,
    ``,
    `主要レイヤー: ${pointLayerName('control')}, ${pointLayerName('stakeout')}, ${pointLayerName('measured')}, ${lineStyleLayerName('road')}, PT_LABEL_NAME`,
  ].join('\n');

  return {
    bytes,
    version: cfg.dwgVersion,
    stats,
    summaryText,
  };
}

function cleanMTextContent(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/\\P/gi, ' ')
    .replace(/\\~/g, ' ')
    .replace(/\\N/g, ' ');
  // Strip formatting blocks like {\fMS Gothic|b0|i0;text}
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\{\\[fFcChHwWaAqQtTpPlLsSoO][^;]*;([^{}]*)\}/g, '$1');
  }
  s = s
    .replace(/\\[fFcChHwWaAqQtTpPoOlLkKsS][^;\\}]*;/g, '')
    .replace(/\{|\}/g, '')
    .replace(/\\\\/g, '\\')
    .trim();
  return s;
}

function inferLineStyleFromLayer(layerName: string): LineStyleType {
  const u = layerName.toUpperCase();
  if (u.includes('BOUND') || u.includes('境界') || u.includes('筆')) return 'boundary';
  if (u.includes('CENTER') || u.includes('CL') || u.includes('中心')) return 'center';
  if (u.includes('ROAD') || u.includes('道') || u.includes('側溝')) return 'road';
  return 'structure';
}

function inferPointTypeFromLayer(layerName: string, fallback: PointType): PointType {
  const u = layerName.toUpperCase();
  if (u.includes('STATION') || u.includes('器械')) return 'station';
  if (u.includes('BACKSIGHT') || u.includes('後視')) return 'backsight';
  if (u.includes('CONTROL') || u.includes('基準') || u.includes('BM') || u.includes('TRAV')) {
    return 'control';
  }
  if (u.includes('STAKE') || u.includes('測設') || u.includes('計画')) return 'stakeout';
  if (u.includes('MEAS') || u.includes('現況') || u.includes('観測')) return 'measured';
  return fallback;
}

function resolveEntityHexColor(entity: Entity): string | undefined {
  let c = entity.color;
  if ((!c || c.isByLayer) && entity.layer?.color) {
    c = entity.layer.color;
  }
  if (!c) return undefined;
  let r = c.r;
  let g = c.g;
  let b = c.b;
  if (!c.isTrueColor && c.index > 0 && c.index < 256) {
    const rgb = Color.getIndexRGB(c.index);
    if (rgb && rgb.length >= 3) {
      [r, g, b] = rgb;
    }
  }
  if (
    typeof r !== 'number' ||
    typeof g !== 'number' ||
    typeof b !== 'number' ||
    (r === 255 && g === 255 && b === 255)
  ) {
    return undefined;
  }
  // Map to nearest readable preset or exact dark hex
  let bestHex: string = LINE_COLOR_PRESETS[0].hex;
  let bestDist = Infinity;
  for (const preset of LINE_COLOR_PRESETS) {
    const pr = parseInt(preset.hex.slice(1, 3), 16);
    const pg = parseInt(preset.hex.slice(3, 5), 16);
    const pb = parseInt(preset.hex.slice(5, 7), 16);
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestHex = preset.hex;
    }
  }
  return bestHex;
}

interface RawCadText {
  x: number;
  y: number;
  z: number;
  text: string;
  layer: string;
  matched?: boolean;
}

interface RawCadPoly {
  layer: string;
  color?: string;
  isClosed: boolean;
  vertices: Array<{x: number; y: number; z: number}>;
}

export interface CadImportResult {
  format: 'DXF' | 'DWG';
  dwgVersion?: string;
  points: SurveyPoint[];
  lines: SurveyLine[];
  memos: CadMemo[];
  layerNames: string[];
  stats: {
    rawPoints: number;
    rawLines: number;
    rawTexts: number;
    rawCircles: number;
    importedPoints: number;
    importedLines: number;
    importedMemos: number;
  };
  warnings: string[];
}

export async function parseCadFile(
  file: File,
  importSettings?: Partial<ImportSettings>,
  rawCadSettings?: Partial<CadExchangeSettings>
): Promise<CadImportResult> {
  const cfg = normalizeCadExchangeSettings(rawCadSettings);
  const scale = importSettings?.scaleFactor ?? 1.0;
  const defaultPointType: PointType = importSettings?.defaultPointType ?? 'stakeout';
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const headerProbe = new TextDecoder('ascii', {fatal: false}).decode(bytes.subarray(0, 12));
  const isDwgByMagic = /^AC10\d\d/.test(headerProbe);
  const isDwg = isDwgByMagic || /\.dwg$/i.test(file.name);

  const warnings: string[] = [];
  let doc: CadDocument;
  if (isDwg) {
    doc = DwgReader.readFromStream(buf, (_sender, e) => {
      if (e?.message) warnings.push(e.message);
    });
  } else {
    doc = DxfReader.readFromStream(bytes, (_sender, e) => {
      if (e?.message) warnings.push(e.message);
    });
  }

  const layerSet = new Set<string>();
  const rawPoints: Array<{
    x: number;
    y: number;
    z: number;
    layer: string;
    nameHint?: string;
    codeHint?: string;
  }> = [];
  const rawTexts: RawCadText[] = [];
  const rawPolys: RawCadPoly[] = [];
  let rawCircles = 0;

  const transformPoint = (
    p: {x: number; y: number; z?: number},
    tx?: {ox: number; oy: number; oz: number; sx: number; sy: number; sz: number; rotRad: number}
  ): {x: number; y: number; z: number} => {
    if (!tx) return {x: p.x, y: p.y, z: p.z ?? 0};
    const px = p.x * tx.sx;
    const py = p.y * tx.sy;
    const cos = Math.cos(tx.rotRad);
    const sin = Math.sin(tx.rotRad);
    return {
      x: tx.ox + px * cos - py * sin,
      y: tx.oy + px * sin + py * cos,
      z: tx.oz + (p.z ?? 0) * tx.sz,
    };
  };

  const visitEntity = (
    entity: Entity,
    parentLayer?: string,
    tx?: {ox: number; oy: number; oz: number; sx: number; sy: number; sz: number; rotRad: number},
    depth = 0
  ) => {
    const layer =
      entity.layer?.name && entity.layer.name !== '0'
        ? entity.layer.name
        : parentLayer || entity.layer?.name || '0';
    if (layer) layerSet.add(layer);

    if (entity instanceof Point) {
      const tp = transformPoint(entity.location, tx);
      rawPoints.push({x: tp.x, y: tp.y, z: tp.z, layer});
      return;
    }

    if (entity instanceof Circle && !(entity instanceof Arc)) {
      rawCircles++;
      if (cfg.importCircleCenters) {
        const tp = transformPoint(entity.center, tx);
        rawPoints.push({x: tp.x, y: tp.y, z: tp.z, layer, codeHint: '円中心'});
      }
      return;
    }

    if (entity instanceof Arc) {
      const pts = entity.polygonalVertexes?.(16) ?? [];
      if (pts.length >= 2) {
        rawPolys.push({
          layer,
          color: resolveEntityHexColor(entity),
          isClosed: false,
          vertices: pts.map((v) => transformPoint(v, tx)),
        });
      }
      return;
    }

    if (entity instanceof Line) {
      const s = transformPoint(entity.startPoint, tx);
      const e = transformPoint(entity.endPoint, tx);
      rawPolys.push({
        layer,
        color: resolveEntityHexColor(entity),
        isClosed: false,
        vertices: [s, e],
      });
      return;
    }

    if (entity instanceof LwPolyline) {
      const verts = entity.vertices.map((v) =>
        transformPoint({x: v.location.x, y: v.location.y, z: entity.elevation || 0}, tx)
      );
      if (verts.length >= 2) {
        rawPolys.push({
          layer,
          color: resolveEntityHexColor(entity),
          isClosed: Boolean(entity.isClosed),
          vertices: verts,
        });
      }
      return;
    }

    if (entity instanceof Polyline2D || entity instanceof Polyline3D || entity instanceof Polyline) {
      const verts: Array<{x: number; y: number; z: number}> = [];
      for (const v of entity.vertices) {
        const loc = (v as {location?: {x: number; y: number; z?: number}}).location;
        if (loc) verts.push(transformPoint(loc, tx));
      }
      if (verts.length >= 2) {
        rawPolys.push({
          layer,
          color: resolveEntityHexColor(entity),
          isClosed: Boolean(entity.isClosed),
          vertices: verts,
        });
      }
      return;
    }

    if (entity instanceof Spline) {
      const src =
        entity.fitPoints && entity.fitPoints.length >= 2
          ? entity.fitPoints
          : entity.controlPoints;
      if (src && src.length >= 2) {
        rawPolys.push({
          layer,
          color: resolveEntityHexColor(entity),
          isClosed: Boolean(entity.isClosed),
          vertices: src.map((v) => transformPoint(v, tx)),
        });
      }
      return;
    }

    if (entity instanceof TextEntity || entity instanceof MText) {
      const cleaned = cleanMTextContent(entity.value || '');
      if (cleaned) {
        const tp = transformPoint(entity.insertPoint, tx);
        rawTexts.push({x: tp.x, y: tp.y, z: tp.z, text: cleaned, layer});
      }
      return;
    }

    if (entity instanceof Insert && depth < 3) {
      const blockPt = transformPoint(entity.insertPoint, tx);
      const attrs = entity.attributes ? Array.from(entity.attributes) : [];
      let nameHint: string | undefined;
      for (const attr of attrs) {
        const val = cleanMTextContent(attr.value || '');
        if (val) {
          if (!nameHint) nameHint = val;
          rawTexts.push({
            x: blockPt.x,
            y: blockPt.y,
            z: blockPt.z,
            text: val,
            layer,
          });
        }
      }
      const subEntities = entity.block?.entities ? Array.from(entity.block.entities) : [];
      if (subEntities.length > 0 && subEntities.length <= 250) {
        const nextTx = {
          ox: blockPt.x,
          oy: blockPt.y,
          oz: blockPt.z,
          sx: (tx?.sx ?? 1) * (entity.xScale || 1),
          sy: (tx?.sy ?? 1) * (entity.yScale || 1),
          sz: (tx?.sz ?? 1) * (entity.zScale || 1),
          rotRad: (tx?.rotRad ?? 0) + (entity.rotation || 0),
        };
        for (const sub of subEntities) {
          visitEntity(sub, layer, nextTx, depth + 1);
        }
      } else {
        rawPoints.push({
          x: blockPt.x,
          y: blockPt.y,
          z: blockPt.z,
          layer,
          nameHint: nameHint || entity.block?.name,
          codeHint: entity.block?.name || 'ブロック',
        });
      }
    }
  };

  for (const entity of doc.entities ?? []) {
    visitEntity(entity);
  }

  // Deduplicate & build SurveyPoints in Survey coordinates
  const now = new Date().toISOString();
  const baseStamp = Date.now();
  const points: SurveyPoint[] = [];
  const DEDUP_TOL_SQ = 0.002 * 0.002; // 2mm dedup tolerance

  const findExistingPointIdx = (sx: number, sy: number): number => {
    for (let i = 0; i < points.length; i++) {
      const dx = points[i].x - sx;
      const dy = points[i].y - sy;
      if (dx * dx + dy * dy <= DEDUP_TOL_SQ) return i;
    }
    return -1;
  };

  let ptSeq = 1;
  for (const rp of rawPoints) {
    const {x, y} = fromCadCoords(rp.x, rp.y, cfg.axisOrder, scale);
    const z = Number.isFinite(rp.z) ? rp.z : 0;
    const existIdx = findExistingPointIdx(x, y);
    if (existIdx >= 0) {
      if (rp.nameHint && /^CAD-\d+$/.test(points[existIdx].name)) {
        points[existIdx].name = rp.nameHint;
      }
      if (Math.abs(points[existIdx].z) < 1e-6 && Math.abs(z) > 1e-6) {
        points[existIdx].z = z;
      }
      continue;
    }
    const name = rp.nameHint?.trim() || `CAD-${ptSeq}`;
    ptSeq++;
    points.push({
      id: `cad_pt_${baseStamp}_${points.length}`,
      name,
      x,
      y,
      z,
      code: rp.codeHint || rp.layer || 'CAD読込',
      type: inferPointTypeFromLayer(rp.layer, defaultPointType),
      createdAt: now,
      note: rp.layer && rp.layer !== '0' ? `CAD層:${rp.layer}` : 'CAD読込',
    });
  }

  // Convert CAD texts to Survey coords & optionally associate to nearest SurveyPoint
  const surveyTexts = rawTexts.map((rt) => {
    const {x, y} = fromCadCoords(rt.x, rt.y, cfg.axisOrder, scale);
    return {...rt, sx: x, sy: y};
  });

  if (cfg.associateNearbyText && points.length > 0 && surveyTexts.length > 0) {
    const snapR2 = cfg.textSnapRadiusM * cfg.textSnapRadiusM;
    for (const st of surveyTexts) {
      if (st.layer.toUpperCase() === 'CAD_MEMOS') continue;
      let bestIdx = -1;
      let bestD2 = snapR2;
      for (let i = 0; i < points.length; i++) {
        const dx = points[i].x - st.sx;
        const dy = points[i].y - st.sy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        st.matched = true;
        const pt = points[bestIdx];
        const zMatch = st.text.match(/^(?:Z|H|EL|GH)?\s*[:=＝]?\s*(-?\d+(?:\.\d+)?)(?:\s*\[([^\]]+)\])?$/i);
        if (zMatch) {
          const zVal = parseFloat(zMatch[1]);
          if (Number.isFinite(zVal) && Math.abs(pt.z) < 1e-6) {
            pt.z = zVal;
          }
          if (zMatch[2]) {
            pt.code = zMatch[2];
          }
        } else if (/^CAD-\d+$/.test(pt.name) && st.text.length <= 32) {
          pt.name = st.text;
        } else if (pt.code === 'CAD読込' || pt.code === '円中心') {
          pt.code = st.text.slice(0, 24);
        }
      }
    }
  }

  // Build SurveyLines from CAD LINE / LWPOLYLINE / POLYLINE / ARC / SPLINE
  const lines: SurveyLine[] = [];
  if (cfg.importLines) {
    let lineSeq = 1;
    for (const poly of rawPolys) {
      // Ignore small 3-vertex station marker triangles emitted on SURVEY_STATION layer
      if (
        poly.layer.toUpperCase() === 'SURVEY_STATION' &&
        poly.isClosed &&
        poly.vertices.length === 3
      ) {
        const xs = poly.vertices.map((v) => v.x);
        const ys = poly.vertices.map((v) => v.y);
        const span = Math.max(
          Math.max(...xs) - Math.min(...xs),
          Math.max(...ys) - Math.min(...ys)
        );
        if (span < 1.5) continue;
      }
      const pointIds: string[] = [];
      const coords: Array<{x: number; y: number}> = [];
      for (const v of poly.vertices) {
        const {x, y} = fromCadCoords(v.x, v.y, cfg.axisOrder, scale);
        const z = Number.isFinite(v.z) ? v.z : 0;
        coords.push({x, y});

        let ptIdx = findExistingPointIdx(x, y);
        if (ptIdx < 0) {
          ptIdx = points.length;
          points.push({
            id: `cad_pt_${baseStamp}_${ptIdx}`,
            name: `L${lineSeq}-${pointIds.length + 1}`,
            x,
            y,
            z,
            code: poly.layer && poly.layer !== '0' ? poly.layer : 'CAD結線',
            type: inferPointTypeFromLayer(poly.layer, defaultPointType),
            createdAt: now,
            note: poly.layer && poly.layer !== '0' ? `CAD層:${poly.layer}` : 'CAD結線',
          });
        }
        const pid = points[ptIdx].id;
        if (pointIds[pointIds.length - 1] !== pid) {
          pointIds.push(pid);
        }
      }

      if (poly.isClosed && pointIds.length >= 3 && pointIds[0] !== pointIds[pointIds.length - 1]) {
        pointIds.push(pointIds[0]);
        coords.push(coords[0]);
      }

      if (pointIds.length >= 2) {
        lines.push({
          id: `cad_ln_${baseStamp}_${lineSeq}`,
          name: poly.layer && poly.layer !== '0' ? `${poly.layer}_${lineSeq}` : `CAD線${lineSeq}`,
          style: inferLineStyleFromLayer(poly.layer),
          color: poly.color,
          pointIds,
          coords,
        });
        lineSeq++;
      }
    }
  }

  // Standalone texts as CadMemo (if enabled or if there are no geometric entities)
  const memos: CadMemo[] = [];
  if (cfg.importMemos) {
    for (let i = 0; i < surveyTexts.length; i++) {
      const st = surveyTexts[i];
      if (st.matched) continue;
      memos.push({
        id: `cad_memo_${baseStamp}_${i}`,
        x: st.sx,
        y: st.sy,
        text: st.text,
        color: '#0891B2',
        createdAt: now,
      });
    }
  }

  const verCode = doc.header?.version;
  const dwgVersion =
    typeof verCode === 'number'
      ? Object.keys(ACadVersion).find(
          (k) => (ACadVersion as unknown as Record<string, number>)[k] === verCode
        )
      : undefined;

  return {
    format: isDwg ? 'DWG' : 'DXF',
    dwgVersion,
    points,
    lines,
    memos,
    layerNames: Array.from(layerSet),
    stats: {
      rawPoints: rawPoints.length,
      rawLines: rawPolys.length,
      rawTexts: rawTexts.length,
      rawCircles,
      importedPoints: points.length,
      importedLines: lines.length,
      importedMemos: memos.length,
    },
    warnings: Array.from(new Set(warnings)).slice(0, 10),
  };
}
