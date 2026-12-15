import React, {useEffect, useMemo, useState} from 'react';
import {
  FolderCog,
  FolderOpen,
  Globe,
  Layers,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CadDwgVersion,
  CadExchangeSettings,
  ExportSettings,
  ImportSettings,
  PointType,
} from '../types/survey';
import {
  DEFAULT_CAD_EXCHANGE_SETTINGS,
  normalizeCadExchangeSettings,
} from '../utils/cadExchange';
import {
  buildFinalFilename,
  clearSavedExportDirectory,
  DEFAULT_EXPORT_SETTINGS,
  getExportCapabilities,
  getSavedExportDirectoryInfo,
  normalizeExportSettings,
  pickExportDirectory,
  sanitizeFilenameSegment,
} from '../utils/exportManager';

export type ExchangeSettingsTab = 'export' | 'import' | 'cad' | 'gis';

interface ExchangeSettingsContentProps {
  jobName?: string;
  importSettings: ImportSettings;
  onUpdateImportSettings: (patch: Partial<ImportSettings>) => void;
  exportSettings?: ExportSettings;
  onUpdateExportSettings: (patch: Partial<ExportSettings>) => void;
  cadSettings?: CadExchangeSettings;
  onUpdateCadSettings: (patch: Partial<CadExchangeSettings>) => void;
  activeTab: ExchangeSettingsTab;
  onChangeTab: (tab: ExchangeSettingsTab) => void;
  gisLayerCount?: number;
  onOpenGisSettings?: () => void;
  showGisTab?: boolean;
  onClose?: () => void;
  closeLabel?: string;
  onSavedDirChange?: (info: {configured: boolean; name: string}) => void;
}

export const ExchangeSettingsContent: React.FC<ExchangeSettingsContentProps> = ({
  jobName = '現場データ',
  importSettings,
  onUpdateImportSettings,
  exportSettings: rawExportSettings,
  onUpdateExportSettings,
  cadSettings: rawCadSettings,
  onUpdateCadSettings,
  activeTab,
  onChangeTab,
  gisLayerCount = 0,
  onOpenGisSettings,
  showGisTab = true,
  onClose,
  closeLabel = '閉じる',
  onSavedDirChange,
}) => {
  const exportSettings = useMemo(
    () => normalizeExportSettings(rawExportSettings ?? DEFAULT_EXPORT_SETTINGS),
    [rawExportSettings]
  );
  const cadSettings = useMemo(
    () => normalizeCadExchangeSettings(rawCadSettings ?? DEFAULT_CAD_EXCHANGE_SETTINGS),
    [rawCadSettings]
  );

  const capabilities = useMemo(() => getExportCapabilities(), []);
  const [dirError, setDirError] = useState<string | null>(null);
  const [savedDirInfo, setSavedDirInfo] = useState<{configured: boolean; name: string}>({
    configured: false,
    name: exportSettings.directoryName || '',
  });

  useEffect(() => {
    let cancelled = false;
    void getSavedExportDirectoryInfo().then((info) => {
      if (cancelled) return;
      setSavedDirInfo(info);
      onSavedDirChange?.(info);
      if (info.configured && info.name && info.name !== exportSettings.directoryName) {
        onUpdateExportSettings({directoryName: info.name});
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePickDirectory = async () => {
    setDirError(null);
    const picked = await pickExportDirectory();
    if (picked.cancelled) return;
    if (!picked.ok) {
      setDirError(picked.error || 'フォルダを選択できませんでした');
      return;
    }
    const dirName = picked.name || '選択フォルダ';
    const nextInfo = {configured: true, name: dirName};
    setSavedDirInfo(nextInfo);
    onSavedDirChange?.(nextInfo);
    onUpdateExportSettings({mode: 'directory', directoryName: dirName});
  };

  const handleClearDirectory = async () => {
    await clearSavedExportDirectory();
    const nextInfo = {configured: false, name: ''};
    setSavedDirInfo(nextInfo);
    onSavedDirChange?.(nextInfo);
    setDirError(null);
    onUpdateExportSettings({
      directoryName: '',
      mode: exportSettings.mode === 'directory' ? 'download' : exportSettings.mode,
    });
  };

  const exampleSub =
    exportSettings.organizeByJobSubfolder && sanitizeFilenameSegment(jobName)
      ? `${sanitizeFilenameSegment(jobName)}/`
      : '';
  const exampleFile = `${exampleSub}${buildFinalFilename(
    `${jobName}.dxf`,
    exportSettings.filenamePrefix
  )}`;

  const tabCols = showGisTab && onOpenGisSettings ? 'grid-cols-4' : 'grid-cols-3';

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div
        className={`grid ${tabCols} border-b border-slate-200 bg-slate-50 shrink-0 text-[11px] sm:text-xs font-extrabold`}
      >
        <button
          type="button"
          onClick={() => onChangeTab('export')}
          className={`py-2.5 border-b-2 transition-colors flex items-center justify-center gap-1 ${
            activeTab === 'export'
              ? 'bg-white border-[#CA8A04] text-slate-950'
              : 'border-transparent text-slate-500'
          }`}
        >
          <FolderCog className="w-3.5 h-3.5 shrink-0" />
          <span>出力先</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('import')}
          className={`py-2.5 border-b-2 transition-colors flex items-center justify-center gap-1 ${
            activeTab === 'import'
              ? 'bg-white border-[#CA8A04] text-slate-950'
              : 'border-transparent text-slate-500'
          }`}
        >
          <Upload className="w-3.5 h-3.5 shrink-0" />
          <span>座標取込</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('cad')}
          className={`py-2.5 border-b-2 transition-colors flex items-center justify-center gap-1 ${
            activeTab === 'cad'
              ? 'bg-white border-[#CA8A04] text-slate-950'
              : 'border-transparent text-slate-500'
          }`}
        >
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span>CAD設定</span>
        </button>
        {showGisTab && onOpenGisSettings && (
          <button
            type="button"
            onClick={() => onChangeTab('gis')}
            className={`py-2.5 border-b-2 transition-colors flex items-center justify-center gap-1 ${
              activeTab === 'gis'
                ? 'bg-white border-[#CA8A04] text-slate-950'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>GIS{gisLayerCount > 0 ? `(${gisLayerCount})` : ''}</span>
          </button>
        )}
      </div>

      {activeTab === 'export' ? (
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <div className="space-y-2">
            <label className="block font-bold text-slate-600">出力方法の選択</label>

            <button
              type="button"
              onClick={() => onUpdateExportSettings({mode: 'directory'})}
              className={`w-full text-left p-2.5 rounded-xl border-2 transition-colors ${
                exportSettings.mode === 'directory'
                  ? 'bg-[#FEFCE8] border-[#CA8A04]'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-slate-900">指定フォルダへ直接保存</span>
                <span className="text-[10px] font-bold text-slate-600">
                  {savedDirInfo.configured
                    ? `設定済: ${savedDirInfo.name}`
                    : 'フォルダ未選択'}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                指定したフォルダ（Googleドライブ / 端末フォルダ / SDカード等）へ毎回直接書き出します
              </div>
            </button>

            {exportSettings.mode === 'directory' && (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePickDirectory()}
                    className="flex-1 min-h-[40px] px-3 rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold flex items-center justify-center gap-1.5"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>
                      {savedDirInfo.configured ? '保存フォルダを変更' : '保存フォルダを選択'}
                    </span>
                  </button>
                  {savedDirInfo.configured && (
                    <button
                      type="button"
                      onClick={() => void handleClearDirectory()}
                      className="min-h-[40px] px-3 rounded-lg bg-white hover:bg-red-50 border border-slate-300 text-red-700 font-bold flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>解除</span>
                    </button>
                  )}
                </div>
                {dirError && (
                  <div className="p-2 rounded-lg bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-900">
                    {dirError}
                  </div>
                )}
                {!capabilities.supportsDirectoryPicker && (
                  <div className="text-[11px] text-amber-700 font-bold">
                    ※ このブラウザではフォルダ選択APIが非対応のため、保存時は標準ダウンロードへ自動フォールバックします。
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => onUpdateExportSettings({mode: 'ask'})}
              className={`w-full text-left p-2.5 rounded-xl border-2 transition-colors ${
                exportSettings.mode === 'ask'
                  ? 'bg-[#FEFCE8] border-[#CA8A04]'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="font-extrabold text-slate-900">
                毎回保存場所・ファイル名を指定 (別名保存)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                出力のたびにOSの保存ダイアログを開き、保存先フォルダやファイル名を指定できます
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUpdateExportSettings({mode: 'download'})}
              className={`w-full text-left p-2.5 rounded-xl border-2 transition-colors ${
                exportSettings.mode === 'download'
                  ? 'bg-[#FEFCE8] border-[#CA8A04]'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="font-extrabold text-slate-900">
                標準ダウンロード (既定フォルダ)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                ブラウザのダウンロードフォルダ（Android版は保存ダイアログ）へ即座に保存します
              </div>
            </button>

            <button
              type="button"
              onClick={() => onUpdateExportSettings({mode: 'share'})}
              className={`w-full text-left p-2.5 rounded-xl border-2 transition-colors ${
                exportSettings.mode === 'share'
                  ? 'bg-[#FEFCE8] border-[#CA8A04]'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="font-extrabold text-slate-900">
                共有メニュー (LINE / メール / Drive等へ送信)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                端末の共有シートを開き、クラウドストレージや他アプリへ直接送ります
              </div>
            </button>
          </div>

          <div className="pt-2 border-t border-slate-200 space-y-2.5">
            <label className="flex items-center justify-between gap-2 min-h-[36px] font-bold cursor-pointer">
              <span>現場名サブフォルダを作成して出力</span>
              <input
                type="checkbox"
                checked={exportSettings.organizeByJobSubfolder}
                onChange={(e) =>
                  onUpdateExportSettings({organizeByJobSubfolder: e.target.checked})
                }
                className="w-5 h-5 accent-[#CA8A04]"
              />
            </label>

            <div>
              <label className="block font-bold text-slate-600 mb-1">
                出力ファイル名の先頭文字 (任意・日付や工事番号等)
              </label>
              <input
                type="text"
                placeholder="例: 2026_R8_"
                value={exportSettings.filenamePrefix || ''}
                onChange={(e) => onUpdateExportSettings({filenamePrefix: e.target.value})}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs"
              />
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px]">
              <span className="font-bold text-slate-500">出力ファイル例: </span>
              <span className="font-mono font-bold text-slate-900 break-all">
                {exampleFile}
              </span>
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[46px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold text-sm"
            >
              {closeLabel}
            </button>
          )}
        </div>
      ) : activeTab === 'import' ? (
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <div>
            <label className="block font-bold text-slate-600 mb-1">座標軸の並び順</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onUpdateImportSettings({coordOrder: 'XY'})}
                className={`min-h-[44px] rounded-lg border font-bold ${
                  importSettings.coordOrder === 'XY'
                    ? 'bg-[#FACC15] text-slate-950 border-[#CA8A04] font-extrabold'
                    : 'bg-slate-50 border-slate-300'
                }`}
              >
                X (北) → Y (東)
              </button>
              <button
                type="button"
                onClick={() => onUpdateImportSettings({coordOrder: 'YX'})}
                className={`min-h-[44px] rounded-lg border font-bold ${
                  importSettings.coordOrder === 'YX'
                    ? 'bg-[#FACC15] text-slate-950 border-[#CA8A04] font-extrabold'
                    : 'bg-slate-50 border-slate-300'
                }`}
              >
                Y (東) → X (北)
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between min-h-[42px] font-bold">
            <span>CSV 1行目ヘッダを強制スキップ</span>
            <input
              type="checkbox"
              checked={importSettings.skipHeader}
              onChange={(e) => onUpdateImportSettings({skipHeader: e.target.checked})}
              className="w-5 h-5 accent-[#CA8A04]"
            />
          </label>

          <label className="flex items-center justify-between min-h-[42px] font-bold">
            <span>既存点をクリアして入替</span>
            <input
              type="checkbox"
              checked={importSettings.replaceExisting}
              onChange={(e) => onUpdateImportSettings({replaceExisting: e.target.checked})}
              className="w-5 h-5 accent-[#CA8A04]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-bold text-slate-600 mb-1">取込時の点種別</label>
              <select
                value={importSettings.defaultPointType}
                onChange={(e) =>
                  onUpdateImportSettings({defaultPointType: e.target.value as PointType})
                }
                className="w-full h-11 px-2.5 rounded-lg border border-slate-300 font-bold"
              >
                <option value="control">基準点</option>
                <option value="stakeout">測設点</option>
                <option value="measured">観測点</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">座標縮尺倍率</label>
              <input
                type="number"
                step="0.0001"
                value={importSettings.scaleFactor}
                onChange={(e) =>
                  onUpdateImportSettings({
                    scaleFactor: parseFloat(e.target.value) || 1.0,
                  })
                }
                className="w-full h-11 px-2.5 rounded-lg border border-slate-300 font-mono tabular-nums font-bold"
              />
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[46px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold text-sm"
            >
              {closeLabel}
            </button>
          )}
        </div>
      ) : activeTab === 'cad' ? (
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <div>
            <label className="block font-bold text-slate-600 mb-1">
              CAD座標軸マッピング (数学XY ↔ 測量XY)
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onUpdateCadSettings({axisOrder: 'ENU_CAD'})}
                className={`min-h-[44px] px-2 rounded-lg border font-bold ${
                  cadSettings.axisOrder === 'ENU_CAD'
                    ? 'bg-[#FACC15] text-slate-950 border-[#CA8A04] font-extrabold'
                    : 'bg-slate-50 border-slate-300'
                }`}
              >
                標準CAD (CAD X=東Y / Y=北X)
              </button>
              <button
                type="button"
                onClick={() => onUpdateCadSettings({axisOrder: 'NE_SURVEY'})}
                className={`min-h-[44px] px-2 rounded-lg border font-bold ${
                  cadSettings.axisOrder === 'NE_SURVEY'
                    ? 'bg-[#FACC15] text-slate-950 border-[#CA8A04] font-extrabold'
                    : 'bg-slate-50 border-slate-300'
                }`}
              >
                そのまま (CAD X=北X / Y=東Y)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-bold text-slate-600 mb-1">DXF文字コード</label>
              <select
                value={cadSettings.dxfEncoding}
                onChange={(e) =>
                  onUpdateCadSettings({
                    dxfEncoding: e.target.value === 'sjis' ? 'sjis' : 'utf8',
                  })
                }
                className="w-full h-10 px-2 rounded-lg border border-slate-300 font-bold"
              >
                <option value="utf8">UTF-8 (AutoCAD標準)</option>
                <option value="sjis">Shift-JIS (Jw_cad互換)</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">DWG出力バージョン</label>
              <select
                value={cadSettings.dwgVersion}
                onChange={(e) =>
                  onUpdateCadSettings({
                    dwgVersion: e.target.value as CadDwgVersion,
                  })
                }
                className="w-full h-10 px-2 rounded-lg border border-slate-300 font-bold"
              >
                <option value="AC1024">AutoCAD 2010 (推奨)</option>
                <option value="AC1021">AutoCAD 2007</option>
                <option value="AC1032">AutoCAD 2018</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-bold text-slate-600 mb-1">文字高さ (m)</label>
              <input
                type="number"
                step="0.05"
                min="0.05"
                max="10"
                value={cadSettings.textHeightM}
                onChange={(e) =>
                  onUpdateCadSettings({
                    textHeightM: parseFloat(e.target.value) || 0.35,
                  })
                }
                className="w-full h-10 px-2.5 rounded-lg border border-slate-300 font-mono tabular-nums font-bold"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">点名文字認識半径 (m)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="20"
                value={cadSettings.textSnapRadiusM}
                onChange={(e) =>
                  onUpdateCadSettings({
                    textSnapRadiusM: parseFloat(e.target.value) || 1.5,
                  })
                }
                className="w-full h-10 px-2.5 rounded-lg border border-slate-300 font-mono tabular-nums font-bold"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-slate-200">
            <div className="font-bold text-slate-500">出力項目</div>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>点名ラベルを出力</span>
              <input
                type="checkbox"
                checked={cadSettings.includeLabels}
                onChange={(e) => onUpdateCadSettings({includeLabels: e.target.checked})}
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>標高Z・コード文字を出力</span>
              <input
                type="checkbox"
                checked={cadSettings.includeElevations}
                onChange={(e) => onUpdateCadSettings({includeElevations: e.target.checked})}
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>結線 (LWPOLYLINE) を出力</span>
              <input
                type="checkbox"
                checked={cadSettings.includeLines}
                onChange={(e) => onUpdateCadSettings({includeLines: e.target.checked})}
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>メモ・構造物・縦横断を出力</span>
              <input
                type="checkbox"
                checked={cadSettings.includeMemosAndStructures}
                onChange={(e) =>
                  onUpdateCadSettings({includeMemosAndStructures: e.target.checked})
                }
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-slate-200">
            <div className="font-bold text-slate-500">読込オプション</div>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>線・ポリラインを結線/頂点として取込</span>
              <input
                type="checkbox"
                checked={cadSettings.importLines}
                onChange={(e) => onUpdateCadSettings({importLines: e.target.checked})}
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>円中心を測点として抽出</span>
              <input
                type="checkbox"
                checked={cadSettings.importCircleCenters}
                onChange={(e) =>
                  onUpdateCadSettings({importCircleCenters: e.target.checked})
                }
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>近接TEXT/MTEXTを点名・Z値へ紐付け</span>
              <input
                type="checkbox"
                checked={cadSettings.associateNearbyText}
                onChange={(e) =>
                  onUpdateCadSettings({associateNearbyText: e.target.checked})
                }
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
            <label className="flex items-center justify-between min-h-[34px] font-bold">
              <span>未紐付けTEXTをCADメモへ取込</span>
              <input
                type="checkbox"
                checked={cadSettings.importMemos}
                onChange={(e) => onUpdateCadSettings({importMemos: e.target.checked})}
                className="w-4 h-4 accent-[#CA8A04]"
              />
            </label>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[46px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold text-sm"
            >
              {closeLabel}
            </button>
          )}
        </div>
      ) : (
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <div className="p-3 rounded-xl bg-[#FEFCE8] border border-amber-300 space-y-1.5">
            <div className="flex items-center gap-1.5 font-extrabold text-[#92400E]">
              <Globe className="w-4 h-4 shrink-0" />
              <span>GISデータ取込・レイヤ管理 (GeoJSON / GIS-CSV / PMTiles)</span>
            </div>
            <p className="text-[11px] text-slate-700 leading-relaxed">
              GISデータの読込、CSV座標形式（緯度経度/平面直角XY）の変換設定、レイヤ透過度・表示切替、基準点への一括登録はメインの「設定・接続」画面の「GISデータ」タブで行います。
            </p>
            {gisLayerCount > 0 && (
              <div className="text-[11px] font-bold text-slate-800 pt-0.5">
                現在この現場に <span className="font-mono">{gisLayerCount}</span> 件のGISレイヤが登録されています。
              </div>
            )}
          </div>

          {onOpenGisSettings && (
            <button
              type="button"
              onClick={onOpenGisSettings}
              className="w-full min-h-[46px] rounded-lg bg-[#FACC15] hover:bg-[#EAB308] border border-[#CA8A04] text-slate-950 font-extrabold text-sm flex items-center justify-center gap-1.5"
            >
              <Globe className="w-4 h-4" />
              <span>設定・接続 (GISデータ取込) を開く →</span>
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs"
            >
              {closeLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
