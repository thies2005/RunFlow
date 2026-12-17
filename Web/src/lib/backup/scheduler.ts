import { spawn } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { createGunzip } from 'zlib'
import { DAY_MS, RETENTION } from '@/lib/constants'
import { recordBackupSuccess, recordBackupFailure, setSchedulerRunning } from './status'
import { logger } from '@/lib/logging/logger'

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(process.cwd(), 'backups')

interface BackupConfig {
  dailyRetention: number
  weeklyRetention: number
  monthlyRetention: number
}

const BACKUP_CONFIG: BackupConfig = {
  dailyRetention: RETENTION.DAILY,
  weeklyRetention: RETENTION.WEEKLY,
  monthlyRetention: RETENTION.MONTHLY,
}

interface BackupMetadata {
  name: string
  path: string
  size: number
  createdAt: Date
  type: 'daily' | 'weekly' | 'monthly'
}

function ensureBackupDir() {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
  }
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes'
  const k = 1024
  const sizes = ['Bytes', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

function sanitizeShellArg(value: string, fieldName: string): string {
  if (!/^[a-zA-Z0-9.\-_]+$/.test(value)) {
    throw new Error(`Invalid ${fieldName}: contains disallowed characters`)
  }
  return value
}

export function isValidBackupFilename(
  filename: string,
  options?: { allowDump?: boolean }
): boolean {
  if (!filename || typeof filename !== 'string') return false
  if (filename.startsWith('.') || filename.includes('..')) return false
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) return false
  const lower = filename.toLowerCase()
  const allowedExtensions = options?.allowDump
    ? ['.sql', '.sql.gz', '.dump']
    : ['.sql', '.sql.gz']
  return allowedExtensions.some(ext => lower.endsWith(ext))
}

function parseDatabaseUrl(): { host: string; port: string; user: string; pass: string; name: string } | null {
  const dbUrl = process.env.DATABASE_URL
  if (!dbUrl) {
    logger.error('[Backup] DATABASE_URL not configured', {})
    return null
  }

  try {
    const targetUrl = dbUrl.includes('://') ? dbUrl : `postgresql://${dbUrl}`
    const parsed = new URL(targetUrl)

    return {
      host: parsed.hostname,
      port: parsed.port || '5432',
      user: decodeURIComponent(parsed.username),
      pass: decodeURIComponent(parsed.password),
      name: decodeURIComponent(parsed.pathname.slice(1)).split('?')[0]
    }
  } catch (e) {
    logger.error('[Backup] Invalid DATABASE_URL format', { error: e instanceof Error ? e.message : String(e) })
    return null
  }
}

function spawnAsync(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    // Ignore stdin and stdout to prevent buffering issues, pipe stderr for error reporting
    const child = spawn(command, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })

    let stderr = ''

    if (child.stderr) {
      child.stderr.on('data', (data) => {
        stderr += data.toString()
      })
    }

    child.on('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`Command failed with code ${code}: ${stderr}`))
      }
    })

    child.on('error', (err) => {
      reject(err)
    })
  })
}

function spawnCaptureAsync(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''

    if (child.stdout) {
      child.stdout.on('data', (data) => {
        stdout += data.toString()
      })
    }
    if (child.stderr) {
      child.stderr.on('data', (data) => {
        stderr += data.toString()
      })
    }

    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout)
      } else {
        reject(new Error(`Command failed with code ${code}: ${stderr}`))
      }
    })

    child.on('error', (err) => {
      reject(err)
    })
  })
}

const MAX_RESTORE_UNCOMPRESSED_BYTES = 500 * 1024 * 1024 // 500 MB uncompressed ceiling

/**
 * Quote-aware SQL/psql restore validator (RF-03).
 * Tracks PostgreSQL lexical state (`--` comments, nested block comments,
 * single-quoted strings with '' and E'...' escapes, double-quoted identifiers,
 * dollar-quoted strings, and `COPY ... FROM stdin;` data blocks terminated by `\.`)
 * so legitimate literals containing `\n` or `FROM PROGRAM` inside user text do not
 * false-positive while catching inline `; \! ...` and multiline `COPY ... FROM PROGRAM`.
 */
export function assertSafeSqlContent(content: string): void {
  const header = content.slice(0, 2048)
  const sqlHeaderPattern = /^(--|\/\*|CREATE|COPY|INSERT|SET|SELECT|PostgreSQL)/m
  if (!sqlHeaderPattern.test(header)) {
    throw new Error('Invalid SQL backup file header')
  }

  let lineNo = 1
  let inCopyStdin = false
  let pendingCopyStdin = false
  let atLineStart = true
  let lineBuffer = ''
  let codeStmt = ''

  type LexState =
    | { kind: 'CODE' }
    | { kind: 'LINE_COMMENT' }
    | { kind: 'BLOCK_COMMENT'; depth: number }
    | { kind: 'SINGLE_QUOTE'; escapeBackslash: boolean; buf: string }
    | { kind: 'DOUBLE_QUOTE'; buf: string }
    | { kind: 'DOLLAR_QUOTE'; tag: string }

  let state: LexState = { kind: 'CODE' }
  const len = content.length

  const checkStatement = (stmt: string, currentLine: number) => {
    const normalized = stmt.replace(/\s+/g, ' ').trim()
    if (!normalized) return

    // Reject COPY ... FROM/TO PROGRAM
    if (/\b(?:FROM|TO)\s+PROGRAM\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe COPY PROGRAM clause in backup at line ${currentLine}`)
    }

    // Reject SET standard_conforming_strings unless set to on/true/1
    const scsMatch = normalized.match(
      /^\s*SET\s+(?:(?:SESSION|LOCAL)\s+)?['"]?standard_conforming_strings['"]?\s*(?:=|TO)\s*(.+)$/i
    )
    if (scsMatch) {
      const rawVal = scsMatch[1].trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase()
      if (rawVal !== 'on' && rawVal !== 'true' && rawVal !== '1') {
        throw new Error(`Rejected unsafe standard_conforming_strings setting in backup at line ${currentLine}`)
      }
    }

    // Allow only the exact standard pg_dump search_path reset; reject all other set_config() calls
    if (/(?:\b|")set_config"?\s*\(/i.test(normalized)) {
      if (!/^\s*SELECT\s+pg_catalog\.set_config\s*\(\s*'search_path'\s*,\s*''\s*,\s*false\s*\)\s*$/i.test(normalized)) {
        throw new Error(`Rejected unsafe set_config() call in backup at line ${currentLine}`)
      }
    }

    // Reject RESET, ALTER ROLE/DATABASE, SET session_replication_role, and U& Unicode escapes
    if (/^\s*RESET\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe RESET statement in backup at line ${currentLine}`)
    }
    if (/^\s*ALTER\s+(?:ROLE|DATABASE)\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe ALTER ROLE/DATABASE statement in backup at line ${currentLine}`)
    }
    if (/^\s*SET\s+(?:(?:SESSION|LOCAL)\s+)?['"]?session_replication_role['"]?\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe SET session_replication_role statement in backup at line ${currentLine}`)
    }
    if (/(?:^|[^A-Za-z0-9_])U&/i.test(normalized)) {
      throw new Error(`Rejected unsafe Unicode escape (U&) in backup at line ${currentLine}`)
    }

    // Reject procedural, extension, trigger, rule, FDW, and superuser primitives
    if (/^\s*DO\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe DO block in backup at line ${currentLine}`)
    }
    if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe CREATE FUNCTION/PROCEDURE statement in backup at line ${currentLine}`)
    }
    if (/\bCREATE\s+EXTENSION\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe CREATE EXTENSION statement in backup at line ${currentLine}`)
    }
    if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+|EVENT\s+)?TRIGGER\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe CREATE TRIGGER statement in backup at line ${currentLine}`)
    }
    if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?RULE\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe CREATE RULE statement in backup at line ${currentLine}`)
    }
    if (/\bCREATE\s+(?:FOREIGN\s+DATA\s+WRAPPER|SERVER|FOREIGN\s+TABLE)\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe CREATE FOREIGN/SERVER statement in backup at line ${currentLine}`)
    }
    if (/\bLANGUAGE\s+['"]?C['"]?\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe C language clause in backup at line ${currentLine}`)
    }
    if (/^\s*LOAD\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe LOAD statement in backup at line ${currentLine}`)
    }
    if (/^\s*ALTER\s+SYSTEM\b/i.test(normalized)) {
      throw new Error(`Rejected unsafe ALTER SYSTEM statement in backup at line ${currentLine}`)
    }
    if (/(?:\b|")(?:pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_[A-Za-z0-9_]*|pg_file_[A-Za-z0-9_]*|lo_[A-Za-z0-9_]*|dblink[A-Za-z0-9_]*)"?\s*\(/i.test(normalized)) {
      throw new Error(`Rejected unsafe PostgreSQL filesystem/large-object/dblink function in backup at line ${currentLine}`)
    }

    // Restrict COPY to only COPY ... FROM stdin (reject COPY ... TO ... and non-stdin COPY ... FROM ...)
    if (/^\s*COPY\b/i.test(normalized)) {
      if (/\bTO\b/i.test(normalized)) {
        throw new Error(`Rejected unsafe COPY TO statement in backup at line ${currentLine}`)
      }
      if (/\bFROM\s+stdin(?:\s|$|\()/i.test(normalized)) {
        pendingCopyStdin = true
      } else {
        throw new Error(`Rejected unsafe COPY statement (only COPY ... FROM stdin is allowed) in backup at line ${currentLine}`)
      }
    }
  }

  for (let i = 0; i < len; i++) {
    const ch = content[i]

    if (inCopyStdin) {
      if (ch === '\n') {
        if (lineBuffer.replace(/\r$/, '') === '\\.') {
          inCopyStdin = false
        }
        lineBuffer = ''
        lineNo++
        atLineStart = true
      } else {
        lineBuffer += ch
      }
      continue
    }

    if (ch === '\n') {
      if (state.kind === 'LINE_COMMENT') {
        state = { kind: 'CODE' }
        codeStmt += ' '
      } else if (state.kind === 'CODE') {
        codeStmt += '\n'
      }
      if (pendingCopyStdin && state.kind === 'CODE') {
        inCopyStdin = true
        pendingCopyStdin = false
        lineBuffer = ''
      }
      lineNo++
      atLineStart = true
      continue
    }

    if (state.kind === 'LINE_COMMENT') {
      continue
    }

    if (state.kind === 'BLOCK_COMMENT') {
      if (ch === '/' && content[i + 1] === '*') {
        state.depth++
        i++
      } else if (ch === '*' && content[i + 1] === '/') {
        state.depth--
        i++
        if (state.depth === 0) {
          state = { kind: 'CODE' }
          codeStmt += ' '
        }
      }
      continue
    }

    if (state.kind === 'SINGLE_QUOTE') {
      if (state.escapeBackslash && ch === '\\') {
        i++ // skip escaped character in E'...'
        continue
      }
      if (ch === "'") {
        if (content[i + 1] === "'") {
          i++ // escaped ''
        } else {
          const preserved = state.buf === '' || /^(?:on|off|true|false|0|1|c|standard_conforming_strings|search_path)$/i.test(state.buf) ? state.buf : '_'
          state = { kind: 'CODE' }
          codeStmt += `'${preserved}'`
        }
      } else if (state.buf.length < 32) {
        state.buf += ch
      }
      continue
    }

    if (state.kind === 'DOUBLE_QUOTE') {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          i++
        } else {
          const preserved = /^(?:c|standard_conforming_strings|session_replication_role|set_config|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_[a-z0-9_]*|pg_file_[a-z0-9_]*|lo_[a-z0-9_]*|dblink[a-z0-9_]*)$/i.test(state.buf) ? state.buf : '_'
          state = { kind: 'CODE' }
          codeStmt += `"${preserved}"`
        }
      } else if (state.buf.length < 64) {
        state.buf += ch
      }
      continue
    }

    if (state.kind === 'DOLLAR_QUOTE') {
      if (ch === '$' && content.startsWith(state.tag, i)) {
        i += state.tag.length - 1
        state = { kind: 'CODE' }
        codeStmt += '$_$'
      }
      continue
    }

    // state.kind === 'CODE'
    if (ch === '-' && content[i + 1] === '-') {
      state = { kind: 'LINE_COMMENT' }
      i++
      atLineStart = false
      continue
    }

    if (ch === '/' && content[i + 1] === '*') {
      state = { kind: 'BLOCK_COMMENT', depth: 1 }
      i++
      atLineStart = false
      continue
    }

    if (ch === '\\') {
      if (atLineStart) {
        const lineEnd = content.indexOf('\n', i)
        const line = (lineEnd === -1 ? content.slice(i) : content.slice(i, lineEnd)).trimEnd()
        if (/^\\(?:un)?restrict\s+[A-Za-z0-9_-]+$/.test(line)) {
          i = lineEnd === -1 ? content.length : lineEnd
          if (lineEnd !== -1) lineNo++
          atLineStart = true
          continue
        }
      }
      throw new Error(`Rejected unsafe psql meta-command in backup at line ${lineNo}`)
    }

    if (ch === "'") {
      const prevChar = i > 0 ? content[i - 1] : ''
      const prevPrev = i > 1 ? content[i - 2] : ''
      const isEscapeString = (prevChar === 'e' || prevChar === 'E') && !/[A-Za-z0-9_$]/.test(prevPrev)
      state = { kind: 'SINGLE_QUOTE', escapeBackslash: isEscapeString, buf: '' }
      atLineStart = false
      continue
    }

    if (ch === '"') {
      state = { kind: 'DOUBLE_QUOTE', buf: '' }
      atLineStart = false
      continue
    }

    if (ch === '$') {
      if (content[i + 1] === '$') {
        state = { kind: 'DOLLAR_QUOTE', tag: '$$' }
        i += 1
        atLineStart = false
        continue
      }
      if (i + 1 < len && /[A-Za-z_]/.test(content[i + 1])) {
        let j = i + 2
        while (j < len && /[A-Za-z0-9_]/.test(content[j])) {
          j++
          if (j - (i + 1) > 62) {
            throw new Error(`Rejected overly long dollar-quote tag in backup at line ${lineNo}`)
          }
        }
        if (j < len && content[j] === '$') {
          state = { kind: 'DOLLAR_QUOTE', tag: content.slice(i, j + 1) }
          i = j
          atLineStart = false
          continue
        }
      }
    }

    if (ch === ';') {
      checkStatement(codeStmt, lineNo)
      codeStmt = ''
      atLineStart = false
      continue
    }

    if (!/\s/.test(ch)) {
      atLineStart = false
    }
    codeStmt += ch
  }

  if (inCopyStdin && lineBuffer.replace(/\r$/, '') === '\\.') {
    inCopyStdin = false
  }
  if (inCopyStdin) {
    throw new Error(`Rejected unterminated COPY FROM stdin block in backup at line ${lineNo}`)
  }
  if (state.kind !== 'CODE') {
    throw new Error(`Rejected unterminated ${state.kind.toLowerCase()} in backup at line ${lineNo}`)
  }

  if (codeStmt.trim()) {
    checkStatement(codeStmt, lineNo)
  }
}

function assertSafeSqlRestoreFile(sqlFilePath: string): void {
  const stats = fs.statSync(sqlFilePath)
  if (stats.size > MAX_RESTORE_UNCOMPRESSED_BYTES) {
    throw new Error('SQL backup exceeds maximum uncompressed restore size (500MB)')
  }
  const content = fs.readFileSync(sqlFilePath, 'utf8')
  assertSafeSqlContent(content)
}

function createByteLimiter(label: string): Transform {
  let totalBytes = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      totalBytes += chunk.length
      if (totalBytes > MAX_RESTORE_UNCOMPRESSED_BYTES) {
        callback(new Error(`${label} exceeds maximum allowed size (500MB)`))
        return
      }
      callback(null, chunk)
    }
  })
}

function createPrivateTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runflow-restore-'))
  fs.chmodSync(dir, 0o700)
  return dir
}

async function prepareRestoreFile(fullPath: string): Promise<{ restorePath: string; cleanupPath: string | null }> {
  if (!fullPath.toLowerCase().endsWith('.gz')) {
    assertSafeSqlRestoreFile(fullPath)
    return { restorePath: fullPath, cleanupPath: null }
  }

  const tempDir = createPrivateTempDir()
  const tempPath = path.join(tempDir, `${path.basename(fullPath, '.gz')}.sql`)
  const byteLimiter = createByteLimiter('Decompressed backup')

  try {
    await pipeline(
      fs.createReadStream(fullPath),
      createGunzip(),
      byteLimiter,
      fs.createWriteStream(tempPath, { mode: 0o600 })
    )
    assertSafeSqlRestoreFile(tempPath)
  } catch (err) {
    fs.rmSync(tempDir, { recursive: true, force: true })
    throw err
  }

  return { restorePath: tempPath, cleanupPath: tempDir }
}

export async function createBackup(name?: string): Promise<BackupMetadata> {
  const startTime = Date.now()
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupName = name || `runflow-backup-${timestamp}.sql`
  const backupPath = path.join(BACKUP_DIR, backupName)

  ensureBackupDir()

  const dbConfig = parseDatabaseUrl()
  if (!dbConfig) {
    const errorMsg = 'Failed to parse DATABASE_URL'
    await recordBackupFailure(errorMsg)
    throw new Error(errorMsg)
  }

  const { host, port, user, pass, name: dbName } = dbConfig
  const safeHost = sanitizeShellArg(host, 'host')
  const safePort = sanitizeShellArg(port, 'port')
  const safeUser = sanitizeShellArg(user, 'user')
  const safeDbName = sanitizeShellArg(dbName, 'database name')

  logger.info('[Backup] Creating backup', { backupName, backupPath, db: safeDbName })

  try {
    await spawnAsync(
      'pg_dump',
      ['-h', safeHost, '-p', safePort, '-U', safeUser, '-d', safeDbName, '-F', 'p', '--clean', '--if-exists', '-f', backupPath],
      {
        ...process.env,
        PGPASSWORD: pass
      }
    )

    const stats = fs.statSync(backupPath)
    const duration = Date.now() - startTime

    logger.info('[Backup] Backup created successfully', {
      backupName,
      path: backupPath,
      sizeFormatted: formatBytes(stats.size),
      duration
    })

    await recordBackupSuccess(backupPath, stats.size)

    return {
      name: backupName,
      path: backupPath,
      size: stats.size,
      createdAt: new Date(stats.mtime),
      type: 'daily'
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error)
    logger.error('[Backup] Backup failed', { backupName, error: errorMsg })
    await recordBackupFailure(errorMsg)
    throw error
  }
}

export async function restoreBackup(backupPath: string): Promise<void> {
  const startTime = Date.now()
  const safePath = path.basename(backupPath)
  if (!isValidBackupFilename(safePath, { allowDump: true })) {
    throw new Error(`Invalid backup filename: ${safePath}`)
  }
  const resolvedDir = path.resolve(BACKUP_DIR)
  const fullPath = path.resolve(BACKUP_DIR, safePath)
  if (!fullPath.startsWith(resolvedDir + path.sep)) {
    throw new Error(`Invalid backup path: ${safePath}`)
  }
  let cleanupPath: string | null = null

  if (!fs.existsSync(fullPath)) {
    throw new Error(`Backup file not found: ${backupPath}`)
  }

  const dbConfig = parseDatabaseUrl()
  if (!dbConfig) {
    throw new Error('Failed to parse DATABASE_URL')
  }

  const { host, port, user, pass, name: dbName } = dbConfig
  const safeHost = sanitizeShellArg(host, 'host')
  const safePort = sanitizeShellArg(port, 'port')
  const safeUser = sanitizeShellArg(user, 'user')
  const safeDbName = sanitizeShellArg(dbName, 'database name')

  logger.info('[Backup] Restoring backup', { backupPath: fullPath, db: safeDbName })

  try {
    if (fullPath.toLowerCase().endsWith('.dump')) {
      const dumpStats = fs.statSync(fullPath)
      if (dumpStats.size > MAX_RESTORE_UNCOMPRESSED_BYTES) {
        throw new Error('Custom dump backup exceeds maximum restore size (500MB)')
      }

      const tocListing = await spawnCaptureAsync(
        'pg_restore',
        ['-l', fullPath],
        {
          ...process.env,
          PGPASSWORD: pass
        }
      )
      const tocLines = tocListing
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0 && !line.startsWith(';'))

      if (tocLines.length === 0) {
        throw new Error('Rejected empty or invalid custom dump archive TOC')
      }

      const allowedTocEntryPattern = /^\d+;\s+\d+\s+\d+\s+(?:TABLE\s+DATA|TABLE|SEQUENCE\s+SET|SEQUENCE|INDEX|FK\s+CONSTRAINT|CONSTRAINT|DEFAULT|TYPE|DOMAIN|SCHEMA|COMMENT|ACL|ENCODING|STDSTRINGS|SEARCHPATH|DATABASE\s+PROPERTIES|DATABASE|MATERIALIZED\s+VIEW|VIEW)(?:\s|$)/i
      for (const tocLine of tocLines) {
        if (/\bPROGRAM\b/i.test(tocLine) || !allowedTocEntryPattern.test(tocLine)) {
          throw new Error(`Rejected unsafe custom dump TOC entry: ${tocLine.slice(0, 80)}`)
        }
      }

      // Render the custom archive to a private 0700 temp file via bounded stdout streaming
      // so oversized dumps are aborted before exhausting disk or memory.
      const tempDir = createPrivateTempDir()
      cleanupPath = tempDir
      const tempSqlPath = path.join(tempDir, `${path.basename(fullPath, '.dump')}.validate.sql`)
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(
          'pg_restore',
          ['--file=-', '--clean', '--if-exists', '--no-owner', '--no-privileges', fullPath],
          {
            env: { ...process.env, PGPASSWORD: pass },
            stdio: ['ignore', 'pipe', 'pipe'],
          }
        )
        const stderrChunks: Buffer[] = []
        proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))
        const limiter = createByteLimiter('Rendered dump SQL')
        const outStream = fs.createWriteStream(tempSqlPath, { mode: 0o600 })
        let settled = false
        let pipelineDone = false
        let procExitedZero = false
        const tryResolve = () => {
          if (!settled && pipelineDone && procExitedZero) {
            settled = true
            resolve()
          }
        }
        const fail = (err: Error) => {
          if (settled) return
          settled = true
          proc.kill('SIGKILL')
          reject(err)
        }
        pipeline(proc.stdout, limiter, outStream).then(() => {
          pipelineDone = true
          tryResolve()
        }).catch(fail)
        proc.on('error', fail)
        proc.on('close', (code) => {
          if (settled) return
          if (code === 0) {
            procExitedZero = true
            tryResolve()
          } else {
            settled = true
            reject(new Error(`pg_restore failed (${code}): ${Buffer.concat(stderrChunks).toString('utf8').slice(0, 500)}`))
          }
        })
      })
      assertSafeSqlRestoreFile(tempSqlPath)

      await spawnAsync(
        'pg_restore',
        ['-h', safeHost, '-p', safePort, '-U', safeUser, '-d', safeDbName, '--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction', fullPath],
        {
          ...process.env,
          PGPASSWORD: pass
        }
      )
    } else {
      const prepared = await prepareRestoreFile(fullPath)
      cleanupPath = prepared.cleanupPath

      await spawnAsync(
        'psql',
        ['-h', safeHost, '-p', safePort, '-U', safeUser, '-d', safeDbName, '--no-psqlrc', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', prepared.restorePath],
        {
          ...process.env,
          PGPASSWORD: pass
        }
      )
    }

    const duration = Date.now() - startTime
    logger.info('[Backup] Backup restored successfully', { backupPath: fullPath, duration })
  } catch (error) {
    logger.error('[Backup] Backup restore failed', { backupPath: fullPath, error: error instanceof Error ? error.message : String(error) })
    throw error
  } finally {
    if (cleanupPath && fs.existsSync(cleanupPath)) {
      fs.rmSync(cleanupPath, { recursive: true, force: true })
    }
  }
}

export async function cleanupOldBackups(): Promise<{ deleted: number; kept: number }> {
  ensureBackupDir()

  logger.info('[Backup] Cleaning up old backups based on retention policy', {})

  try {
    const now = new Date()
    const dailyCutoff = new Date(now.getTime() - BACKUP_CONFIG.dailyRetention * DAY_MS)
    const weeklyCutoff = new Date(now.getTime() - BACKUP_CONFIG.weeklyRetention * 7 * DAY_MS)
    const monthlyCutoff = new Date(now.getTime() - BACKUP_CONFIG.monthlyRetention * 30 * DAY_MS)

    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.endsWith('.sql') || f.endsWith('.sql.gz') || f.endsWith('.dump'))
      .map(f => ({
        name: f,
        path: path.join(BACKUP_DIR, f),
        stats: fs.statSync(path.join(BACKUP_DIR, f))
      }))

    const dailyBackups = files.filter(f => f.stats.mtime >= dailyCutoff)
    const weeklyBackups = files
      .filter(f => f.stats.mtime >= weeklyCutoff && f.stats.mtime < dailyCutoff)
      .sort((a, b) => b.stats.mtime.getTime() - a.stats.mtime.getTime())
      .slice(0, 1)
    const monthlyBackups = files
      .filter(f => f.stats.mtime >= monthlyCutoff && f.stats.mtime < weeklyCutoff)
      .sort((a, b) => b.stats.mtime.getTime() - a.stats.mtime.getTime())
      .slice(0, 1)

    const toKeep = new Set([...dailyBackups, ...weeklyBackups, ...monthlyBackups].map(f => f.path))
    const toDelete = files.filter(f => !toKeep.has(f.path))

    let deleted = 0
    for (const file of toDelete) {
      try {
        fs.unlinkSync(file.path)
        deleted++
        logger.info('[Backup] Deleted old backup', { name: file.name, age: `${Math.floor((now.getTime() - file.stats.mtime.getTime()) / DAY_MS)} days` })
      } catch (e) {
        logger.error('[Backup] Failed to delete backup', { name: file.name, error: e instanceof Error ? e.message : String(e) })
      }
    }

    logger.info('[Backup] Cleanup completed', { deleted, kept: files.length - deleted })

    return { deleted, kept: files.length - deleted }
  } catch (error) {
    logger.error('[Backup] Backup cleanup failed', { error: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

export function listBackups(): BackupMetadata[] {
  ensureBackupDir()

  try {
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.endsWith('.sql') || f.endsWith('.sql.gz') || f.endsWith('.dump'))
      .map(f => {
        const stats = fs.statSync(path.join(BACKUP_DIR, f))
        const age = (Date.now() - stats.mtime.getTime()) / DAY_MS
        let type: 'daily' | 'weekly' | 'monthly' = 'daily'

        if (age > 30) {
          type = 'monthly'
        } else if (age > 7) {
          type = 'weekly'
        }

        return {
          name: f,
          path: path.join(BACKUP_DIR, f),
          size: stats.size,
          createdAt: stats.mtime,
          type
        }
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

    return files
  } catch (error) {
    logger.error('[Backup] Failed to list backups', { error: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

export function startBackupScheduler(): NodeJS.Timeout | null {
  if (process.env.DISABLE_IN_APP_BACKUP === 'true') {
    logger.info('[Backup] In-app backup scheduler disabled via DISABLE_IN_APP_BACKUP=true', {})
    return null
  }

  const daily = DAY_MS

  const scheduler = setInterval(async () => {
    try {
      logger.info('[Backup] Running scheduled backup', {})
      await createBackup()
      await cleanupOldBackups()
      logger.info('[Backup] Scheduled backup completed successfully', {})
    } catch (error) {
      logger.error('[Backup] Scheduled backup failed', { error: error instanceof Error ? error.message : String(error) })
    }
  }, daily)
  if (typeof scheduler === 'object' && typeof scheduler.unref === 'function') {
    scheduler.unref()
  }

  // setSchedulerRunning updates status file asynchronously.
  // We don't necessarily need to await it here since this returns the scheduler handle immediately.
  // But good practice would be to handle the promise.
  setSchedulerRunning(true).catch(err => {
      logger.error('[Backup] Failed to set scheduler running status', { error: err instanceof Error ? err.message : String(err) })
  })
  logger.info('[Backup] Backup scheduler started (interval: 24 hours)', {})

  return scheduler
}

export function stopBackupScheduler(scheduler: NodeJS.Timeout): void {
  clearInterval(scheduler)
  setSchedulerRunning(false).catch(err => {
      logger.error('[Backup] Failed to set scheduler stopped status', { error: err instanceof Error ? err.message : String(err) })
  })
  logger.info('[Backup] Backup scheduler stopped', {})
}
