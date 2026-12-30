/**
 * Standalone UI string catalog for the AI Butler 2.0 drawer and triggers.
 * Kept in a dedicated module to avoid conflicting with peer branch edits in
 * `strings/*.ts` while still matching the active shell language cleanly.
 */

export interface ButlerV2Strings {
  readonly btnMemory: string
  readonly btnAutopilot: string
  readonly btnContext: string
  readonly drawerTitle: string
  readonly close: string
  readonly tabMemory: string
  readonly tabAutopilot: string
  readonly tabContext: string
  readonly searchPlaceholder: string
  readonly exportJson: string
  readonly importJson: string
  readonly filterAll: string
  readonly filterPinned: string
  readonly filterMission: string
  readonly filterChat: string
  readonly filterFact: string
  readonly queryTruncated: string
  readonly importTitle: string
  readonly chooseFile: string
  readonly importOverwrite: string
  readonly validateAndImport: string
  readonly importing: string
  readonly cancel: string
  readonly loadingMemories: string
  readonly noMemories: string
  readonly labelTitle: string
  readonly labelSummary: string
  readonly keywordsPlaceholder: string
  readonly save: string
  readonly pin: string
  readonly unpin: string
  readonly pinnedBadge: string
  readonly edit: string
  readonly del: string
  readonly confirmDelete: string
  readonly memorySaved: string
  readonly memoryDeleted: string
  readonly memoryEmptyError: string
  readonly memoryFileTooLarge: string
  readonly memoryApiUnavailable: string
  readonly autopilotEnable: string
  readonly morningBriefing: string
  readonly periodicSummary: string
  readonly disabled: string
  readonly everyMin: (min: number) => string
  readonly includeTodos: string
  readonly includeRecentDocs: string
  readonly includeMemoryStats: string
  readonly nextMorning: string
  readonly nextPeriodic: string
  readonly runNow: string
  readonly running: string
  readonly cancelEsc: string
  readonly scheduleSaved: string
  readonly recentRuns: string
  readonly noRunsYet: string
  readonly runAlreadyInProgress: string
  readonly runCancelled: string
  readonly runCancelling: string
  readonly runCompleted: string
  readonly runFailed: string
  readonly todosLabel: string
  readonly docsLabel: string
  readonly memoriesLabel: string
  readonly contextEnable: string
  readonly contextDesc: string
  readonly contextIncludeExcerpt: string
  readonly contextExcerptCap: (chars: number) => string
  readonly refreshPreview: string
  readonly refreshing: string
  readonly contextUpdated: string
  readonly livePreview: string
  readonly statusOn: string
  readonly statusOff: string
  readonly contextDisabledHint: string
  readonly contextNoTabHint: string
  readonly pathGranted: string
  readonly pathRedacted: string
  readonly secretsRedacted: (count: number) => string
  readonly staleSwitchBadge: string
  readonly kindLabel: (kind: string) => string
  readonly triggerLabel: (trigger: string) => string
  readonly statusLabel: (status: string) => string
  readonly formatDefaultBriefing: (record: {
    readonly openTodoCount: number
    readonly recentDocCount: number
    readonly memoryCount: number
    readonly briefing?: { readonly items: readonly { readonly kind: string; readonly count: number }[] } | null
  }) => string
  readonly exportDone: (count: number, bytes: number) => string
  readonly importDone: (r: {
    readonly imported: number
    readonly updated: number
    readonly skipped: number
    readonly rejected: number
    readonly total: number
  }) => string
  readonly fallbackLoadError: string
  readonly fallbackPinError: string
  readonly fallbackSaveError: string
  readonly fallbackDeleteError: string
  readonly fallbackExportError: string
  readonly fallbackImportError: string
  readonly fallbackReadFileError: string
  readonly fallbackContextLoadError: string
  readonly fallbackContextSaveError: string
}

const EN_STRINGS: ButlerV2Strings = {
  btnMemory: 'Memory',
  btnAutopilot: 'Autopilot',
  btnContext: 'Context',
  drawerTitle: 'Butler 2.0 · Memory, Autopilot & Context',
  close: 'Close',
  tabMemory: 'Memory',
  tabAutopilot: 'Autopilot',
  tabContext: 'Context',
  searchPlaceholder: 'Search memories (title, summary, keyword)...',
  exportJson: 'Export JSON',
  importJson: 'Import JSON',
  filterAll: 'All',
  filterPinned: 'Pinned',
  filterMission: 'Mission',
  filterChat: 'Chat',
  filterFact: 'Fact',
  queryTruncated: 'Search query truncated to 200 characters.',
  importTitle: 'Import Memory Backup (JSON)',
  chooseFile: 'Choose file…',
  importOverwrite: 'Overwrite existing entries with same sourceKey',
  validateAndImport: 'Validate & Import',
  importing: 'Importing…',
  cancel: 'Cancel',
  loadingMemories: 'Loading memories…',
  noMemories: 'No matching memories yet.',
  labelTitle: 'Title',
  labelSummary: 'Summary',
  keywordsPlaceholder: 'Keywords (comma separated)',
  save: 'Save',
  pin: 'Pin',
  unpin: 'Unpin',
  pinnedBadge: 'Pinned',
  edit: 'Edit',
  del: 'Delete',
  confirmDelete: 'Confirm Delete',
  memorySaved: 'Memory saved.',
  memoryDeleted: 'Memory deleted.',
  memoryEmptyError: 'Title and summary cannot be empty.',
  memoryFileTooLarge: 'Backup file exceeds the 2 MiB safety limit.',
  memoryApiUnavailable: 'Memory manager API is unavailable.',
  autopilotEnable: 'Enable Autopilot Scheduler',
  morningBriefing: 'Morning briefing',
  periodicSummary: 'Periodic summary',
  disabled: 'Disabled',
  everyMin: (min) => `Every ${min} min`,
  includeTodos: 'Include Desktop Todos',
  includeRecentDocs: 'Include Recent Documents',
  includeMemoryStats: 'Include Memory Highlights',
  nextMorning: 'Next morning',
  nextPeriodic: 'Next periodic',
  runNow: 'Run Now',
  running: 'Running…',
  cancelEsc: 'Cancel (Esc)',
  scheduleSaved: 'Schedule saved.',
  recentRuns: 'Recent Briefing Runs',
  noRunsYet: 'No briefing runs recorded yet.',
  runAlreadyInProgress: 'A briefing run is already in progress.',
  runCancelled: 'Briefing run cancelled.',
  runCancelling: 'Cancelling active briefing run…',
  runCompleted: 'Briefing generated.',
  runFailed: 'Briefing run failed.',
  todosLabel: 'Todos',
  docsLabel: 'Docs',
  memoriesLabel: 'Memories',
  contextEnable: 'Share Active Tab Context (Opt-in)',
  contextDesc:
    'When enabled, Chief Butler receives a size-capped, secret-redacted snapshot of your active editor tab. Ungranted file paths are never leaked or read from disk.',
  contextIncludeExcerpt: 'Include bounded text excerpt',
  contextExcerptCap: (chars) => `Excerpt cap (${chars} chars)`,
  refreshPreview: 'Refresh Preview',
  refreshing: 'Refreshing…',
  contextUpdated: 'Context bridge setting updated.',
  livePreview: 'Live Redacted Preview',
  statusOn: 'Enabled',
  statusOff: 'Off',
  contextDisabledHint: 'Active document context sharing is currently disabled.',
  contextNoTabHint: 'No eligible editor tab is active right now.',
  pathGranted: 'Path granted',
  pathRedacted: 'Path redacted',
  secretsRedacted: (count) => `${count} secret(s) redacted`,
  staleSwitchBadge: 'Stale tab switch detected',
  kindLabel: (kind) => (kind === 'mission' ? 'Mission' : kind === 'conversation' ? 'Chat' : 'Fact'),
  triggerLabel: (trigger) => (trigger === 'morning' ? 'Morning' : trigger === 'periodic' ? 'Periodic' : 'Manual'),
  statusLabel: (status) =>
    status === 'done'
      ? 'Done'
      : status === 'running'
        ? 'Running'
        : status === 'cancelled'
          ? 'Cancelled'
          : 'Error',
  formatDefaultBriefing: (r) => {
    const parts: string[] = []
    const items = r.briefing?.items ?? []
    const waiting = items.find((i) => i.kind === 'tasks-waiting')?.count ?? 0
    const failed = items.find((i) => i.kind === 'tasks-failed')?.count ?? 0
    const done = items.find((i) => i.kind === 'tasks-done')?.count ?? 0
    if (waiting > 0) parts.push(`${waiting} pending decision(s)`)
    if (failed > 0) parts.push(`${failed} failed task(s)`)
    if (done > 0) parts.push(`${done} completed task(s)`)
    parts.push(r.openTodoCount > 0 ? `${r.openTodoCount} open todo(s)` : 'no open todos')
    if (r.recentDocCount > 0) parts.push(`${r.recentDocCount} recent doc(s)`)
    if (r.memoryCount > 0) parts.push(`${r.memoryCount} stored memor(ies)`)
    return `Briefing ready: ${parts.join(', ')}.`
  },
  exportDone: (count, bytes) => `Exported ${count} memories (${bytes} B).`,
  importDone: (r) =>
    `Imported ${r.imported}, updated ${r.updated}, skipped ${r.skipped}, rejected ${r.rejected}. Total: ${r.total}.`,
  fallbackLoadError: 'Failed to load memories.',
  fallbackPinError: 'Failed to toggle pin.',
  fallbackSaveError: 'Failed to update memory.',
  fallbackDeleteError: 'Failed to delete memory.',
  fallbackExportError: 'Export failed.',
  fallbackImportError: 'Import failed.',
  fallbackReadFileError: 'Failed to read backup file.',
  fallbackContextLoadError: 'Failed to read context settings.',
  fallbackContextSaveError: 'Failed to save context setting.',
}

const ZH_STRINGS: ButlerV2Strings = {
  btnMemory: '记忆',
  btnAutopilot: '自动简报',
  btnContext: '上下文',
  drawerTitle: '管家 2.0 · 记忆、自动简报与上下文',
  close: '关闭',
  tabMemory: '长期记忆',
  tabAutopilot: '自动简报',
  tabContext: '当前文档',
  searchPlaceholder: '搜索记忆（标题、摘要、关键词）…',
  exportJson: '导出 JSON',
  importJson: '导入 JSON',
  filterAll: '全部',
  filterPinned: '已置顶',
  filterMission: '任务',
  filterChat: '对话',
  filterFact: '事实',
  queryTruncated: '搜索关键词已截断为最多 200 个字符。',
  importTitle: '导入记忆备份（JSON）',
  chooseFile: '选择文件…',
  importOverwrite: '覆盖相同 sourceKey 的现有记忆',
  validateAndImport: '校验并导入',
  importing: '导入中…',
  cancel: '取消',
  loadingMemories: '正在加载记忆…',
  noMemories: '暂无匹配的长期记忆。',
  labelTitle: '标题',
  labelSummary: '摘要',
  keywordsPlaceholder: '关键词（以逗号分隔）',
  save: '保存',
  pin: '置顶',
  unpin: '取消置顶',
  pinnedBadge: '已置顶',
  edit: '编辑',
  del: '删除',
  confirmDelete: '确认删除',
  memorySaved: '记忆已保存。',
  memoryDeleted: '记忆已删除。',
  memoryEmptyError: '标题和摘要不能为空。',
  memoryFileTooLarge: '备份文件超过 2 MiB 安全上限，已拒绝读取。',
  memoryApiUnavailable: '长期记忆管理接口不可用。',
  autopilotEnable: '启用自动简报调度',
  morningBriefing: '每日早报',
  periodicSummary: '周期摘要',
  disabled: '未启用',
  everyMin: (min) => `每 ${min} 分钟`,
  includeTodos: '包含桌面待办',
  includeRecentDocs: '包含最近文档',
  includeMemoryStats: '包含记忆统计',
  nextMorning: '下次早报',
  nextPeriodic: '下次摘要',
  runNow: '立即执行',
  running: '执行中…',
  cancelEsc: '取消 (Esc)',
  scheduleSaved: '调度设置已保存。',
  recentRuns: '最近简报记录',
  noRunsYet: '暂无简报运行记录。',
  runAlreadyInProgress: '已有简报任务正在执行中。',
  runCancelled: '简报任务已取消。',
  runCancelling: '正在取消当前简报任务…',
  runCompleted: '简报已生成。',
  runFailed: '简报执行失败。',
  todosLabel: '待办',
  docsLabel: '文档',
  memoriesLabel: '记忆',
  contextEnable: '共享当前标签页上下文（可选开启）',
  contextDesc:
    '开启后，总管家将获得当前活跃标签页的限长、脱敏快照。未授权文件路径绝不会泄露或从磁盘读取。',
  contextIncludeExcerpt: '包含限长正文摘录',
  contextExcerptCap: (chars) => `摘录上限（${chars} 字符）`,
  refreshPreview: '刷新预览',
  refreshing: '刷新中…',
  contextUpdated: '上下文桥接设置已更新。',
  livePreview: '实时脱敏预览',
  statusOn: '已开启',
  statusOff: '已关闭',
  contextDisabledHint: '当前文档上下文共享已关闭。',
  contextNoTabHint: '当前没有符合条件的活跃编辑标签页。',
  pathGranted: '路径已授权',
  pathRedacted: '路径已脱敏',
  secretsRedacted: (count) => `已脱敏 ${count} 处敏感信息`,
  staleSwitchBadge: '检测到回合中标签页切换',
  kindLabel: (kind) => (kind === 'mission' ? '任务' : kind === 'conversation' ? '对话' : '事实'),
  triggerLabel: (trigger) => (trigger === 'morning' ? '早报' : trigger === 'periodic' ? '周期' : '手动'),
  statusLabel: (status) =>
    status === 'done'
      ? '已完成'
      : status === 'running'
        ? '执行中'
        : status === 'cancelled'
          ? '已取消'
          : '失败',
  formatDefaultBriefing: (r) => {
    const parts: string[] = []
    const items = r.briefing?.items ?? []
    const waiting = items.find((i) => i.kind === 'tasks-waiting')?.count ?? 0
    const failed = items.find((i) => i.kind === 'tasks-failed')?.count ?? 0
    const done = items.find((i) => i.kind === 'tasks-done')?.count ?? 0
    if (waiting > 0) parts.push(`${waiting} 项待拍板`)
    if (failed > 0) parts.push(`${failed} 个失败任务`)
    if (done > 0) parts.push(`${done} 个已完成任务`)
    parts.push(r.openTodoCount > 0 ? `${r.openTodoCount} 项待办` : '暂无待办')
    if (r.recentDocCount > 0) parts.push(`${r.recentDocCount} 份近期文档`)
    if (r.memoryCount > 0) parts.push(`${r.memoryCount} 条记忆`)
    return `简报就绪：${parts.join('、')}。`
  },
  exportDone: (count, bytes) => `已导出 ${count} 条记忆（${bytes} B）。`,
  importDone: (r) =>
    `已导入 ${r.imported}，更新 ${r.updated}，跳过 ${r.skipped}，拒绝 ${r.rejected}。当前共 ${r.total} 条。`,
  fallbackLoadError: '加载长期记忆失败。',
  fallbackPinError: '切换置顶状态失败。',
  fallbackSaveError: '更新记忆失败。',
  fallbackDeleteError: '删除记忆失败。',
  fallbackExportError: '导出记忆失败。',
  fallbackImportError: '导入记忆失败。',
  fallbackReadFileError: '读取备份文件失败。',
  fallbackContextLoadError: '读取上下文设置失败。',
  fallbackContextSaveError: '保存上下文设置失败。',
}

const ZH_TW_STRINGS: ButlerV2Strings = {
  ...ZH_STRINGS,
  btnMemory: '記憶',
  btnAutopilot: '自動簡報',
  btnContext: '上下文',
  drawerTitle: '管家 2.0 · 記憶、自動簡報與上下文',
  close: '關閉',
  tabMemory: '長期記憶',
  tabAutopilot: '自動簡報',
  tabContext: '目前文件',
  searchPlaceholder: '搜尋記憶（標題、摘要、關鍵字）…',
  filterPinned: '已釘選',
  filterChat: '對話',
  filterFact: '事實',
  importTitle: '匯入記憶備份（JSON）',
  chooseFile: '選擇檔案…',
  importOverwrite: '覆蓋相同 sourceKey 的現有記憶',
  validateAndImport: '校驗並匯入',
  importing: '匯入中…',
  loadingMemories: '正在載入記憶…',
  noMemories: '暫無符合的長期記憶。',
  labelTitle: '標題',
  keywordsPlaceholder: '關鍵字（以逗號分隔）',
  save: '儲存',
  pin: '釘選',
  unpin: '取消釘選',
  pinnedBadge: '已釘選',
  edit: '編輯',
  del: '刪除',
  confirmDelete: '確認刪除',
  memorySaved: '記憶已儲存。',
  memoryDeleted: '記憶已刪除。',
  memoryFileTooLarge: '備份檔案超過 2 MiB 安全上限，已拒絕讀取。',
  autopilotEnable: '啟用自動簡報排程',
  periodicSummary: '週期摘要',
  disabled: '未啟用',
  everyMin: (min) => `每 ${min} 分鐘`,
  includeTodos: '包含桌面待辦',
  includeRecentDocs: '包含最近文件',
  includeMemoryStats: '包含記憶統計',
  runNow: '立即執行',
  running: '執行中…',
  scheduleSaved: '排程設定已儲存。',
  recentRuns: '最近簡報紀錄',
  noRunsYet: '暫無簡報執行紀錄。',
  contextEnable: '共用目前分頁上下文（可選開啟）',
  contextDesc:
    '開啟後，總管家將獲得目前活躍分頁的限長、脫敏快照。未授權檔案路徑絕不會洩漏或從磁碟讀取。',
  contextIncludeExcerpt: '包含限長內文摘錄',
  contextExcerptCap: (chars) => `摘錄上限（${chars} 字元）`,
  refreshPreview: '重新整理預覽',
  contextUpdated: '上下文橋接設定已更新。',
  livePreview: '即時脫敏預覽',
  statusOn: '已開啟',
  statusOff: '已關閉',
  contextDisabledHint: '目前文件上下文共用已關閉。',
  contextNoTabHint: '目前沒有符合條件的活躍編輯分頁。',
  pathGranted: '路徑已授權',
  pathRedacted: '路徑已脫敏',
  secretsRedacted: (count) => `已脫敏 ${count} 處敏感資訊`,
  staleSwitchBadge: '偵測到回合中分頁切換',
  kindLabel: (kind) => (kind === 'mission' ? '任務' : kind === 'conversation' ? '對話' : '事實'),
  triggerLabel: (trigger) => (trigger === 'morning' ? '早報' : trigger === 'periodic' ? '週期' : '手動'),
  statusLabel: (status) =>
    status === 'done'
      ? '已完成'
      : status === 'running'
        ? '執行中'
        : status === 'cancelled'
          ? '已取消'
          : '失敗',
  formatDefaultBriefing: (r) => {
    const parts: string[] = []
    const items = r.briefing?.items ?? []
    const waiting = items.find((i) => i.kind === 'tasks-waiting')?.count ?? 0
    const failed = items.find((i) => i.kind === 'tasks-failed')?.count ?? 0
    const done = items.find((i) => i.kind === 'tasks-done')?.count ?? 0
    if (waiting > 0) parts.push(`${waiting} 項待拍板`)
    if (failed > 0) parts.push(`${failed} 個失敗任務`)
    if (done > 0) parts.push(`${done} 個已完成任務`)
    parts.push(r.openTodoCount > 0 ? `${r.openTodoCount} 項待辦` : '暫無待辦')
    if (r.recentDocCount > 0) parts.push(`${r.recentDocCount} 份近期文件`)
    if (r.memoryCount > 0) parts.push(`${r.memoryCount} 條記憶`)
    return `簡報就緒：${parts.join('、')}。`
  },
  exportDone: (count, bytes) => `已匯出 ${count} 條記憶（${bytes} B）。`,
  importDone: (r) =>
    `已匯入 ${r.imported}，更新 ${r.updated}，略過 ${r.skipped}，拒絕 ${r.rejected}。目前共 ${r.total} 條。`,
  fallbackLoadError: '載入長期記憶失敗。',
  fallbackPinError: '切換釘選狀態失敗。',
  fallbackSaveError: '更新記憶失敗。',
  fallbackDeleteError: '刪除記憶失敗。',
  fallbackExportError: '匯出記憶失敗。',
  fallbackImportError: '匯入記憶失敗。',
  fallbackReadFileError: '讀取備份檔案失敗。',
  fallbackContextLoadError: '讀取上下文設定失敗。',
  fallbackContextSaveError: '儲存上下文設定失敗。',
}

/** Resolve Butler 2.0 UI strings for the active shell language tag. */
export function getButlerV2Strings(lang: string | undefined): ButlerV2Strings {
  if (lang === 'zh-TW') return ZH_TW_STRINGS
  if (lang?.startsWith('zh')) return ZH_STRINGS
  return EN_STRINGS
}
