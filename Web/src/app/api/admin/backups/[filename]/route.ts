import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/admin/auth';
import { adminRateLimit, getRateLimitHeaders } from '@/lib/rateLimitAdmin';
import { logAdminAction } from '@/lib/admin/auditLog';
import { isValidBackupFilename } from '@/lib/backup/scheduler';
import * as fs from 'fs';
import * as path from 'path';

const BACKUPS_DIR = process.env.BACKUP_DIR || path.join(process.cwd(), 'backups');

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ filename: string }> }
) {
    const { filename } = await params;
    const rateLimit = await adminRateLimit(request, 'read');
    if (!rateLimit.success) {
        return rateLimit.error;
    }

    const authResult = await requireAdmin(request);
    if ('error' in authResult) {
        return authResult.error;
    }

    if (!filename) {
        return NextResponse.json({ error: 'Filename is required' }, { status: 400 });
    }

    // Security: Strict filename allowlist and path canonicalization
    if (!isValidBackupFilename(filename, { allowDump: true })) {
        return NextResponse.json({ error: 'Invalid filename' }, { status: 400 });
    }

    const safeFilename = path.basename(filename);
    const resolvedDir = path.resolve(BACKUPS_DIR);
    const resolvedPath = path.resolve(BACKUPS_DIR, safeFilename);

    if (!resolvedPath.startsWith(resolvedDir + path.sep)) {
        return NextResponse.json({ error: 'Invalid file path' }, { status: 403 });
    }

    if (!fs.existsSync(resolvedPath)) {
        return NextResponse.json({ error: 'Backup not found' }, { status: 404 });
    }

    try {
        const lstat = fs.lstatSync(resolvedPath);
        if (!lstat.isFile()) {
            return NextResponse.json({ error: 'Invalid backup file' }, { status: 400 });
        }

        const fileBuffer = fs.readFileSync(resolvedPath);

        const headers = new Headers();
        headers.set('Content-Disposition', `attachment; filename="${safeFilename}"`);
        headers.set('Content-Type', 'application/octet-stream');
        headers.set('Content-Length', lstat.size.toString());

        const rateLimitHeaders = getRateLimitHeaders('read', rateLimit.result!.remaining, rateLimit.result!.reset);
        rateLimitHeaders.forEach((value, key) => {
            headers.set(key, value);
        });

        await logAdminAction(request, 'DOWNLOAD_BACKUP', { type: 'BACKUP', id: safeFilename }, { size: lstat.size }, authResult.admin.username);

        return new NextResponse(fileBuffer, {
            status: 200,
            headers,
        });
    } catch (error) {
        console.error('Download error:', error);
        return NextResponse.json({ error: 'Failed to download file' }, { status: 500 });
    }
}
