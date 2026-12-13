/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { gzipSync } from 'zlib';
import { POST } from '../route';

jest.mock('@/lib/admin/auth', () => ({
    requireAdmin: jest.fn(),
    csrfErrorResponse: jest.fn(() => new Response(JSON.stringify({ error: 'CSRF validation failed' }), { status: 403 })),
}));

jest.mock('@/lib/security/csrf', () => ({
    validateCsrfToken: jest.fn(() => true),
    csrfValidationErrorResponse: jest.fn(() => new Response(JSON.stringify({ error: 'CSRF validation failed' }), { status: 403 })),
}));

jest.mock('@/lib/rateLimitAdmin', () => ({
    adminRateLimit: jest.fn(),
    applyRateLimitHeaders: jest.fn((res) => res),
}));

jest.mock('@/lib/admin/auditLog', () => ({
    logAdminAction: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('fs', () => ({
    existsSync: jest.fn((p: string) => !String(p).endsWith('.sql') && !String(p).endsWith('.sql.gz')),
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn(),
    unlinkSync: jest.fn(),
}));

import { requireAdmin } from '@/lib/admin/auth';
import { adminRateLimit } from '@/lib/rateLimitAdmin';
import * as fs from 'fs';

describe('RF-03 POST /api/admin/backups/upload', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (requireAdmin as jest.Mock).mockResolvedValue({ admin: { username: 'admin', type: 'admin' } });
        (adminRateLimit as jest.Mock).mockResolvedValue({
            success: true,
            result: { remaining: 2, reset: Date.now() + 60000 },
        });
    });

    it('rejects .sql.gz payload with malicious psql command hidden past 64KB compressed offset', async () => {
        const paddingSql = Array.from({ length: 4000 }, (_, i) => `SELECT ${i} AS row_${i};`).join('\n');
        const fullSql = `-- PostgreSQL database dump\n${paddingSql}\nSELECT 1; \\! id\n`;
        const gzBytes = gzipSync(Buffer.from(fullSql, 'utf8'));

        const file = new File([gzBytes], 'malicious-large.sql.gz', { type: 'application/gzip' });
        const formData = new FormData();
        formData.append('file', file);
        const req = {
            formData: async () => formData,
        } as unknown as NextRequest;

        const res = await POST(req);
        expect(res!.status).toBe(415);
        expect(fs.writeFileSync).not.toHaveBeenCalled();
    });

    it('accepts valid .sql.gz backup containing COPY stdin data and escaped string newlines', async () => {
        const validSql = [
            '-- PostgreSQL database dump',
            "INSERT INTO logs VALUES ('line1 \\n line2');",
            'COPY public.items (id, txt) FROM stdin;',
            '1\t\\N',
            '\\.',
        ].join('\n');
        const gzBytes = gzipSync(Buffer.from(validSql, 'utf8'));
        const file = new File([gzBytes], 'valid.sql.gz', { type: 'application/gzip' });
        const formData = new FormData();
        formData.append('file', file);
        const req = {
            formData: async () => formData,
        } as unknown as NextRequest;

        const res = await POST(req);
        expect(res!.status).toBe(200);
        expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
    });

    it('rejects uploads with disallowed filename characters or .dump extension', async () => {
        const file = new File([Buffer.from('-- PostgreSQL\nSELECT 1;\n')], 'evil"name.sql', { type: 'application/sql' });
        const formData = new FormData();
        formData.append('file', file);
        const req = { formData: async () => formData } as unknown as NextRequest;

        const res = await POST(req);
        expect(res!.status).toBe(400);
        expect(fs.writeFileSync).not.toHaveBeenCalled();

        const dumpFile = new File([Buffer.from('PGDMP')], 'backup.dump', { type: 'application/octet-stream' });
        const dumpForm = new FormData();
        dumpForm.append('file', dumpFile);
        const dumpReq = { formData: async () => dumpForm } as unknown as NextRequest;

        const dumpRes = await POST(dumpReq);
        expect(dumpRes!.status).toBe(400);
    });

    it('rejects oversized uploads before buffering and never unlinks existing backups', async () => {
        const arrayBufferSpy = jest.fn(async () => new ArrayBuffer(0));
        const fakeOversizedFile = {
            name: 'existing-valid.sql.gz',
            size: 600 * 1024 * 1024,
            arrayBuffer: arrayBufferSpy,
        } as unknown as File;
        const req = {
            formData: async () => ({ get: () => fakeOversizedFile }),
        } as unknown as NextRequest;

        const res = await POST(req);
        expect(res!.status).toBe(413);
        expect(arrayBufferSpy).not.toHaveBeenCalled();
        expect(fs.unlinkSync).not.toHaveBeenCalled();
        expect(fs.writeFileSync).not.toHaveBeenCalled();
    });

    it('returns 409 when target backup filename already exists instead of overwriting', async () => {
        (fs.existsSync as jest.Mock).mockReturnValue(true);
        const gzBytes = gzipSync(Buffer.from('-- PostgreSQL database dump\nSELECT 1;\n', 'utf8'));
        const file = new File([gzBytes], 'existing.sql.gz', { type: 'application/gzip' });
        const formData = new FormData();
        formData.append('file', file);
        const req = { formData: async () => formData } as unknown as NextRequest;

        const res = await POST(req);
        expect(res!.status).toBe(409);
        expect(fs.writeFileSync).not.toHaveBeenCalled();
    });
});
