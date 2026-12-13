/**
 * Admin Backup Upload Endpoint
 * 
 * POST /api/admin/backups/upload
 * 
 * Handles uploading of .sql or .sql.gz backup files.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/admin/auth';
import { validateCsrfToken, csrfValidationErrorResponse } from '@/lib/security/csrf';
import { adminRateLimit, applyRateLimitHeaders } from '@/lib/rateLimitAdmin';
import { logger } from '@/lib/logging/logger';
import { logAdminAction } from '@/lib/admin/auditLog';
import { assertSafeSqlContent, isValidBackupFilename } from '@/lib/backup/scheduler';
import * as fs from 'fs';
import * as path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';

const BACKUPS_DIR = process.env.BACKUP_DIR || path.join(process.cwd(), 'backups');

export async function POST(request: NextRequest) {
    // Validate CSRF token
    if (!validateCsrfToken(request)) {
        return csrfValidationErrorResponse();
    }

    const rateLimit = await adminRateLimit(request, 'sensitive');
    if (!rateLimit.success) {
        return rateLimit.error;
    }

    const authResult = await requireAdmin(request);
    if ('error' in authResult) {
        return authResult.error;
    }

    try {
        const formData = await request.formData();
        const file = formData.get('file') as File | null;

        if (!file) {
            return NextResponse.json(
                { error: 'No file uploaded' },
                { status: 400 }
            );
        }

        // Sanitize filename - use basename and enforce strict character/extension allowlist
        const rawFilename = file.name;
        const sanitizedFilename = path.basename(rawFilename)
            .replace(/[\x00-\x1f\x80-\x9f]/g, '') // Remove null bytes and control characters
            .replace(/\.\./g, ''); // Remove directory traversal attempts

        if (!isValidBackupFilename(sanitizedFilename, { allowDump: false })) {
            return NextResponse.json(
                { error: 'Invalid filename or file type. Only .sql or .sql.gz files with [A-Za-z0-9._-] characters are allowed.' },
                { status: 400 }
            );
        }

        // Ensure backups directory exists
        if (!fs.existsSync(BACKUPS_DIR)) {
            fs.mkdirSync(BACKUPS_DIR, { recursive: true });
        }

        const filePath = path.join(BACKUPS_DIR, sanitizedFilename);

        // Security check: ensure resolved path is within backups directory
        const resolvedPath = path.resolve(filePath);
        const resolvedBackupsDir = path.resolve(BACKUPS_DIR);

        if (!resolvedPath.startsWith(resolvedBackupsDir + path.sep)) {
            return NextResponse.json(
                { error: 'Invalid filename' },
                { status: 400 }
            );
        }

        // Hard size cap: check declared file.size BEFORE buffering into memory.
        const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
        if (file.size > MAX_BACKUP_BYTES) {
            return NextResponse.json(
                { error: 'Backup file too large (max 100MB)' },
                { status: 413 }
            );
        }

        // Reject pre-existing target filenames instead of silently overwriting
        if (fs.existsSync(filePath)) {
            return NextResponse.json(
                { error: 'A backup with this filename already exists' },
                { status: 409 }
            );
        }

        // Create buffer
        const arrayBuffer = await file.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        if (buffer.length > MAX_BACKUP_BYTES) {
            return NextResponse.json(
                { error: 'Backup file too large (max 100MB)' },
                { status: 413 }
            );
        }

        // Validate actual content via magic bytes / full quote-aware SQL scanning
        const MAX_DECOMPRESSED_SQL_BYTES = 500 * 1024 * 1024;
        const isGz = sanitizedFilename.toLowerCase().endsWith('.sql.gz');
        if (isGz) {
            if (buffer.length < 2 || buffer[0] !== 0x1f || buffer[1] !== 0x8b) {
                return NextResponse.json(
                    { error: 'Invalid backup file format' },
                    { status: 415 }
                );
            }
            const chunks: Buffer[] = [];
            let decompressedBytes = 0;
            try {
                const byteLimiter = new Transform({
                    transform(chunk: Buffer, _encoding, callback) {
                        decompressedBytes += chunk.length;
                        if (decompressedBytes > MAX_DECOMPRESSED_SQL_BYTES) {
                            callback(new Error('Decompressed backup exceeds maximum allowed size (500MB)'));
                            return;
                        }
                        chunks.push(chunk);
                        callback();
                    },
                });
                await pipeline(Readable.from(buffer), createGunzip(), byteLimiter);
            } catch (err) {
                const msg = err instanceof Error && err.message.includes('500MB')
                    ? err.message
                    : 'Invalid or corrupted gzip backup archive';
                return NextResponse.json(
                    { error: msg },
                    { status: msg.includes('500MB') ? 413 : 415 }
                );
            }
            const fullSqlText = Buffer.concat(chunks).toString('utf8');
            try {
                assertSafeSqlContent(fullSqlText);
            } catch {
                return NextResponse.json(
                    { error: 'Invalid or unsafe SQL content in compressed backup' },
                    { status: 415 }
                );
            }
        } else {
            // Plain .sql
            const fullSqlText = buffer.toString('utf8');
            try {
                assertSafeSqlContent(fullSqlText);
            } catch {
                return NextResponse.json(
                    { error: 'Invalid or unsafe backup file format' },
                    { status: 415 }
                );
            }
        }

        fs.writeFileSync(filePath, buffer);

        logger.info('Admin backup uploaded', {
            admin: authResult.admin.username,
            filename: sanitizedFilename,
            sizeBytes: buffer.length,
        });

        await logAdminAction(request, 'UPLOAD_BACKUP', { type: 'BACKUP', id: sanitizedFilename }, { size: buffer.length }, authResult.admin.username);

        const response = NextResponse.json({
            success: true,
            message: 'Backup uploaded successfully',
            filename: sanitizedFilename
        });

        return applyRateLimitHeaders(response, 'sensitive', rateLimit.result!.remaining, rateLimit.result!.reset);

    } catch (error) {
        console.error('[Admin Backup Upload] Error:', error);
        return NextResponse.json(
            { error: 'Failed to upload backup' },
            { status: 500 }
        );
    }
}
