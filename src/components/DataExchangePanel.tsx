import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Map as MapIcon,
  Settings,
  Share2,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import {
  IconCoordAdd,
  IconFileApaIn,
  IconFileApaOut,
  IconFileCsvIn,
  IconFileCsvOut,
  IconFileDwgIn,
  IconFileDwgOut,
  IconFileDxfIn,
  IconFileDxfOut,
  IconFileSimaIn,
  IconFileSimaOut,
  IconObsCsvOut,
} from './SokurimoIcons';
import {
  CadExchangeSettings,
  CadMemo,
  ExportDestinationMode,
  ExportSettings,
  ImportSettings,
  PointType,
  RawObservation,
  SurveyJob,
  SurveyLine,
  SurveyPoint,
} from '../types/survey';
import {
  exportObservationsToCSV,
  exportToAPA,
  exportToCSV,
  exportToSIMA,
  getApaObservationCount,
  parseAPAFull,
  parseCSV,
  parseSIMAFull,
  readSurveyTextFile,
} from '../utils/simaExchange';
import {
  DEFAULT_CAD_EXCHANGE_SETTINGS,
  exportToDWG,
  exportToDXF,
  normalizeCadExchangeSettings,
  parseCadFile,
} from '../utils/cadExchange';
import {
  DEFAULT_EXPORT_SETTINGS,
  exportSurveyFile,
  formatExportDestinationLabel,
  getExportCapabilities,
  getSavedExportDirectoryInfo,
  normalizeExportSettings,
} from '../utils/exportManager';
import {ExchangeSettingsContent, ExchangeSettingsTab} from './ExchangeSettingsContent';

interface DataExchangePanelProps {
  job: SurveyJob;
  importSettings: ImportSettings;
  onUpdateImportSettings: (patch: Partial<ImportSettings>) => void;
  exportSettings?: ExportSettings;
  onUpdateExportSettings?: (patch: Partial<ExportSettings>) => void;
  cadSettings?: CadExchangeSettings;
  onUpdateCadSettings?: (patch: Partial<CadExchangeSettings>) => void;
  onAddPoint: (pt: Omit<SurveyPoint, 'id' | 'createdAt'>) => void;
  onImportData: (result: {
    points: SurveyPoint[];
    lines: SurveyLine[];
    observations?: RawObservation[];
    memos?: CadMemo[];
    replaceExisting: boolean;
  }) => void;
  onRestoreJobBackup?: (job: SurveyJob) => void;
  onOpenSettingsGis?: () => void;
  gisLayerCount?: number;
  onOpenBrowse: () => void;
  onOpenMap: () => void;
  hiddenPointCount?: number;
  onOpenPointVisibility?: () => void;
}

type ImportKind = 'apa' | 'sima' | 'csv' | 'dxf' | 'dwg';

export const DataExchangePanel: React.FC<DataExchangePanelProps> = ({
  job,
  importSettings,
  onUpdateImportSettings,
  exportSettings: propExportSettings,
  onUpdateExportSettings,
  cadSettings: propCadSettings,
  onUpdateCadSettings,
  onAddPoint,
  onImportData,
  onRestoreJobBackup,
  onOpenSettingsGis,
  gisLayerCount = 0,
  onOpenBrowse,
  onOpenMap,
  hiddenPointCount = 0,
  onOpenPointVisibility,
}) => {
  const [localExportSettings, setLocalExportSettings] = useState<ExportSettings>(
    DEFAULT_EXPORT_SETTINGS
  );
  const [localCadSettings, setLocalCadSettings] = useState<CadExchangeSettings>(
    DEFAULT_CAD_EXCHANGE_SETTINGS
  );

  const exportSettings = useMemo(
    () => normalizeExportSettings(propExportSettings ?? localExportSettings),
    [propExportSettings, localExportSettings]
  );
  const cadSettings = useMemo(
    () => normalizeCadExchangeSettings(propCadSettings ?? localCadSettings),
    [propCadSettings, localCadSettings]
  );

  const updateExportSettings = (patch: Partial<ExportSettings>) => {
    if (onUpdateExportSettings) {
      onUpdateExportSettings(patch);
    } else {
      setLocalExportSettings((prev) => ({...prev, ...patch}));
    }
  };

  const updateCadSettings = (patch: Partial<CadExchangeSettings>) => {
    if (onUpdateCadSettings) {
      onUpdateCadSettings(patch);
    } else {
      setLocalCadSettings((prev) => ({...prev, ...patch}));
    }
  };

  const [notice, setNotice] = useState<{
    text: string;
    showMapLink?: boolean;
    tone?: 'ok' | 'warn';
  } | null>(null);
  const [modal, setModal] = useState<'register' | 'settings' | null>(null);
  const [settingsTab, setSettingsTab] = useState<ExchangeSettingsTab>('export');
  const [importKind, setImportKind] = useState<ImportKind>('sima');
  const [savedDirInfo, setSavedDirInfo] = useState<{configured: boolean; name: string}>({
    configured: false,
    name: exportSettings.directoryName || '',
  });
  const [exportPreview, setExportPreview] = useState<{
    filename: string;
    data: string | Uint8Array;
    previewText: string;
    mime: string;
    isBinary?: boolean;
    isObsFormat?: boolean;
    obsCount?: number;
    destinationLabel?: string;
  } | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

  // Manual 座標登録 form
  const [ptName, setPtName] = useState('');
  const [ptX, setPtX] = useState('');
  const [ptY, setPtY] = useState('');
  const [ptZ, setPtZ] = useState('0.000');
  const [ptCode, setPtCode] = useState('基準点');
  const [ptType, setPtType] = useState<PointType>('stakeout');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const capabilities = useMemo(() => getExportCapabilities(), []);
  const totalObsCount = getApaObservationCount(job);

  useEffect(() => {
    let cancelled = false;
    void getSavedExportDirectoryInfo().then((info) => {
      if (cancelled) return;
      setSavedDirInfo(info);
      if (info.configured && info.name && info.name !== exportSettings.directoryName) {
        updateExportSettings({directoryName: info.name});
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const showNotice = (text: string, showMapLink = false, tone: 'ok' | 'warn' = 'ok') => {
    setNotice({text, showMapLink, tone});
  };

  const runExport = async (params: {
    filename: string;
    data: string | Uint8Array;
    previewText?: string;
    mime?: string;
    isBinary?: boolean;
    isObsFormat?: boolean;
    summaryPrefix: string;
    overrideMode?: ExportDestinationMode;
  }) => {
    const mime = params.mime || 'text/plain;charset=utf-8';
    const res = await exportSurveyFile({
      filename: params.filename,
      data: params.data,
      mime,
      exportSettings,
      jobName: job.name,
      overrideMode: params.overrideMode,
      fallbackOnError: params.overrideMode === undefined,
    });

    setCopiedPreview(false);
    setExportPreview({
      filename: params.filename,
      data: params.data,
      previewText:
        params.previewText ?? (typeof params.data === 'string' ? params.data : ''),
      mime,
      isBinary: params.isBinary,
      isObsFormat: params.isObsFormat,
      obsCount: params.isObsFormat ? totalObsCount : undefined,
      destinationLabel: res.ok ? res.destinationLabel : undefined,
    });

    if (res.cancelled) {
      showNotice('ファイル保存をキャンセルしました', false, 'warn');
      return;
    }
    if (!res.ok) {
      showNotice(res.error || 'ファイルの出力に失敗しました', false, 'warn');
      return;
    }
    showNotice(`${params.summaryPrefix}（出力先: ${res.destinationLabel}）`);
  };

  const triggerImport = (kind: ImportKind) => {
    setImportKind(kind);
    if (fileInputRef.current) {
      fileInputRef.current.accept =
        kind === 'apa'
          ? '.apa,.txt'
          : kind === 'sima'
          ? '.sim,.sima,.txt'
          : kind === 'csv'
          ? '.csv,.txt'
          : kind === 'dxf'
          ? '.dxf,.DXF'
          : '.dwg,.DWG';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      if (importKind === 'dxf' || importKind === 'dwg') {
        const res = await parseCadFile(file, importSettings, cadSettings);
        if (res.points.length > 0 || res.lines.length > 0 || res.memos.length > 0) {
          onImportData({
            points: res.points,
            lines: res.lines,
            memos: res.memos.length > 0 ? res.memos : undefined,
            replaceExisting: importSettings.replaceExisting,
          });
          const extra: string[] = [];
          if (res.lines.length > 0) extra.push(`結線 ${res.lines.length}本`);
          if (res.memos.length > 0) extra.push(`メモ ${res.memos.length}件`);
          if (res.layerNames.length > 0) extra.push(`${res.layerNames.length}レイヤー`);
          const extraMsg = extra.length > 0 ? ` / ${extra.join(' / ')}` : '';
          showNotice(
            `${file.name} (${res.format}${res.dwgVersion ? ` ${res.dwgVersion}` : ''}) から ${res.points.length}点${extraMsg}を取り込みました`,
            true
          );
        } else {
          showNotice(
            `${file.name} (${res.format}) から座標・図形データが見つかりませんでした。CAD座標軸設定を確認してください。`,
            false,
            'warn'
          );
        }
        return;
      }

      const text = await readSurveyTextFile(file);
      let pts: SurveyPoint[] = [];
      let lns: SurveyLine[] = [];
      let obs: RawObservation[] = [];

      if (importKind === 'apa') {
        const res = parseAPAFull(text, importSettings);
        pts = res.points;
        obs = res.observations;
      } else if (importKind === 'sima') {
        const res = parseSIMAFull(text, importSettings);
        pts = res.points;
        lns = res.lines;
      } else {
        pts = parseCSV(text, importSettings);
      }

      if (pts.length > 0 || obs.length > 0) {
        onImportData({
          points: pts,
          lines: lns,
          observations: obs.length > 0 ? obs : undefined,
          replaceExisting: importSettings.replaceExisting,
        });
        const extra: string[] = [];
        if (lns.length > 0) extra.push(`結線 ${lns.length}本`);
        if (obs.length > 0) extra.push(`観測 ${obs.length}件`);
        const extraMsg = extra.length > 0 ? ` / ${extra.join(' / ')}` : '';
        showNotice(
          `${file.name} (${importKind.toUpperCase()}) から ${pts.length}点${extraMsg}を取り込みました`,
          true
        );
      } else {
        showNotice('有効な座標データが見つかりませんでした。取込設定を確認してください', false, 'warn');
      }
    } catch (err) {
      showNotice(
        `ファイルの読込に失敗しました: ${(err as Error)?.message || '形式エラー'}`,
        false,
        'warn'
      );
    }
  };

  const handleBackupFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await readSurveyTextFile(file);
      const parsed = JSON.parse(text) as Partial<SurveyJob>;
      if (
        !parsed ||
        typeof parsed.name !== 'string' ||
        !Array.isArray(parsed.points) ||
        !parsed.station ||
        typeof parsed.station.stationX !== 'number'
      ) {
        showNotice('バックアップファイルの形式が正しくありません (.s5job.json)', false, 'warn');
        e.target.value = '';
        return;
      }
      const normalizedJob: SurveyJob = {
        id: parsed.id || `job_${Date.now()}`,
        name: parsed.name,
        zone: typeof parsed.zone === 'number' ? parsed.zone : 2,
        scaleFactor: typeof parsed.scaleFactor === 'number' ? parsed.scaleFactor : 1.0,
        createdAt: parsed.createdAt || new Date().toISOString(),
        station: parsed.station,
        points: parsed.points,
        lines: Array.isArray(parsed.lines) ? parsed.lines : [],
        observations: Array.isArray(parsed.observations) ? parsed.observations : [],
        traverseHistory: Array.isArray(parsed.traverseHistory) ? parsed.traverseHistory : [],
        tieHistory: Array.isArray(parsed.tieHistory) ? parsed.tieHistory : [],
        inspections: Array.isArray(parsed.inspections) ? parsed.inspections : [],
        photos: Array.isArray(parsed.photos) ? parsed.photos : [],
        mapOverlay: parsed.mapOverlay ?? null,
        memos: Array.isArray(parsed.memos) ? parsed.memos : [],
        structures: Array.isArray(parsed.structures) ? parsed.structures : [],
        rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [],
        crossSections: Array.isArray(parsed.crossSections) ? parsed.crossSections : [],
        alignmentRoute: parsed.alignmentRoute ?? null,
        hiddenPointIds: Array.isArray(parsed.hiddenPointIds) ? parsed.hiddenPointIds : [],
      };
      onRestoreJobBackup?.(normalizedJob);
      showNotice(
        `現場「${normalizedJob.name}」を復元しました (${normalizedJob.points.length}点)`,
        true
      );
    } catch {
      showNotice('JSONバックアップの読み込みに失敗しました', false, 'warn');
    }
    e.target.value = '';
  };

  const handleRegisterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const x = parseFloat(ptX);
    const y = parseFloat(ptY);
    const z = parseFloat(ptZ) || 0;
    if (!ptName.trim() || Number.isNaN(x) || Number.isNaN(y)) return;
    onAddPoint({
      name: ptName.trim(),
      x,
      y,
      z,
      code: ptCode.trim() || '手入力',
      type: ptType,
    });
    showNotice(`${ptName.trim()} を登録しました`, true);
    setPtName('');
    setPtX('');
    setPtY('');
    setPtZ('0.000');
    setModal(null);
  };

  const effectiveDestLabel = formatExportDestinationLabel(
    exportSettings,
    savedDirInfo.configured ? savedDirInfo.name : exportSettings.directoryName
  );

  const tiles: Array<{
    label: string;
    sub: string;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      label: 'APA出力',
      sub: `座標${job.points.length} / 観測${totalObsCount}`,
      icon: <IconFileApaOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        const content = exportToAPA(job);
        void runExport({
          filename: `${job.name}.apa`,
          data: content,
          mime: 'text/plain;charset=utf-8',
          isObsFormat: true,
          summaryPrefix: `${job.name}.apa を出力しました（座標 ${job.points.length}点 / 観測 ${totalObsCount}件）`,
        });
      },
    },
    {
      label: 'SIMA出力',
      sub: '.sim 書出',
      icon: <IconFileSimaOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        const content = exportToSIMA(job);
        void runExport({
          filename: `${job.name}.sim`,
          data: content,
          mime: 'text/plain;charset=utf-8',
          summaryPrefix: `${job.name}.sim を出力しました（座標 ${job.points.length}点）`,
        });
      },
    },
    {
      label: 'CSV出力',
      sub: '座標CSV',
      icon: <IconFileCsvOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        const content = exportToCSV(job);
        void runExport({
          filename: `${job.name}.csv`,
          data: content,
          mime: 'text/csv;charset=utf-8',
          summaryPrefix: `${job.name}.csv を出力しました（座標 ${job.points.length}点）`,
        });
      },
    },
    {
      label: 'DXF出力',
      sub: `.dxf (${cadSettings.dxfEncoding === 'sjis' ? 'SJIS' : 'UTF8'})`,
      icon: <IconFileDxfOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        try {
          const out = exportToDXF(job, cadSettings);
          void runExport({
            filename: `${job.name}.dxf`,
            data: out.bytes,
            previewText: out.text,
            mime: 'application/dxf',
            summaryPrefix: `${job.name}.dxf を出力しました（${out.stats.pointCount}点 / 結線${out.stats.lineCount}本）`,
          });
        } catch (err) {
          showNotice(`DXF出力エラー: ${(err as Error)?.message || '失敗'}`, false, 'warn');
        }
      },
    },
    {
      label: 'DWG出力',
      sub: `.dwg (${cadSettings.dwgVersion})`,
      icon: <IconFileDwgOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        try {
          const out = exportToDWG(job, cadSettings);
          void runExport({
            filename: `${job.name}.dwg`,
            data: out.bytes,
            previewText: out.summaryText,
            mime: 'application/acad',
            isBinary: true,
            summaryPrefix: `${job.name}.dwg (${out.version}) を出力しました（${out.stats.pointCount}点 / 結線${out.stats.lineCount}本）`,
          });
        } catch (err) {
          showNotice(`DWG出力エラー: ${(err as Error)?.message || '失敗'}`, false, 'warn');
        }
      },
    },
    {
      label: '観測CSV出力',
      sub: `生データ ${totalObsCount}件`,
      icon: <IconObsCsvOut className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => {
        const content = exportObservationsToCSV(job);
        void runExport({
          filename: `${job.name}_obs.csv`,
          data: content,
          mime: 'text/csv;charset=utf-8',
          isObsFormat: true,
          summaryPrefix: `観測生データCSVを出力しました (${totalObsCount}件)`,
        });
      },
    },
    {
      label: 'APA入力',
      sub: '.apa 読込',
      icon: <IconFileApaIn className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => triggerImport('apa'),
    },
    {
      label: 'SIMA入力',
      sub: '.sim 読込',
      icon: <IconFileSimaIn className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => triggerImport('sima'),
    },
    {
      label: 'CSV入力',
      sub: '.csv 読込',
      icon: <IconFileCsvIn className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => triggerImport('csv'),
    },
    {
      label: 'DXF入力',
      sub: '.dxf 読込',
      icon: <IconFileDxfIn className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => triggerImport('dxf'),
    },
    {
      label: 'DWG入力',
      sub: '.dwg 読込',
      icon: <IconFileDwgIn className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => triggerImport('dwg'),
    },
    {
      label: '座標登録',
      sub: '手入力追加',
      icon: <IconCoordAdd className="w-11 h-11 sm:w-12 sm:h-12" />,
      onClick: () => setModal('register'),
    },
  ];

  return (
    <div className="h-full flex flex-col justify-between bg-[#F8FAFC] text-slate-900">
      <div className="bg-white border-b border-slate-200 text-slate-900 px-3 py-2 flex items-center justify-between gap-2 shrink-0 min-h-[48px]">
        <div className="min-w-0">
          <div className="text-sm font-bold truncate">
            データ入出力 (SIMA / APA / CSV / DXF / DWG)
          </div>
          <div className="text-[10px] font-mono tabular-nums text-slate-500 truncate">
            座標 {job.points.length}点 · 結線 {job.lines.length}本
          </div>
        </div>
        <button
          type="button"
          onClick={() => setModal('settings')}
          className="min-h-[36px] px-3 rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shrink-0 whitespace-nowrap shadow-xs"
        >
          <Settings className="w-4 h-4" />
          <span>設定</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        onChange={handleFileChange}
        className="hidden"
      />
      <input
        ref={backupInputRef}
        type="file"
        accept=".json,.s5job.json"
        onChange={handleBackupFileChange}
        className="hidden"
      />

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {/* Compact current settings summary strip */}
        <div className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <FolderOpen className="w-3.5 h-3.5 text-[#CA8A04] shrink-0" />
            <span className="font-bold text-slate-500 shrink-0">出力先:</span>
            <span className="font-extrabold text-slate-900 truncate">{effectiveDestLabel}</span>
            {exportSettings.organizeByJobSubfolder && (
              <span className="text-[10px] font-bold text-[#92400E] shrink-0">
                (現場フォルダ)
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-[10px] font-bold text-slate-500 shrink-0">
            <span>
              取込:{importSettings.coordOrder}
              {importSettings.replaceExisting ? '・上書' : ''}
            </span>
            <span>·</span>
            <span>
              CAD:{cadSettings.dxfEncoding === 'sjis' ? 'SJIS' : 'UTF8'}/{cadSettings.dwgVersion}
            </span>
          </div>
        </div>

        {/* 12 I/O Tiles (4 rows x 3 cols) */}
        <div className="grid grid-cols-3 gap-2">
          {tiles.map((t) => (
            <button
              key={t.label}
              type="button"
              onClick={t.onClick}
              className="min-h-[96px] flex flex-col items-center justify-center gap-1 p-2 rounded-2xl bg-white hover:bg-[#FEFCE8] border-2 border-slate-200 hover:border-[#CA8A04] shadow-sm active:scale-95 transition-all"
            >
              <div className="flex items-center justify-center">{t.icon}</div>
              <div className="text-center">
                <div className="text-xs font-extrabold text-slate-900 whitespace-nowrap">
                  {t.label}
                </div>
                <div className="text-[10px] text-slate-500 whitespace-nowrap">{t.sub}</div>
              </div>
            </button>
          ))}
        </div>

        {notice && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs font-bold ${
              notice.tone === 'warn'
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : 'bg-emerald-50 border-emerald-300 text-emerald-800'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {notice.tone === 'warn' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span className="break-all">{notice.text}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {notice.showMapLink && onOpenPointVisibility && (
                <button
                  type="button"
                  onClick={onOpenPointVisibility}
                  className="min-h-[36px] px-3 rounded-lg bg-white hover:bg-amber-50 border border-[#CA8A04] text-[#92400E] text-xs font-extrabold flex items-center gap-1 whitespace-nowrap"
                >
                  {hiddenPointCount > 0 ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                  <span>表示点を選択 (接頭辞等)</span>
                </button>
              )}
              {notice.showMapLink && (
                <button
                  type="button"
                  onClick={onOpenMap}
                  className="min-h-[36px] px-3 rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 text-xs font-extrabold flex items-center gap-1 whitespace-nowrap"
                >
                  <MapIcon className="w-3.5 h-3.5" />
                  <span>現場マップで表示 →</span>
                </button>
              )}
            </div>
          </div>
        )}

        {onOpenPointVisibility && job.points.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs">
            <div className="text-slate-700 font-bold">
              図面・一覧の表示点:{' '}
              <span className="font-mono font-extrabold text-slate-950">
                {Math.max(0, job.points.length - hiddenPointCount)} / {job.points.length}点
              </span>
              {hiddenPointCount > 0 && (
                <span className="ml-1.5 text-[#92400E] font-extrabold">
                  ({hiddenPointCount}点 非表示中)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onOpenPointVisibility}
              className="min-h-[32px] px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-[#92400E] text-[11px] font-extrabold flex items-center gap-1 whitespace-nowrap"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>表示する点・接頭辞を選択</span>
            </button>
          </div>
        )}

        {exportPreview && (
          <div className="bg-white rounded-xl border border-slate-300 p-3 space-y-2 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-extrabold text-slate-900 truncate">
                  {exportPreview.isBinary ? 'バイナリ出力情報' : '出力内容プレビュー'}:{' '}
                  {exportPreview.filename}
                </div>
                {exportPreview.destinationLabel && (
                  <div className="text-[10px] text-slate-500 truncate">
                    保存先: {exportPreview.destinationLabel}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(exportPreview.previewText);
                      setCopiedPreview(true);
                    } catch {
                      setCopiedPreview(false);
                    }
                  }}
                  className="min-h-[32px] px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-300 text-[11px] font-bold text-slate-800 flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedPreview ? 'コピー済' : 'コピー'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void runExport({
                      filename: exportPreview.filename,
                      data: exportPreview.data,
                      previewText: exportPreview.previewText,
                      mime: exportPreview.mime,
                      isBinary: exportPreview.isBinary,
                      isObsFormat: exportPreview.isObsFormat,
                      summaryPrefix: `${exportPreview.filename} を保存しました`,
                      overrideMode: 'ask',
                    })
                  }
                  className="min-h-[32px] px-2.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-[11px] font-bold flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>別場所へ保存</span>
                </button>
                {capabilities.supportsWebShare && (
                  <button
                    type="button"
                    onClick={() =>
                      void runExport({
                        filename: exportPreview.filename,
                        data: exportPreview.data,
                        previewText: exportPreview.previewText,
                        mime: exportPreview.mime,
                        isBinary: exportPreview.isBinary,
                        isObsFormat: exportPreview.isObsFormat,
                        summaryPrefix: `${exportPreview.filename} を共有しました`,
                        overrideMode: 'share',
                      })
                    }
                    className="min-h-[32px] px-2.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-300 text-sky-900 text-[11px] font-bold flex items-center gap-1"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>共有</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void runExport({
                      filename: exportPreview.filename,
                      data: exportPreview.data,
                      previewText: exportPreview.previewText,
                      mime: exportPreview.mime,
                      isBinary: exportPreview.isBinary,
                      isObsFormat: exportPreview.isObsFormat,
                      summaryPrefix: `${exportPreview.filename} を再保存しました`,
                    })
                  }
                  className="min-h-[32px] px-2.5 rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 text-[11px] font-extrabold flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>再保存</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExportPreview(null)}
                  aria-label="プレビューを閉じる"
                  className="p-1 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {exportPreview.isObsFormat && exportPreview.obsCount === 0 && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px] text-amber-900 font-bold">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  観測生データが 0件 のため、APAの観測レコード(F)は 0件 です（座標マスター Gレコード {job.points.length}点のみ出力）。「現況観測」「電子野帳」「縦横断観測」で観測すると Fレコードも出力されます。
                </span>
              </div>
            )}

            <textarea
              readOnly
              value={exportPreview.previewText}
              rows={7}
              className="w-full p-2.5 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[11px] text-slate-800 leading-relaxed resize-y"
            />
          </div>
        )}

        {/* Full Job JSON Backup & Restore Strip */}
        <div className="bg-white rounded-xl border border-slate-300 p-3 space-y-2">
          <div className="text-[11px] font-bold text-slate-600">
            現場バックアップ（座標・観測生データ・路線・写真・器械設定を一括保存）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                void runExport({
                  filename: `${job.name}.s5job.json`,
                  data: JSON.stringify(job, null, 2),
                  mime: 'application/json',
                  summaryPrefix: `${job.name}.s5job.json を保存しました`,
                })
              }
              className="min-h-[46px] px-3 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>現場まるごと保存 (.s5job.json)</span>
            </button>
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="min-h-[46px] px-3 rounded-lg border border-slate-400 bg-slate-100 hover:bg-slate-200 text-slate-900 text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>バックアップ復元</span>
            </button>
          </div>
        </div>
      </div>

      <div className="p-2.5 bg-white border-t border-slate-300 grid grid-cols-2 gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenBrowse}
          className="min-h-[48px] rounded-lg bg-[#E2E5E9] hover:bg-[#D1D5DB] text-slate-900 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
        >
          <Table2 className="w-4 h-4" />
          <span>データ閲覧 ({job.points.length}点)</span>
        </button>
        <button
          type="button"
          onClick={onOpenMap}
          className="min-h-[48px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-1.5 whitespace-nowrap"
        >
          <MapIcon className="w-4 h-4" />
          <span>現場マップへ</span>
        </button>
      </div>

      {/* Modal: 座標登録 */}
      {modal === 'register' && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleRegisterSubmit}
            className="w-full max-w-sm rounded-t-3xl sm:rounded-xl bg-white shadow-2xl overflow-hidden border border-slate-200 pb-safe"
          >
            <div className="bg-slate-50 border-b border-slate-200 text-slate-900 px-4 py-3 flex items-center justify-between">
              <span className="text-sm font-bold">新規座標登録</span>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  placeholder="点名 (例: P201)"
                  value={ptName}
                  onChange={(e) => setPtName(e.target.value)}
                  className="h-11 px-3 rounded-lg border border-slate-300 font-mono font-bold text-sm"
                />
                <select
                  value={ptType}
                  onChange={(e) => setPtType(e.target.value as PointType)}
                  className="h-11 px-2.5 rounded-lg border border-slate-300 font-bold text-sm"
                >
                  <option value="stakeout">測設点</option>
                  <option value="control">基準点</option>
                  <option value="measured">観測点</option>
                </select>
                <input
                  type="number"
                  step="0.0001"
                  required
                  placeholder="X (北 m)"
                  value={ptX}
                  onChange={(e) => setPtX(e.target.value)}
                  className="h-11 px-3 rounded-lg border border-slate-300 font-mono tabular-nums text-sm"
                />
                <input
                  type="number"
                  step="0.0001"
                  required
                  placeholder="Y (東 m)"
                  value={ptY}
                  onChange={(e) => setPtY(e.target.value)}
                  className="h-11 px-3 rounded-lg border border-slate-300 font-mono tabular-nums text-sm"
                />
                <input
                  type="number"
                  step="0.001"
                  placeholder="Z (標高 m)"
                  value={ptZ}
                  onChange={(e) => setPtZ(e.target.value)}
                  className="h-11 px-3 rounded-lg border border-slate-300 font-mono tabular-nums text-sm"
                />
                <input
                  type="text"
                  placeholder="コード"
                  value={ptCode}
                  onChange={(e) => setPtCode(e.target.value)}
                  className="h-11 px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="min-h-[46px] rounded-lg border border-slate-300 font-bold text-sm"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="min-h-[46px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold text-sm"
                >
                  登録
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal: データ入出力設定 (統合) */}
      {modal === 'settings' && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-xl bg-white shadow-2xl overflow-hidden border border-slate-200 pb-safe max-h-[90vh] flex flex-col">
            <div className="bg-slate-50 border-b border-slate-200 text-slate-900 px-4 py-3 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-[#CA8A04]" />
                <span className="text-sm font-bold">データ入出力設定</span>
              </div>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ExchangeSettingsContent
              jobName={job.name}
              importSettings={importSettings}
              onUpdateImportSettings={onUpdateImportSettings}
              exportSettings={exportSettings}
              onUpdateExportSettings={updateExportSettings}
              cadSettings={cadSettings}
              onUpdateCadSettings={updateCadSettings}
              activeTab={settingsTab}
              onChangeTab={setSettingsTab}
              gisLayerCount={gisLayerCount}
              onOpenGisSettings={
                onOpenSettingsGis
                  ? () => {
                      setModal(null);
                      onOpenSettingsGis();
                    }
                  : undefined
              }
              showGisTab={Boolean(onOpenSettingsGis)}
              onClose={() => setModal(null)}
              closeLabel="閉じる"
              onSavedDirChange={setSavedDirInfo}
            />
          </div>
        </div>
      )}
    </div>
  );
};
