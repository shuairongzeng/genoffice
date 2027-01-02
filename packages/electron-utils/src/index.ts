export {
  buildContextMenuItems,
  contextMenuLabels,
  installContextMenu,
  setContextMenuInterceptor,
  VIEW_IMAGE_CHANNEL,
  type ContextMenuInterceptor,
  type ContextMenuItem,
  type ContextMenuLabels,
} from './context-menu'
export {
  decodeDataUrl,
  isSavableImageUrl,
  saveImageFromUrl,
  suggestImageFileName,
  type SaveImageResult,
} from './save-image'
export {
  aboutMenuItem,
  appMenuLabels,
  appMenuTemplate,
  checkUpdatesMenuItem,
  editMenuTemplate,
  helpMenuTemplate,
  setSettingsInvoker,
  setUpdateCheckInvoker,
  settingsMenuItem,
  settingsMenuTemplate,
  toggleDevToolsItem,
  viewMenuTemplate,
  windowMenuTemplate,
  type AppMenuLabels,
  type ViewMenuOptions,
} from './app-menu'
export { GITHUB_REPO_URL } from './github-menu'
export {
  AUTHOR_NAME_KEY,
  AUTHOR_NAME_MAX,
  configuredAuthorName,
  readAuthorNameSetting,
  resolveAuthorName,
  sanitizeAuthorName,
  systemAuthorName,
} from './author-name'
export {
  saveAsSuggestion,
  showOpenDialogWithMemory,
  showSaveDialogWithMemory,
} from './dialog-memory'
export {
  DEFAULT_SAVE_DIR_KEY,
  configuredDefaultSaveDir,
  isUsableSaveDir,
  mkdirDirs,
  readDefaultSaveDirSetting,
  resolveDefaultSaveDir,
  type PathProvider,
} from './default-save-dir'
export { installNavigationGuard } from './navigation-guard'
export {
  DROP_OPEN_CHANNEL,
  droppableFilePaths,
  installDropOpenBridge,
  KNOWN_UNSUPPORTED_DOC_RE,
  OPENABLE_DOC_RE,
  partitionDropPayload,
  USER_FILE_PATHS_SEEN_CHANNEL,
  seenFilePaths,
} from './drop-open'
export { safeExternalUrl, type SafeExternalUrlOptions } from './safe-external-url'
export {
  fetchWithSsrfGuard,
  isBlockedAddress,
  isFakeIpDnsArtifact,
  isSafeRemoteUrl,
  type FetchWithSsrfGuardOptions,
} from './safe-remote-url'
export {
  MAX_REMOTE_IMAGE_BYTES,
  ResponseTooLargeError,
  fetchRemoteImage,
  readBodyCapped,
  remoteImageHeaders,
} from './remote-image'
export { GENERATED_IMAGE_DIR, readGeneratedImage, storeGeneratedImage } from './generated-images'
export {
  GENERATED_IMAGE_FILE_RE,
  GENERATED_IMAGE_URL_PREFIX,
  generatedImageDisplayUrl,
} from './generated-image-url'
export {
  buildPrintableHtml,
  printHtmlToPdf,
  sanitizePrintableBody,
  type PrintableHtml,
  type PrintWindow,
} from './print-html-pdf'
export { isHeadlessMode, setHeadlessMode } from './headless-mode'
export {
  HEADLESS_EXIT,
  HEADLESS_EXPORT_FLAG,
  HEADLESS_SUPPORTED_EXTENSIONS,
  HEADLESS_TARGETS,
  formatHeadlessEnvelope,
  headlessExitCode,
  headlessModuleFor,
  headlessSummary,
  parseHeadlessExportArgv,
  type HeadlessArgvParse,
  type HeadlessExitCode,
  type HeadlessExportFormat,
  type HeadlessExportModule,
  type HeadlessExportOutcome,
  type HeadlessExportRequest,
  type HeadlessExportTarget,
} from './headless-export'
export {
  MEDIA_SCHEME,
  MEDIA_SCHEME_PRIVILEGE,
  RENDERER_SCHEME,
  DOCX_MEDIA_SCHEME_PRIVILEGE,
  SLIDE_MEDIA_SCHEME_PRIVILEGE,
  RENDERER_SCHEME_PRIVILEGE,
  rendererUrl,
  resolveGeneratedImageFile,
  resolveRendererFile,
  type RendererHost,
} from './renderer-scheme'
export { installRendererProtocol, registerRendererScheme } from './renderer-protocol'
export {
  decryptOoxml,
  encryptOoxml,
  isCfbFile,
  isEncryptedOoxml,
  OoxmlDecryptError,
  type OoxmlDecryptFailReason,
} from './ooxml-encryption'
export {
  EXCLUDED_FOLDERS_KEY,
  isUnderExcludedFolder,
  normalizeExcludedFolders,
  readExcludedFolders,
} from './excluded-folders'
export {
  MAX_REMOTE_TABLE_BYTES,
  MAX_REMOTE_TABLE_CELL_CHARS,
  MAX_REMOTE_TABLE_COLUMNS,
  MAX_REMOTE_TABLE_ROWS,
  detectDelimiter,
  fetchRemoteTable,
  parseDelimitedRow,
  parseDelimitedTable,
  parseHtmlTable,
  type RemoteTable,
  type RemoteTableSource,
} from './remote-table'
export {
  atomicCopyFile,
  atomicWriteFile,
  atomicWriteVia,
  restrictFileToOwner,
  writeJsonAtomic,
} from './atomic-write'
export {
  createPathGrants,
  isBesideDocument,
  sharedPathGrants,
  type PathGrants,
} from './path-grants'
export { primeJsonCache, readJsonCached, type CachedJson } from './cached-json'
export {
  decodeChunks,
  decodeChunksUtf8,
  decodeCommandOutput,
  decodeUtf8,
  windowsOemCodePage,
  type DecodeCommandOptions,
} from './console-output'
export {
  PRINT_READY_SCRIPT,
  printHtmlDocument,
  type PrintDialogOutcome,
  type PrintDialogWindow,
  type PrintDocumentOptions,
} from './print-window'
export { abortOnDestroyed, type DestroyableSender } from './abort-on-destroyed'
export { recoveryCopyDiskNewer } from './recovery-copy'
export {
  LEGACY_IMPORT_KINDS,
  LEGACY_IMPORT_SKIP_KEY,
  readLegacyImportPrompt,
  readLegacyImportSkip,
  writeLegacyImportPrompt,
  writeLegacyImportSkip,
  type LegacyImportKind,
} from './legacy-import-prefs'
export {
  PDF_DEFAULT_ZOOM_KEY,
  PDF_DEFAULT_ZOOMS,
  readPdfDefaultZoom,
  sanitizePdfDefaultZoom,
  writePdfDefaultZoom,
  type PdfDefaultZoom,
} from './pdf-zoom-prefs'
export {
  tileRects,
  tileWindows,
  TILE_MIN_ROW_HEIGHT,
  type TileRect,
  type TileWindow,
} from './window-tiles'
export {
  LIVE_LINK_ERROR_CODES,
  LIVE_LINK_EXCEL_MAX_ROW,
  LIVE_LINK_HOST_KINDS,
  LIVE_LINK_MAX_CELLS,
  LIVE_LINK_MAX_CELL_CHARS,
  LIVE_LINK_MAX_CHART_ID_CHARS,
  LIVE_LINK_MAX_COLS,
  LIVE_LINK_MAX_ERROR_MESSAGE_CHARS,
  LIVE_LINK_MAX_FILE_BYTES,
  LIVE_LINK_MAX_ID_CHARS,
  LIVE_LINK_MAX_LABEL_CHARS,
  LIVE_LINK_MAX_LINKS_PER_DOC,
  LIVE_LINK_MAX_PATH_CHARS,
  LIVE_LINK_MAX_ROWS,
  LIVE_LINK_MAX_SHEET_NAME_CHARS,
  LIVE_LINK_SCHEMA_VERSION,
  LIVE_LINK_STATUSES,
  LIVE_LINK_SUPPORTED_EXTENSIONS,
  LIVE_LINK_TARGET_TYPES,
  canonicalizeSnapshotRows,
  formatLiveLinkColumnLabel,
  hasLiveLinkPathTraversal,
  isLiveLinkHostKind,
  isLiveLinkStatus,
  isLiveLinkTargetType,
  isSupportedXlsxPath,
  isValidChartId,
  isValidIsoTimestamp,
  isValidSha256Hex,
  parseA1CellRef,
  summarizeLiveLinkStates,
  validateLiveLinkEntry,
  validateLiveLinkManifest,
  validateLiveLinkRange,
  type LiveLinkCellRange,
  type LiveLinkEntry,
  type LiveLinkErrorCode,
  type LiveLinkHostKind,
  type LiveLinkManifest,
  type LiveLinkStatus,
  type LiveLinkSummary,
  type LiveLinkTargetType,
  type LiveLinkValidationResult,
} from './live-link-manifest'
