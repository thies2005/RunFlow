/**
 * @jest-environment node
 */
import { createBackup, restoreBackup, listBackups, assertSafeSqlContent } from '../scheduler'
import * as child_process from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

jest.mock('child_process', () => ({
  exec: jest.fn((cmd, opts, cb) => {
    if (typeof opts === 'function') {
      cb = opts;
      opts = {};
    }
    cb(null, 'stdout', 'stderr');
  }),
  spawn: jest.fn(),
}))

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  mkdirSync: jest.fn(),
  statSync: jest.fn(),
  readdirSync: jest.fn(),
  unlinkSync: jest.fn(),
  readFileSync: jest.fn(() => '-- PostgreSQL database dump\nSELECT 1;\n'),
}))

// Mock logger to avoid cluttering output
jest.mock('@/lib/logging/logger', () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  },
}))

import { logger } from '@/lib/logging/logger'

// Mock status module
jest.mock('../status', () => ({
  recordBackupSuccess: jest.fn(),
  recordBackupFailure: jest.fn(),
  setSchedulerRunning: jest.fn(),
}))

describe('Backup Scheduler Security', () => {
  const mockSpawn = child_process.spawn as unknown as jest.Mock
  const mockExec = child_process.exec as unknown as jest.Mock
  // BACKUP_DIR is resolved at import time, likely to process.cwd() + '/backups'
  // since process.env.BACKUP_DIR is not set initially in the test environment.
  const expectedBackupDir = path.join(process.cwd(), 'backups')

  beforeEach(() => {
    jest.clearAllMocks()
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/dbname'
    // Setting process.env.BACKUP_DIR here won't affect the module-level constant
    ;(fs.existsSync as jest.Mock).mockReturnValue(true)
    ;(fs.statSync as jest.Mock).mockReturnValue({
      size: 1024,
      mtime: new Date(),
    })
    ;(fs.readFileSync as jest.Mock).mockReturnValue('-- PostgreSQL database dump\nSELECT 1;\n')
  })

  afterEach(() => {
    delete process.env.DATABASE_URL
  })

  it('createBackup should use spawn instead of exec', async () => {
    // Mock spawn to return a process-like object
    const mockChildProcess = {
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn((event, callback) => {
        if (event === 'close') callback(0)
      }),
    }
    mockSpawn.mockReturnValue(mockChildProcess)

    const backupName = 'test-backup.sql'
    await createBackup(backupName)

    // It should NOT use exec
    expect(mockExec).not.toHaveBeenCalled()

    // It should use spawn with correct arguments
    expect(mockSpawn).toHaveBeenCalledWith(
      'pg_dump',
      [
        '-h', 'localhost',
        '-p', '5432',
        '-U', 'user',
        '-d', 'dbname',
        '-F', 'p',
        '--clean',
        '--if-exists',
        '-f', path.join(expectedBackupDir, backupName)
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          PGPASSWORD: 'pass'
        })
      })
    )
  })

  it('restoreBackup should use spawn instead of exec', async () => {
    // Mock spawn to return a process-like object
    const mockChildProcess = {
        stdout: { on: jest.fn() },
        stderr: { on: jest.fn() },
        on: jest.fn((event, callback) => {
          if (event === 'close') callback(0)
        }),
      }
    mockSpawn.mockReturnValue(mockChildProcess)

    const backupName = 'test-backup.sql'
    const backupPath = path.join(expectedBackupDir, backupName)

    // Ensure file exists check passes
    ;(fs.existsSync as jest.Mock).mockReturnValue(true)

    await restoreBackup(backupPath)

    // It should NOT use exec
    expect(mockExec).not.toHaveBeenCalled()

    // It should use spawn with correct arguments
    expect(mockSpawn).toHaveBeenCalledWith(
      'psql',
      [
        '-h', 'localhost',
        '-p', '5432',
        '-U', 'user',
        '-d', 'dbname',
        '--no-psqlrc',
        '-v', 'ON_ERROR_STOP=1',
        '--single-transaction',
        '-f', path.join(expectedBackupDir, backupName)
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          PGPASSWORD: 'pass'
        })
      })
    )
  })
})

describe('listBackups', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(fs.existsSync as jest.Mock).mockReturnValue(true)
  })

  it('should return an empty array when no backup files exist', () => {
    (fs.readdirSync as jest.Mock).mockReturnValue([]);

    const result = listBackups();

    expect(result).toEqual([]);
    expect(fs.readdirSync).toHaveBeenCalled();
  });

  it('should catch and log errors when fs.readdirSync fails', () => {
    const error = new Error('EACCES: permission denied');
    (fs.readdirSync as jest.Mock).mockImplementation(() => {
      throw error;
    });

    expect(() => listBackups()).toThrow('EACCES: permission denied');
    expect(logger.error).toHaveBeenCalledWith('[Backup] Failed to list backups', { error: 'EACCES: permission denied' });
  });
})

describe('RF-03 Backup Restore Security Validators', () => {
  it('rejects inline psql meta-commands and multiline COPY FROM PROGRAM payloads', () => {
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSELECT 1; \\! id\n')).toThrow(/meta-command/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY t FROM\nPROGRAM \'id\';\n')).toThrow(/PROGRAM/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY t FROM/*comment*/PROGRAM \'id\';\n')).toThrow(/PROGRAM/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY (SELECT 1) TO PROGRAM \'id\';\n')).toThrow(/PROGRAM/i);
  });

  it('allows legitimate SQL string literals with \\n and COPY ... FROM stdin blocks without false positives', () => {
    const validDump = [
      '-- PostgreSQL database dump',
      'SET statement_timeout = 0;',
      "INSERT INTO notes VALUES ('line1 \\n line2 \\! harmless', 'text with FROM PROGRAM inside string');",
      'SELECT $body$literal \\n inside dollar quote $body$;',
      'COPY public.users (id, name) FROM stdin;',
      '1\t\\N\tAlice\\nRunner',
      '\\.',
      'SELECT 1;',
    ].join('\n');

    expect(() => assertSafeSqlContent(validDump)).not.toThrow();
  });

  it('validates .dump TOC via pg_restore -l before restoring with --no-owner --no-privileges', async () => {
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/dbname';
    ;(fs.existsSync as jest.Mock).mockReturnValue(true);
    ;(fs.statSync as jest.Mock).mockReturnValue({ size: 2048, mtime: new Date() });

    const mockSpawn = child_process.spawn as unknown as jest.Mock;
    mockSpawn.mockReset();

    const makeChild = (stdoutText: string, exitCode = 0) => ({
      stdout: {
        on: jest.fn((event, cb) => {
          if (event === 'data' && stdoutText) cb(Buffer.from(stdoutText));
        }),
      },
      stderr: { on: jest.fn() },
      on: jest.fn((event, cb) => {
        if (event === 'close') cb(exitCode);
      }),
    });

    // Rejected malicious TOC entry
    mockSpawn.mockReturnValueOnce(makeChild('123; 0 0 EVENT TRIGGER evil_trig\n'));
    await expect(restoreBackup('evil.dump')).rejects.toThrow(/Rejected unsafe custom dump TOC entry/i);

    // Valid TOC -> proceeds with --no-owner --no-privileges
    mockSpawn
      .mockReturnValueOnce(makeChild('1; 2615 2200 TABLE public users\n'))
      .mockReturnValueOnce(makeChild(''));
    await restoreBackup('good.dump');
    expect(mockSpawn).toHaveBeenLastCalledWith(
      'pg_restore',
      expect.arrayContaining(['--no-owner', '--no-privileges', '--single-transaction']),
      expect.any(Object)
    );
  });
});
