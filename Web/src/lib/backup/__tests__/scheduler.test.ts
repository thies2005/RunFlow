/**
 * @jest-environment node
 */
import { createBackup, restoreBackup, listBackups, assertSafeSqlContent, isValidBackupFilename, startBackupScheduler } from '../scheduler'
import * as child_process from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { PassThrough, Writable } from 'stream'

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
  mkdtempSync: jest.fn(() => '/tmp/runflow-restore-test'),
  chmodSync: jest.fn(),
  rmSync: jest.fn(),
  createWriteStream: jest.fn(() => {
    const { Writable } = jest.requireActual('stream');
    return new Writable({
      write(_chunk: unknown, _enc: unknown, cb: () => void) {
        cb();
      },
    });
  }),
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

    const makeChild = (stdoutText: string, exitCode = 0) => {
      const stdout = new PassThrough();
      if (stdoutText) stdout.write(Buffer.from(stdoutText));
      stdout.end();
      return {
        stdout,
        stderr: { on: jest.fn() },
        kill: jest.fn(),
        on: jest.fn((event, cb) => {
          if (event === 'close') setImmediate(() => cb(exitCode));
        }),
      };
    };

    // Rejected malicious TOC entry
    mockSpawn.mockReturnValueOnce(makeChild('123; 0 0 EVENT TRIGGER evil_trig\n'));
    await expect(restoreBackup('evil.dump')).rejects.toThrow(/Rejected unsafe custom dump TOC entry/i);

    // Valid TOC but malicious rendered SQL inside .dump -> rejected and temp SQL cleaned up
    ;(fs.readFileSync as jest.Mock).mockReturnValueOnce("-- PostgreSQL\nDO $$ BEGIN PERFORM 1; END $$;\n");
    mockSpawn
      .mockReturnValueOnce(makeChild('1; 2615 2200 TABLE public users\n'))
      .mockReturnValueOnce(makeChild('-- PostgreSQL\nDO $$ BEGIN PERFORM 1; END $$;\n'));
    await expect(restoreBackup('sneaky.dump')).rejects.toThrow(/DO block/i);
    expect(fs.rmSync).toHaveBeenCalled();

    // Valid TOC + safe rendered SQL -> proceeds with --no-owner --no-privileges
    ;(fs.readFileSync as jest.Mock).mockReturnValueOnce('-- PostgreSQL database dump\nSELECT 1;\n');
    mockSpawn
      .mockReturnValueOnce(makeChild('1; 2615 2200 TABLE public users\n'))
      .mockReturnValueOnce(makeChild('-- PostgreSQL database dump\nSELECT 1;\n'))
      .mockReturnValueOnce(makeChild(''));
    await restoreBackup('good.dump');
    expect(mockSpawn).toHaveBeenCalledWith(
      'pg_restore',
      expect.arrayContaining(['--file=-', '--clean', '--if-exists', '--no-owner', '--no-privileges']),
      expect.any(Object)
    );
    expect(mockSpawn).toHaveBeenLastCalledWith(
      'pg_restore',
      expect.arrayContaining(['--no-owner', '--no-privileges', '--single-transaction']),
      expect.any(Object)
    );
  });

  it('enforces standard_conforming_strings = on/true/1 while allowing standard pg_dump SET statements', () => {
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET standard_conforming_strings = on;\nSELECT 1;\n')).not.toThrow();
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSET standard_conforming_strings = 'on';\nSELECT 1;\n")).not.toThrow();
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET standard_conforming_strings = true;\nSELECT 1;\n')).not.toThrow();
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET standard_conforming_strings = 1;\nSELECT 1;\n')).not.toThrow();

    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET standard_conforming_strings = off;\n')).toThrow(/standard_conforming_strings/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSET standard_conforming_strings = 'off';\n")).toThrow(/standard_conforming_strings/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET standard_conforming_strings = false;\n')).toThrow(/standard_conforming_strings/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSET standard_conforming_strings TO '0';\n")).toThrow(/standard_conforming_strings/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSET LOCAL "standard_conforming_strings" = off;\n')).toThrow(/standard_conforming_strings/i);
  });

  it('rejects COPY TO and non-stdin COPY FROM while allowing COPY ... FROM stdin', () => {
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY public."Users" ("id", "to") FROM stdin;\n1\tAlice\n\\.\n')).not.toThrow();
    expect(() => assertSafeSqlContent("-- PostgreSQL\nCOPY public.users TO '/tmp/out.csv';\n")).toThrow(/COPY TO/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY (SELECT 1) TO stdout;\n')).toThrow(/COPY TO/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nCOPY public.users FROM '/etc/passwd';\n")).toThrow(/COPY/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nCOPY public.users FROM 'stdin';\n")).toThrow(/COPY/i);
  });

  it('rejects procedural and superuser SQL primitives', () => {
    expect(() => assertSafeSqlContent('-- PostgreSQL\nDO $$ BEGIN PERFORM 1; END $$;\n')).toThrow(/DO block/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCREATE FUNCTION evil() RETURNS void AS $$ SELECT 1; $$ LANGUAGE sql;\n')).toThrow(/CREATE FUNCTION/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCREATE OR REPLACE PROCEDURE p() LANGUAGE sql AS $$ SELECT 1; $$;\n')).toThrow(/CREATE FUNCTION\/PROCEDURE/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nALTER TYPE foo SET (LANGUAGE 'C');\n")).toThrow(/C language/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nLOAD '/tmp/evil.so';\n")).toThrow(/LOAD/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nALTER SYSTEM SET work_mem = '1GB';\n")).toThrow(/ALTER SYSTEM/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSELECT pg_read_file('/etc/passwd');\n")).toThrow(/filesystem|large-object/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSELECT lo_export(1234, '/tmp/x');\n")).toThrow(/filesystem|large-object/i);
    expect(() => assertSafeSqlContent('-- PostgreSQL\nSELECT "pg_read_file"(\'/etc/passwd\');\n')).toThrow(/filesystem|large-object/i);
  });

  it('validates backup filenames strictly via isValidBackupFilename and restoreBackup', async () => {
    expect(isValidBackupFilename('runflow-2026-01-01.sql')).toBe(true);
    expect(isValidBackupFilename('runflow_2026.sql.gz')).toBe(true);
    expect(isValidBackupFilename('runflow.dump', { allowDump: false })).toBe(false);
    expect(isValidBackupFilename('runflow.dump', { allowDump: true })).toBe(true);

    expect(isValidBackupFilename('.hidden.sql')).toBe(false);
    expect(isValidBackupFilename('../evil.sql')).toBe(false);
    expect(isValidBackupFilename('a..b.sql')).toBe(false);
    expect(isValidBackupFilename('bad name.sql')).toBe(false);
    expect(isValidBackupFilename('bad"quote.sql')).toBe(false);
    expect(isValidBackupFilename('not-a-backup.txt', { allowDump: true })).toBe(false);

    await expect(restoreBackup('../evil;id.sql')).rejects.toThrow(/Invalid backup filename/i);
  });

  it('disables in-app backup scheduler when DISABLE_IN_APP_BACKUP=true', () => {
    const prev = process.env.DISABLE_IN_APP_BACKUP;
    process.env.DISABLE_IN_APP_BACKUP = 'true';
    try {
      expect(startBackupScheduler()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.DISABLE_IN_APP_BACKUP;
      else process.env.DISABLE_IN_APP_BACKUP = prev;
    }
  });

  it('hardens SQL restore validator against long dollar-quotes, unclosed EOF state, and dangerous DDL/functions', () => {
    const longTag = '$' + 'a'.repeat(70) + '$';
    expect(() => assertSafeSqlContent(`-- PostgreSQL\nSELECT ${longTag}hello${longTag};\n`)).toThrow(/dollar-quote/i);

    // Unclosed COPY stdin or unclosed string at EOF must fail closed
    expect(() => assertSafeSqlContent('-- PostgreSQL\nCOPY public.t FROM stdin;\n1\tfoo\n')).toThrow(/COPY stdin|unterminated/i);
    expect(() => assertSafeSqlContent("-- PostgreSQL\nINSERT INTO t VALUES ('unterminated")).toThrow(/unterminated/i);

    // Standard pg_dump search_path reset is allowed, while other set_config calls are rejected
    expect(() => assertSafeSqlContent("-- PostgreSQL\nSELECT pg_catalog.set_config('search_path', '', false);\n")).not.toThrow();

    // Rejected statements & functions
    const blockedPayloads = [
      "SELECT set_config('log_statement', 'none', false);",
      "SELECT pg_catalog.set_config('search_path', 'evil', false);",
      "SELECT pg_catalog.set_config('search_path', '', true);",
      "RESET ALL;",
      "ALTER ROLE postgres SUPERUSER;",
      "ALTER DATABASE runflow SET session_replication_role = replica;",
      "SELECT U&'\\0070g_read_file'('/etc/passwd');",
      "CREATE EXTENSION plpython3u;",
      "CREATE TRIGGER evil AFTER INSERT ON users EXECUTE FUNCTION foo();",
      "CREATE EVENT TRIGGER evil ON ddl_command_start EXECUTE FUNCTION foo();",
      "CREATE RULE r AS ON SELECT TO users DO INSTEAD NOTHING;",
      "CREATE FOREIGN DATA WRAPPER fdw;",
      "CREATE SERVER srv FOREIGN DATA WRAPPER fdw;",
      "CREATE FOREIGN TABLE ft (id int) SERVER srv;",
      "SET session_replication_role = 'replica';",
      "SELECT dblink_exec('host=evil', 'SELECT 1');",
      "SELECT lo_import('/etc/passwd');",
      "SELECT pg_ls_dir('/etc');",
      "SELECT pg_file_write('/tmp/x', 'y', false);",
    ];
    for (const stmt of blockedPayloads) {
      expect(() => assertSafeSqlContent(`-- PostgreSQL\n${stmt}\n`)).toThrow();
    }
  });
});
