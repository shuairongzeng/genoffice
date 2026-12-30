/**
 * project-store type definitions.
 * Mirrors the cloud project model, implemented on the local filesystem.
 */

// ────────────────────────────────────────────────────────────
// Tool types
// ────────────────────────────────────────────────────────────

export interface ToolActivity {
  name: string
  summary: string
  isError?: boolean
  /** Tool input (JSON-serialized; truncated by the store layer) */
  input?: string
  /** Tool output (truncated by the store layer) */
  output?: string
}

/** Attachment metadata recorded with a user message (reference only, no bytes; moving/deleting the file just breaks the link) */
export interface ChatAttachment {
  name: string
  /** Absolute local path (if any) */
  path?: string
  /** Lowercase extension, no dot */
  ext?: string
  sizeBytes?: number
}

// ────────────────────────────────────────────────────────────
// Message structures
// ────────────────────────────────────────────────────────────

/**
 * One JSONL line corresponds to one message.
 * ts: UTC ISO string
 * seq: monotonically increasing integer within a chat (maintained by the store; the renderer sorts by seq)
 * attachments: not implemented in P0, field reserved only
 */
export interface ChatMessage {
  seq: number
  ts: string
  role: 'user' | 'assistant'
  text: string
  /** File path associated with the message */
  fileRef?: string
  /** Tool activity (with truncated inputs/outputs) */
  tools?: ToolActivity[]
  /** Attachment metadata of a user message */
  attachments?: ChatAttachment[]
  /** Document selection a user message targeted */
  scope?: ChatScope
}

/** What a user message was scoped to: a caption plus an excerpt of the selected content */
export interface ChatScope {
  label: string
  text?: string
}

// ────────────────────────────────────────────────────────────
// Project & index structures
// ────────────────────────────────────────────────────────────

export interface ProjectInfo {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface ProjectData extends ProjectInfo {
  files: string[]
}

export interface ProjectIndex {
  projects: ProjectInfo[]
  /** absolute path → projectId */
  fileMap: Record<string, string>
  /**
   * Absolute path → stable chatId (registered on first resolve).
   * Once assigned, a chatId never changes with the path; renaming/moving a file
   * only updates the key here, so history follows the file.
   * Old data without this map falls back to sha256(path) derivation.
   */
  chatIdByPath?: Record<string, string>
}

export interface ChatMeta {
  chatId: string
  /** Project ID owning this chat (populated by listChats/listAllChats) */
  projectId?: string
  /** Human-readable project name (populated by listAllChats) */
  projectName?: string
  /** Last modification time of the JSONL file (UTC ISO) */
  updatedAt: string
  /** Approximate line count (estimated from file bytes, not exact) */
  approxCount: number
  /** Exact valid message count across the transcript */
  messageCount?: number
  /** Compact preview of the latest valid message */
  lastMessagePreview?: string
  /** The first thing asked in the thread, read from the file's head */
  firstQuestion?: string
  /**
   * The sidecar's title override (the library's rename verb): the honest
   * label when present, ahead of firstQuestion. The transcripts stay
   * untouched — this lives in chat-meta.json beside them.
   */
  title?: string
  /** The sidecar's pin (the library's Pin): the thread leads the list */
  pinned?: boolean
  /**
   * The document this thread follows, when chatIdByPath maps a file to it
   * (or stored on extra document threads in chat-meta.json).
   */
  docPath?: string
  /** Whether the linked docPath currently exists on disk (omitted when docPath is absent) */
  docExists?: boolean
}

/**
 * Aggregated chat summary returned across all projects for the global session manager.
 */
export interface GlobalChatMeta extends ChatMeta {
  projectId: string
  projectName: string
  messageCount: number
}

/**
 * One thread's library-side metadata, the chat-meta.json sidecar's value.
 * The transcripts own the conversation; this owns what the library layer
 * adds — a display title that outranks the first question, a pin that
 * outranks recency, and an optional document path for extra doc threads.
 */
export interface ChatThreadMeta {
  /** the rename verb's title override; absent = label by firstQuestion */
  title?: string
  /** the pin verb's mark; absent = unlisted in the pinned section */
  pinned?: boolean
  /** bound document path for extra threads started inside a document */
  docPath?: string
}

// ────────────────────────────────────────────────────────────
// Agent run records (background-task list across restarts)
// ────────────────────────────────────────────────────────────

/** lifecycle events persisted for one agent run */
export type RunEventKind = 'start' | 'finish' | 'error'

/**
 * One JSONL line of a run record. A run with a start event and no terminal
 * event (finish/error) is "interrupted": it was in flight when the process
 * went away. Hosts keep appending while a run lives; nothing resumes a run
 * from these records — they exist so the UI can show and clear what was left.
 */
export interface RunEvent {
  ts: string
  kind: RunEventKind
  /** the instruction that started the run (kind 'start') */
  instruction?: string
  /** the transcript the run belongs to, so a list row can link into it */
  chatId?: string
  /** terminal outcome (kind 'finish'): done | cancelled | discarded */
  outcome?: 'done' | 'cancelled' | 'discarded'
  /** failure text (kind 'error') */
  error?: string
}

/** folded status of one run's records */
export type RunStatus = 'done' | 'cancelled' | 'error' | 'interrupted' | 'discarded'

export interface RunSummary {
  runId: string
  /** transcript the run wrote into (absent when the host gave none) */
  chatId?: string
  instruction: string
  status: RunStatus
  startedAt: string
  endedAt?: string
  error?: string
}

// ────────────────────────────────────────────────────────────
// Extended API types (P1)
// ────────────────────────────────────────────────────────────

/**
 * Summary info returned by listProjects() (with aggregated fields)
 */
export interface ProjectSummary extends ProjectInfo {
  /** Number of files currently belonging to this project */
  fileCount: number
  /** Last active time: max of project.json updatedAt and all chat mtimes */
  lastActiveAt: string
  /** Whether this is the default project (cannot be deleted/renamed) */
  isDefault: boolean
}

/**
 * Project timeline entry: aggregates messages from all chats in a project, sorted by ts descending
 */
export interface TimelineEntry {
  /** Absolute file path (the file this chat belongs to) */
  filePath: string
  /** File name (basename) */
  fileName: string
  /** chat id */
  chatId: string
  /** Message time (UTC ISO) */
  ts: string
  /** Message sender */
  role: 'user' | 'assistant'
  /** First line of the message text (up to 120 chars) */
  preview: string
  /** Message seq within the chat */
  seq: number
}
