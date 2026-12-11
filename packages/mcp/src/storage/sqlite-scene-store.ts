import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { SceneGraph } from '@pascal-app/core/clone-scene-graph'
import { z } from 'zod'
import { generateSlug, isValidSlug, sanitizeSlug } from './slug'
import { openSqliteDatabase, type SqliteDatabase } from './sqlite-driver'
import {
  type ProjectCreateOptions,
  type ProjectStatus,
  SceneBaselineLockedError,
  type SceneDeleteResult,
  type SceneEvent,
  type SceneEventAppendOptions,
  type SceneEventListOptions,
  SceneInvalidError,
  type SceneListOptions,
  type SceneMeta,
  type SceneMutateOptions,
  SceneNotFoundError,
  type SceneSaveOptions,
  type SceneStore,
  SceneTooLargeError,
  SceneVersionConflictError,
  type SceneVersionInfo,
  type SceneWithGraph,
  type VariantMeta,
  type VariantSource,
  type VariantStore,
} from './types'
import {
  applyDelta,
  diffGraphs,
  emptyDelta,
  type LooseGraph,
  type VariantConflict,
  type VariantDelta,
} from './variant-delta'

const MAX_STORED_CONFLICTS = 200
const BASELINE_LOCKED_MESSAGE =
  'This is the locked as-is house. Changes belong in a variant; to change the as-is house itself, the write must say it is an as-is update.'

interface VariantRow {
  scene_id: string
  baseline_id: string
  delta_json: string
  baseline_version: number
  conflicts_json: string
  created_at: string
  updated_at: string
}

type StoredConflict = VariantConflict & { at: string; baselineVersion: number }

const DEFAULT_MAX_SCENE_BYTES = 10 * 1024 * 1024
const DEFAULT_LIST_LIMIT = 100
const MAX_NAME_LENGTH = 200
const MIN_NAME_LENGTH = 1

export interface SqliteSceneStoreOptions {
  /** Exact SQLite database file path. If omitted, resolved from env. */
  databasePath?: string
  /** Optional env override for default path and size-limit resolution. */
  env?: NodeJS.ProcessEnv
  /** Maximum UTF-8 byte length of graph JSON. Defaults to 10 MB. */
  maxSceneBytes?: number
}

interface SceneRow {
  id: string
  name: string
  project_id: string | null
  owner_id: string | null
  thumbnail_url: string | null
  version: number
  created_at: string
  updated_at: string
  size_bytes: number
  node_count: number
  graph_json: string
}

interface SceneEventRow {
  event_id: number
  scene_id: string
  version: number
  kind: string
  created_at: string
  graph_json: string
}

interface ProjectPlaceholder {
  id: string
  name: string
  ownerId: string | null
  thumbnailUrl: string | null
  createdAt: string
  updatedAt: string
}

// `z.object()` strips keys it doesn't name, so every field that must survive a
// save→load round trip has to be listed here. Values stay `unknown` rather than
// being validated against `SceneMaterial`/`Collection`: nothing validates on the
// way in, and `parseGraph` throws, so a strict shape here would let one odd
// stored value make a saved scene permanently unloadable. Validation belongs on
// the write path, where the caller can still react to it.
const GraphSchema = z.object({
  nodes: z.record(z.string(), z.unknown()),
  rootNodeIds: z.array(z.string()),
  collections: z.record(z.string(), z.unknown()).optional(),
  materials: z.record(z.string(), z.unknown()).optional(),
  installedPlugins: z.array(z.string()).optional(),
})

/**
 * Resolves Pascal's local SQLite database path.
 *
 * Precedence:
 * 1. `PASCAL_DB_PATH`
 * 2. `PASCAL_DATA_DIR/pascal.db`
 * 3. On Windows: `%APPDATA%/Pascal/data/pascal.db`
 * 4. `$XDG_DATA_HOME/pascal/data/pascal.db`
 * 5. `$HOME/.pascal/data/pascal.db`
 */
export function resolveDefaultDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PASCAL_DB_PATH && env.PASCAL_DB_PATH.length > 0) {
    return env.PASCAL_DB_PATH
  }
  if (env.PASCAL_DATA_DIR && env.PASCAL_DATA_DIR.length > 0) {
    return path.join(env.PASCAL_DATA_DIR, 'pascal.db')
  }
  if (process.platform === 'win32') {
    const appData = env.APPDATA
    if (appData && appData.length > 0) {
      return path.join(appData, 'Pascal', 'data', 'pascal.db')
    }
    return path.join(os.homedir(), '.pascal', 'data', 'pascal.db')
  }
  const xdg = env.XDG_DATA_HOME
  if (xdg && xdg.length > 0) {
    return path.join(xdg, 'pascal', 'data', 'pascal.db')
  }
  return path.join(os.homedir(), '.pascal', 'data', 'pascal.db')
}

function resolveMaxSceneBytes(
  env: NodeJS.ProcessEnv | undefined,
  explicit: number | undefined,
): number {
  if (explicit !== undefined) {
    if (!Number.isInteger(explicit) || explicit <= 0) {
      throw new SceneInvalidError('maxSceneBytes must be a positive integer')
    }
    return explicit
  }

  const raw = env?.PASCAL_MAX_SCENE_BYTES
  if (raw === undefined || raw === '') return DEFAULT_MAX_SCENE_BYTES
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new SceneInvalidError('PASCAL_MAX_SCENE_BYTES must be a positive integer')
  }
  return parsed
}

function rowToMeta(row: SceneRow): SceneMeta {
  const editorUrl = editorUrlForScene(row.id)
  return {
    id: row.id,
    name: row.name,
    projectId: row.project_id,
    ownerId: row.owner_id,
    thumbnailUrl: row.thumbnail_url,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sizeBytes: row.size_bytes,
    nodeCount: row.node_count,
    editorUrl,
    url: editorUrl,
    published: true,
    graphHash: hashGraphJson(row.graph_json),
  }
}

function editorUrlForScene(id: string): string {
  const origin = process.env.PASCAL_EDITOR_ORIGIN?.replace(/\/$/, '')
  return origin ? `${origin}/scene/${encodeURIComponent(id)}` : `/editor/${id}`
}

function hashGraphJson(graphJson: string): string {
  return createHash('sha256').update(graphJson).digest('hex')
}

function rowToProjectStatus(row: SceneRow): ProjectStatus {
  const editorUrl = editorUrlForScene(row.id)
  return {
    id: row.id,
    projectId: row.project_id ?? row.id,
    name: row.name,
    editorUrl,
    url: editorUrl,
    ownerId: row.owner_id,
    thumbnailUrl: row.thumbnail_url,
    publishedVersion: row.version,
    latestVersion: row.version,
    draftVersion: null,
    browserVisibleVersion: row.version,
    version: row.version,
    isEmpty: row.node_count === 0,
    sizeBytes: row.size_bytes,
    nodeCount: row.node_count,
    graphHash: hashGraphJson(row.graph_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function placeholderToProjectStatus(project: ProjectPlaceholder): ProjectStatus {
  const editorUrl = editorUrlForScene(project.id)
  return {
    id: project.id,
    projectId: project.id,
    name: project.name,
    editorUrl,
    url: editorUrl,
    ownerId: project.ownerId,
    thumbnailUrl: project.thumbnailUrl,
    publishedVersion: null,
    latestVersion: null,
    draftVersion: null,
    browserVisibleVersion: null,
    version: 0,
    isEmpty: true,
    sizeBytes: 0,
    nodeCount: 0,
    graphHash: null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }
}

function assertValidName(name: string): void {
  if (typeof name !== 'string') {
    throw new SceneInvalidError('Scene name must be a string')
  }
  const trimmed = name.trim()
  if (trimmed.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH) {
    throw new SceneInvalidError(
      `Scene name must be ${MIN_NAME_LENGTH}-${MAX_NAME_LENGTH} characters (got ${name.length})`,
    )
  }
}

function serializeGraph(graph: SceneGraph): string {
  return JSON.stringify(graph)
}

function parseGraph(raw: string, context: string): SceneGraph {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new SceneInvalidError(
      `Failed to parse scene graph for ${context}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }

  const result = GraphSchema.safeParse(parsed)
  if (!result.success) {
    throw new SceneInvalidError(`Scene graph for ${context} has invalid shape: ${result.error}`)
  }

  const graph = result.data
  for (const [nodeId, node] of Object.entries(graph.nodes)) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new SceneInvalidError(`Scene graph for ${context} has non-object node at "${nodeId}"`)
    }
    const typeField = (node as { type?: unknown }).type
    if (typeof typeField !== 'string' || typeField.length === 0) {
      throw new SceneInvalidError(
        `Scene graph for ${context} has node "${nodeId}" missing a string "type"`,
      )
    }
  }

  return graph as SceneGraph
}

function asSceneRow(value: unknown): SceneRow | null {
  if (!value || typeof value !== 'object') return null
  return value as SceneRow
}

function rowToSceneEvent(row: SceneEventRow): SceneEvent {
  return {
    eventId: Number(row.event_id),
    sceneId: row.scene_id,
    version: Number(row.version),
    kind: row.kind,
    createdAt: row.created_at,
    graph: parseGraph(row.graph_json, `${row.scene_id}@${row.version}`),
  }
}

/**
 * SQLite-backed implementation of `SceneStore`.
 *
 * Uses one local database file, WAL mode, and transaction-scoped version checks
 * so a local editor and MCP process can safely share scenes on one machine.
 */
export class SqliteSceneStore implements SceneStore {
  readonly backend = 'sqlite' as const

  readonly databasePath: string

  private readonly maxSceneBytes: number
  private readonly projectPlaceholders = new Map<string, ProjectPlaceholder>()
  private db: SqliteDatabase | null = null
  private dbPromise: Promise<SqliteDatabase> | null = null

  constructor(opts: SqliteSceneStoreOptions = {}) {
    const env = opts.env ?? process.env
    this.databasePath = path.resolve(
      /* turbopackIgnore: true */ opts.databasePath ?? resolveDefaultDatabasePath(env),
    )
    this.maxSceneBytes = resolveMaxSceneBytes(env, opts.maxSceneBytes)
  }

  async createProject(opts: ProjectCreateOptions): Promise<ProjectStatus> {
    const db = await this.database()
    assertValidName(opts.name)
    const id = opts.id ? sanitizeSlug(opts.id) : this.generateUniqueId(db)
    if (!isValidSlug(id)) {
      throw new SceneInvalidError(`Invalid project id after sanitization: "${id}"`)
    }
    if (this.getRow(db, id)) {
      throw new SceneInvalidError(`Project with id "${id}" already exists`)
    }
    const now = new Date().toISOString()
    const project: ProjectPlaceholder = {
      id,
      name: opts.name,
      ownerId: opts.ownerId ?? null,
      thumbnailUrl: null,
      createdAt: now,
      updatedAt: now,
    }
    this.projectPlaceholders.set(id, project)
    return placeholderToProjectStatus(project)
  }

  async getProjectStatus(id: string): Promise<ProjectStatus | null> {
    const db = await this.database()
    const safeId = sanitizeSlug(id)
    const row = this.getRow(db, safeId)
    if (row) return rowToProjectStatus(row)
    const placeholder = this.projectPlaceholders.get(safeId)
    return placeholder ? placeholderToProjectStatus(placeholder) : null
  }

  async save(opts: SceneSaveOptions): Promise<SceneMeta> {
    return this.withWriteTransaction((db) => this.saveInTransaction(db, opts))
  }

  private saveInTransaction(db: SqliteDatabase, opts: SceneSaveOptions): SceneMeta {
    {
      assertValidName(opts.name)
      if (!opts.graph || typeof opts.graph !== 'object') {
        throw new SceneInvalidError('graph is required')
      }

      const providedId = opts.id
      const id = providedId ? sanitizeSlug(providedId) : this.generateUniqueId(db)
      if (!isValidSlug(id)) {
        throw new SceneInvalidError(`Invalid scene id after sanitization: "${id}"`)
      }

      const existing = this.getRow(db, id)
      const placeholder = this.projectPlaceholders.get(id)

      if (existing && providedId !== undefined && opts.expectedVersion === undefined) {
        throw new SceneInvalidError(
          `Scene with id "${id}" already exists. Pass a different id or provide expectedVersion to overwrite.`,
        )
      }

      if (existing && !opts.asIsUpdate && this.lockedIn(db, id)) {
        throw new SceneBaselineLockedError(BASELINE_LOCKED_MESSAGE)
      }

      if (opts.expectedVersion !== undefined) {
        const currentVersion = existing?.version ?? 0
        if (currentVersion !== opts.expectedVersion) {
          throw new SceneVersionConflictError(
            `Scene "${id}" version mismatch: expected ${opts.expectedVersion}, got ${currentVersion}`,
          )
        }
      }

      const graphJson = serializeGraph(opts.graph)
      const sizeBytes = Buffer.byteLength(graphJson, 'utf8')
      if (sizeBytes > this.maxSceneBytes) {
        throw new SceneTooLargeError(
          `Scene "${id}" is ${sizeBytes} bytes, exceeds cap of ${this.maxSceneBytes} bytes`,
        )
      }

      const now = new Date().toISOString()
      const version = (existing?.version ?? 0) + 1
      const createdAt = existing?.created_at ?? placeholder?.createdAt ?? now
      const nodeCount = Object.keys(opts.graph.nodes ?? {}).length
      const projectId = opts.projectId ?? existing?.project_id ?? (placeholder ? id : null)
      const ownerId = opts.ownerId ?? existing?.owner_id ?? placeholder?.ownerId ?? null
      const thumbnailUrl =
        opts.thumbnailUrl ?? existing?.thumbnail_url ?? placeholder?.thumbnailUrl ?? null

      if (existing) {
        db.query(
          `UPDATE scenes
             SET name = ?,
                 project_id = ?,
                 owner_id = ?,
                 thumbnail_url = ?,
                 version = ?,
                 updated_at = ?,
                 size_bytes = ?,
                 node_count = ?,
                 graph_json = ?
           WHERE id = ?`,
        ).run(
          opts.name,
          projectId,
          ownerId,
          thumbnailUrl,
          version,
          now,
          sizeBytes,
          nodeCount,
          graphJson,
          id,
        )
      } else {
        db.query(
          `INSERT INTO scenes (
             id, name, project_id, owner_id, thumbnail_url, version,
             created_at, updated_at, size_bytes, node_count, graph_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          opts.name,
          projectId,
          ownerId,
          thumbnailUrl,
          version,
          createdAt,
          now,
          sizeBytes,
          nodeCount,
          graphJson,
        )
      }

      db.query(
        `INSERT INTO scene_revisions (
           scene_id, version, graph_json, author_kind, author_id, created_at, label
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        version,
        graphJson,
        opts.authorKind ?? 'mcp',
        ownerId,
        now,
        opts.label ?? opts.operation ?? null,
      )

      this.projectPlaceholders.delete(id)

      const variant = this.variantRow(db, id)
      if (variant) {
        this.recordVariantDelta(db, variant, opts.graph as unknown as LooseGraph, now)
      } else if (existing) {
        this.rebaseVariants(db, id, opts.graph as unknown as LooseGraph, version, now)
      }

      return {
        ...(variant ? { variantOf: variant.baseline_id } : {}),
        ...(this.lockedIn(db, id) ? { locked: true } : {}),
        id,
        name: opts.name,
        projectId,
        ownerId,
        thumbnailUrl,
        version,
        createdAt,
        updatedAt: now,
        sizeBytes,
        nodeCount,
        editorUrl: editorUrlForScene(id),
        url: editorUrlForScene(id),
        published: true,
        graphHash: hashGraphJson(graphJson),
      }
    }
  }

  async load(id: string): Promise<SceneWithGraph | null> {
    const db = await this.database()
    const row = this.getRow(db, sanitizeSlug(id))
    if (!row) return null
    return {
      ...this.meta(db, row),
      graph: parseGraph(row.graph_json, row.id),
    }
  }

  async list(opts: SceneListOptions = {}): Promise<SceneMeta[]> {
    const clauses: string[] = []
    const bindings: Array<string | number> = []

    if (opts.projectId !== undefined) {
      clauses.push('project_id = ?')
      bindings.push(opts.projectId)
    }
    if (opts.ownerId !== undefined) {
      clauses.push('owner_id = ?')
      bindings.push(opts.ownerId)
    }

    if (!opts.includeVariants) {
      clauses.push('id NOT IN (SELECT scene_id FROM scene_variants)')
    }

    const requestedLimit = opts.limit ?? DEFAULT_LIST_LIMIT
    const limit = Number.isInteger(requestedLimit) && requestedLimit >= 0 ? requestedLimit : 0
    bindings.push(limit)

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const db = await this.database()
    const rows = db
      .query(
        `SELECT id, name, project_id, owner_id, thumbnail_url, version,
                created_at, updated_at, size_bytes, node_count, graph_json
           FROM scenes
           ${where}
          ORDER BY updated_at DESC, id ASC
          LIMIT ?`,
      )
      .all(...bindings)

    return rows.map((row) => this.meta(db, row as SceneRow))
  }

  async delete(id: string, opts: SceneMutateOptions = {}): Promise<SceneDeleteResult> {
    return this.withWriteTransaction((db) => {
      const safeId = sanitizeSlug(id)
      const existing = this.getRow(db, safeId)
      if (!existing) return { deleted: false, hidden: false }
      if (opts.expectedVersion !== undefined && existing.version !== opts.expectedVersion) {
        throw new SceneVersionConflictError(
          `Scene "${safeId}" version mismatch: expected ${opts.expectedVersion}, got ${existing.version}`,
        )
      }
      if (!opts.asIsUpdate && this.lockedIn(db, safeId)) {
        throw new SceneBaselineLockedError(BASELINE_LOCKED_MESSAGE)
      }
      db.query('DELETE FROM scenes WHERE id = ?').run(safeId)
      return { deleted: true, hidden: false }
    })
  }

  async rename(id: string, newName: string, opts: SceneMutateOptions = {}): Promise<SceneMeta> {
    return this.withWriteTransaction((db) => {
      assertValidName(newName)
      const safeId = sanitizeSlug(id)
      const existing = this.getRow(db, safeId)
      if (!existing) {
        throw new SceneNotFoundError(`Scene "${safeId}" not found`)
      }
      if (opts.expectedVersion !== undefined && existing.version !== opts.expectedVersion) {
        throw new SceneVersionConflictError(
          `Scene "${safeId}" version mismatch: expected ${opts.expectedVersion}, got ${existing.version}`,
        )
      }
      if (!opts.asIsUpdate && this.lockedIn(db, safeId)) {
        throw new SceneBaselineLockedError(BASELINE_LOCKED_MESSAGE)
      }

      const now = new Date().toISOString()
      const nextVersion = existing.version + 1
      db.query('UPDATE scenes SET name = ?, version = ?, updated_at = ? WHERE id = ?').run(
        newName,
        nextVersion,
        now,
        safeId,
      )

      db.query(
        `INSERT INTO scene_revisions (
             scene_id, version, graph_json, author_kind, author_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(safeId, nextVersion, existing.graph_json, 'mcp', existing.owner_id, now)

      return {
        ...rowToMeta(existing),
        name: newName,
        version: nextVersion,
        updatedAt: now,
      }
    })
  }

  async appendSceneEvent(opts: SceneEventAppendOptions): Promise<SceneEvent> {
    return this.withWriteTransaction((db) => {
      const safeId = sanitizeSlug(opts.sceneId)
      const existing = this.getRow(db, safeId)
      if (!existing) {
        throw new SceneNotFoundError(`Scene "${safeId}" not found`)
      }

      const graphJson = serializeGraph(opts.graph)
      const now = new Date().toISOString()
      const result = db
        .query(
          `INSERT INTO scene_events (
             scene_id, version, kind, created_at, graph_json
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(safeId, opts.version, opts.kind, now, graphJson)

      return {
        eventId: Number(result.lastInsertRowid),
        sceneId: safeId,
        version: opts.version,
        kind: opts.kind,
        createdAt: now,
        graph: opts.graph,
      }
    })
  }

  async listSceneEvents(sceneId: string, opts: SceneEventListOptions = {}): Promise<SceneEvent[]> {
    const afterEventId = Math.max(0, opts.afterEventId ?? 0)
    const requestedLimit = opts.limit ?? 100
    const limit = Number.isInteger(requestedLimit) && requestedLimit > 0 ? requestedLimit : 100
    const db = await this.database()
    const rows = db
      .query(
        `SELECT event_id, scene_id, version, kind, created_at, graph_json
           FROM scene_events
          WHERE scene_id = ?
            AND event_id > ?
          ORDER BY event_id ASC
          LIMIT ?`,
      )
      .all(sanitizeSlug(sceneId), afterEventId, limit)

    return rows.map((row) => rowToSceneEvent(row as SceneEventRow))
  }

  close(): void {
    this.db?.close()
    this.db = null
    this.dbPromise = null
  }

  private async database(): Promise<SqliteDatabase> {
    if (this.db) return this.db
    if (!this.dbPromise) {
      this.dbPromise = (async () => {
        mkdirSync(path.dirname(this.databasePath), { recursive: true })
        const db = await openSqliteDatabase(this.databasePath)
        db.exec('PRAGMA foreign_keys = ON')
        db.exec('PRAGMA journal_mode = WAL')
        db.exec('PRAGMA busy_timeout = 5000')
        this.migrate(db)
        this.db = db
        return db
      })()
    }
    return this.dbPromise
  }

  private migrate(db: SqliteDatabase): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS scenes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK (length(name) >= 1 AND length(name) <= 200),
        project_id TEXT,
        owner_id TEXT,
        thumbnail_url TEXT,
        version INTEGER NOT NULL CHECK (version >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        node_count INTEGER NOT NULL CHECK (node_count >= 0),
        graph_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS scenes_project_updated_idx
        ON scenes(project_id, updated_at DESC);

      CREATE INDEX IF NOT EXISTS scenes_owner_updated_idx
        ON scenes(owner_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS scene_revisions (
        scene_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        graph_json TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        author_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scene_id, version),
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS scene_events (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        scene_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        graph_json TEXT NOT NULL,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS scene_events_scene_event_idx
        ON scene_events(scene_id, event_id);

      CREATE TABLE IF NOT EXISTS scene_variants (
        scene_id TEXT PRIMARY KEY,
        baseline_id TEXT NOT NULL,
        delta_json TEXT NOT NULL,
        baseline_version INTEGER NOT NULL,
        conflicts_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
        FOREIGN KEY (baseline_id) REFERENCES scenes(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS scene_variants_baseline_idx
        ON scene_variants(baseline_id);

      CREATE TABLE IF NOT EXISTS scene_locks (
        scene_id TEXT PRIMARY KEY,
        locked_at TEXT NOT NULL,
        FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE
      );
    `)
    const revisionColumns = db.query('PRAGMA table_info(scene_revisions)').all() as Array<{
      name: string
    }>
    if (!revisionColumns.some((column) => column.name === 'label')) {
      db.exec('ALTER TABLE scene_revisions ADD COLUMN label TEXT')
    }
  }

  private async withWriteTransaction<T>(fn: (db: SqliteDatabase) => T | Promise<T>): Promise<T> {
    const db = await this.database()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = await fn(db)
      db.exec('COMMIT')
      return result
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore rollback errors so the original failure is preserved.
      }
      throw err
    }
  }

  private getRow(db: SqliteDatabase, id: string): SceneRow | null {
    return asSceneRow(
      db
        .query(
          `SELECT id, name, project_id, owner_id, thumbnail_url, version,
                  created_at, updated_at, size_bytes, node_count, graph_json
             FROM scenes
            WHERE id = ?`,
        )
        .get(id),
    )
  }

  // -------------------------------------------------------------------------------------------
  // Design variants, the baseline lock and version history.
  // -------------------------------------------------------------------------------------------

  private meta(db: SqliteDatabase, row: SceneRow): SceneMeta {
    const variant = this.variantRow(db, row.id)
    return {
      ...rowToMeta(row),
      ...(variant ? { variantOf: variant.baseline_id } : {}),
      ...(this.lockedIn(db, row.id) ? { locked: true } : {}),
    }
  }

  private lockedIn(db: SqliteDatabase, id: string): boolean {
    return !!db.query('SELECT 1 FROM scene_locks WHERE scene_id = ?').get(id)
  }

  private variantRow(db: SqliteDatabase, id: string): VariantRow | null {
    const row = db
      .query(
        `SELECT scene_id, baseline_id, delta_json, baseline_version, conflicts_json,
                created_at, updated_at
           FROM scene_variants WHERE scene_id = ?`,
      )
      .get(id)
    return row && typeof row === 'object' ? (row as VariantRow) : null
  }

  private variantRowsOf(db: SqliteDatabase, baselineId: string): VariantRow[] {
    return db
      .query(
        `SELECT scene_id, baseline_id, delta_json, baseline_version, conflicts_json,
                created_at, updated_at
           FROM scene_variants WHERE baseline_id = ? ORDER BY created_at ASC`,
      )
      .all(baselineId) as VariantRow[]
  }

  private variantMeta(row: VariantRow, scene: SceneRow): VariantMeta & { delta: VariantDelta } {
    const delta = JSON.parse(row.delta_json) as VariantDelta
    return {
      id: row.scene_id,
      name: scene.name,
      baselineId: row.baseline_id,
      baselineVersion: row.baseline_version,
      version: scene.version,
      createdAt: row.created_at,
      updatedAt: scene.updated_at,
      counts: {
        added: Object.keys(delta.added).length,
        changed: Object.keys(delta.changed).length,
        deleted: Object.keys(delta.deleted).length,
      },
      conflicts: JSON.parse(row.conflicts_json) as StoredConflict[],
      editorUrl: editorUrlForScene(row.scene_id),
      delta,
    }
  }

  /** A variant was saved: keep only what it changes relative to the baseline as it stands. */
  private recordVariantDelta(
    db: SqliteDatabase,
    variant: VariantRow,
    graph: LooseGraph,
    now: string,
  ): void {
    const baseline = this.getRow(db, variant.baseline_id)
    if (!baseline) return
    const base = JSON.parse(baseline.graph_json) as LooseGraph
    db.query(
      'UPDATE scene_variants SET delta_json = ?, baseline_version = ?, updated_at = ? WHERE scene_id = ?',
    ).run(JSON.stringify(diffGraphs(base, graph)), baseline.version, now, variant.scene_id)
  }

  /** The baseline was saved: bring every variant up to it, recording any clash. */
  private rebaseVariants(
    db: SqliteDatabase,
    baselineId: string,
    base: LooseGraph,
    baselineVersion: number,
    now: string,
  ): void {
    for (const variant of this.variantRowsOf(db, baselineId)) {
      const scene = this.getRow(db, variant.scene_id)
      if (!scene) continue
      const { graph, conflicts } = applyDelta(base, JSON.parse(variant.delta_json) as VariantDelta)
      const graphJson = JSON.stringify(graph)
      const every = [
        ...(JSON.parse(variant.conflicts_json) as StoredConflict[]),
        ...conflicts.map((conflict) => ({ ...conflict, at: now, baselineVersion })),
      ]
      // A dropped change survives only in its conflict record, so the cap never takes those.
      let spare = MAX_STORED_CONFLICTS
      const stored = every
        .reduceRight<StoredConflict[]>((kept, conflict) => {
          if (conflict.dropped || spare-- > 0) kept.push(conflict)
          return kept
        }, [])
        .reverse()
      db.query(
        `UPDATE scene_variants
            SET delta_json = ?, baseline_version = ?, conflicts_json = ?, updated_at = ?
          WHERE scene_id = ?`,
      ).run(
        JSON.stringify(diffGraphs(base, graph)),
        baselineVersion,
        JSON.stringify(stored),
        now,
        variant.scene_id,
      )
      if (graphJson === scene.graph_json) continue
      const version = scene.version + 1
      db.query(
        `UPDATE scenes
            SET version = ?, updated_at = ?, size_bytes = ?, node_count = ?, graph_json = ?
          WHERE id = ?`,
      ).run(
        version,
        now,
        Buffer.byteLength(graphJson, 'utf8'),
        Object.keys(graph.nodes).length,
        graphJson,
        variant.scene_id,
      )
      db.query(
        `INSERT INTO scene_revisions (
           scene_id, version, graph_json, author_kind, author_id, created_at, label
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        variant.scene_id,
        version,
        graphJson,
        'baseline-sync',
        null,
        now,
        `As-is house updated (v${baselineVersion})`,
      )
      // An editor with the variant open follows scene events, so it picks the change up live.
      db.query(
        `INSERT INTO scene_events (scene_id, version, kind, created_at, graph_json)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(variant.scene_id, version, 'baseline_sync', now, graphJson)
    }
  }

  readonly variants: VariantStore = {
    baselineOf: async (id) => {
      const db = await this.database()
      const safeId = sanitizeSlug(id)
      const variant = this.variantRow(db, safeId)
      if (variant) return variant.baseline_id
      return this.getRow(db, safeId) ? safeId : null
    },

    getVariant: async (id) => {
      const db = await this.database()
      const row = this.variantRow(db, sanitizeSlug(id))
      const scene = row ? this.getRow(db, row.scene_id) : null
      return row && scene ? this.variantMeta(row, scene) : null
    },

    listVariants: async (baselineId) => {
      const db = await this.database()
      const out: VariantMeta[] = []
      for (const row of this.variantRowsOf(db, sanitizeSlug(baselineId))) {
        const scene = this.getRow(db, row.scene_id)
        if (!scene) continue
        const { delta: _delta, ...meta } = this.variantMeta(row, scene)
        out.push(meta)
      }
      return out
    },

    createVariant: (opts) =>
      this.withWriteTransaction((db) => {
        assertValidName(opts.name)
        let baselineId = sanitizeSlug(opts.baselineId)
        let from: VariantSource = opts.from ?? { kind: 'baseline' }
        const asVariant = this.variantRow(db, baselineId)
        if (asVariant) {
          // Variants do not nest: a variant of a variant is a sibling that starts as its copy.
          if (from.kind === 'baseline') from = { kind: 'variant', id: baselineId }
          baselineId = asVariant.baseline_id
        }
        const baseline = this.getRow(db, baselineId)
        if (!baseline) throw new SceneNotFoundError(`Scene "${baselineId}" not found`)
        const wanted = opts.name.trim().toLowerCase()
        for (const row of this.variantRowsOf(db, baselineId)) {
          if (this.getRow(db, row.scene_id)?.name.trim().toLowerCase() === wanted) {
            throw new SceneInvalidError(`A variant named "${opts.name}" already exists`)
          }
        }

        const base = JSON.parse(baseline.graph_json) as LooseGraph
        let delta = emptyDelta()
        let origin = 'the as-is house'
        if (from.kind === 'version') {
          const revision = this.revisionGraph(db, baselineId, from.version)
          if (!revision) {
            throw new SceneNotFoundError(`Version ${from.version} of "${baselineId}" not found`)
          }
          delta = diffGraphs(base, JSON.parse(revision) as LooseGraph)
          origin = `version ${from.version}`
        } else if (from.kind === 'variant') {
          const source = this.variantRow(db, sanitizeSlug(from.id))
          if (!source || source.baseline_id !== baselineId) {
            throw new SceneNotFoundError(`Variant "${from.id}" not found in this project`)
          }
          delta = JSON.parse(source.delta_json) as VariantDelta
          origin = `variant "${this.getRow(db, source.scene_id)?.name ?? from.id}"`
        }
        const { graph } = applyDelta(base, delta)
        const graphJson = JSON.stringify(graph)
        const id = this.generateUniqueId(db)
        const now = new Date().toISOString()
        const ownerId = opts.ownerId ?? baseline.owner_id
        db.query(
          `INSERT INTO scenes (
             id, name, project_id, owner_id, thumbnail_url, version,
             created_at, updated_at, size_bytes, node_count, graph_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          opts.name,
          baseline.project_id ?? baseline.id,
          ownerId,
          null,
          1,
          now,
          now,
          Buffer.byteLength(graphJson, 'utf8'),
          Object.keys(graph.nodes).length,
          graphJson,
        )
        db.query(
          `INSERT INTO scene_revisions (
             scene_id, version, graph_json, author_kind, author_id, created_at, label
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, 1, graphJson, 'variant', ownerId, now, `Variant created from ${origin}`)
        db.query(
          `INSERT INTO scene_variants (
             scene_id, baseline_id, delta_json, baseline_version, conflicts_json,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, '[]', ?, ?)`,
        ).run(id, baselineId, JSON.stringify(diffGraphs(base, graph)), baseline.version, now, now)
        const row = this.variantRow(db, id) as VariantRow
        const { delta: _delta, ...meta } = this.variantMeta(row, this.getRow(db, id) as SceneRow)
        return meta
      }),

    mergeVariantIntoBaseline: (variantId) =>
      this.withWriteTransaction((db) => {
        const variant = this.variantRow(db, sanitizeSlug(variantId))
        const scene = variant ? this.getRow(db, variant.scene_id) : null
        const baseline = variant ? this.getRow(db, variant.baseline_id) : null
        if (!variant || !scene || !baseline) {
          throw new SceneNotFoundError(`Variant "${variantId}" not found`)
        }
        return this.saveInTransaction(db, {
          id: baseline.id,
          name: baseline.name,
          graph: parseGraph(scene.graph_json, scene.id),
          expectedVersion: baseline.version,
          asIsUpdate: true,
          authorKind: 'merge',
          label: `Merged variant "${scene.name}"`,
        })
      }),

    clearConflicts: (variantId) =>
      this.withWriteTransaction((db) => {
        db.query("UPDATE scene_variants SET conflicts_json = '[]' WHERE scene_id = ?").run(
          sanitizeSlug(variantId),
        )
      }),

    isLocked: async (id) => this.lockedIn(await this.database(), sanitizeSlug(id)),

    setLocked: (id, locked) =>
      this.withWriteTransaction((db) => {
        const safeId = sanitizeSlug(id)
        if (!this.getRow(db, safeId)) throw new SceneNotFoundError(`Scene "${safeId}" not found`)
        if (this.variantRow(db, safeId)) {
          throw new SceneInvalidError('Only the as-is baseline can be locked, not a variant')
        }
        if (locked) {
          db.query('INSERT OR IGNORE INTO scene_locks (scene_id, locked_at) VALUES (?, ?)').run(
            safeId,
            new Date().toISOString(),
          )
        } else {
          db.query('DELETE FROM scene_locks WHERE scene_id = ?').run(safeId)
        }
      }),

    listVersions: async (id, opts = {}) => {
      const db = await this.database()
      const safeId = sanitizeSlug(id)
      const current = this.getRow(db, safeId)?.version ?? 0
      const limit = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? opts.limit : 50
      const rows = db
        .query(
          `SELECT version, label, author_kind, author_id, created_at,
                  length(graph_json) AS size_bytes
             FROM scene_revisions
            WHERE scene_id = ? AND version < ?
            ORDER BY version DESC
            LIMIT ?`,
        )
        .all(safeId, opts.before ?? Number.MAX_SAFE_INTEGER, limit as number) as Array<{
        version: number
        label: string | null
        author_kind: string
        author_id: string | null
        created_at: string
        size_bytes: number
      }>
      return rows.map(
        (row): SceneVersionInfo => ({
          sceneId: safeId,
          version: Number(row.version),
          name: row.label,
          createdAt: row.created_at,
          authorKind: row.author_kind,
          authorId: row.author_id,
          sizeBytes: Number(row.size_bytes),
          current: Number(row.version) === current,
        }),
      )
    },

    loadVersion: async (id, version) => {
      const db = await this.database()
      const safeId = sanitizeSlug(id)
      const row = this.getRow(db, safeId)
      const graphJson = row ? this.revisionGraph(db, safeId, version) : null
      if (!row || graphJson === null) return null
      const graph = parseGraph(graphJson, `${safeId}@${version}`)
      return {
        ...this.meta(db, row),
        version,
        sizeBytes: Buffer.byteLength(graphJson, 'utf8'),
        nodeCount: Object.keys(graph.nodes ?? {}).length,
        graphHash: hashGraphJson(graphJson),
        graph,
      }
    },

    nameVersion: (id, version, name) =>
      this.withWriteTransaction((db) => {
        assertValidName(name)
        const result = db
          .query('UPDATE scene_revisions SET label = ? WHERE scene_id = ? AND version = ?')
          .run(name, sanitizeSlug(id), version)
        if (Number(result.changes) === 0) {
          throw new SceneNotFoundError(`Version ${version} of "${id}" not found`)
        }
      }),

    restoreVersion: (id, version, opts = {}) =>
      this.withWriteTransaction((db) => {
        const safeId = sanitizeSlug(id)
        const row = this.getRow(db, safeId)
        const graphJson = row ? this.revisionGraph(db, safeId, version) : null
        if (!row || graphJson === null) {
          throw new SceneNotFoundError(`Version ${version} of "${safeId}" not found`)
        }
        return this.saveInTransaction(db, {
          id: safeId,
          name: row.name,
          graph: parseGraph(graphJson, `${safeId}@${version}`),
          expectedVersion: row.version,
          authorKind: 'restore',
          label: `Restored version ${version}`,
          ...(opts.asIsUpdate ? { asIsUpdate: true } : {}),
        })
      }),
  }

  private revisionGraph(db: SqliteDatabase, id: string, version: number): string | null {
    const row = db
      .query('SELECT graph_json FROM scene_revisions WHERE scene_id = ? AND version = ?')
      .get(id, version) as { graph_json?: string } | null
    return typeof row?.graph_json === 'string' ? row.graph_json : null
  }

  private generateUniqueId(db: SqliteDatabase): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      const id = generateSlug()
      if (!this.getRow(db, id)) return id
    }
    throw new SceneInvalidError('Failed to generate a unique scene id')
  }
}
