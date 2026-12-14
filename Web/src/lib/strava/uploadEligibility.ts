export function isStravaLinked(id: string | bigint | null): boolean {
    return id !== null && /^[1-9]\d*$/.test(String(id));
}

export function canUploadSource(source: string | null | undefined): boolean {
    return ['RUNFLOW', 'MANUAL', 'FILE_UPLOAD', 'FIT_UPLOAD', 'GPX_UPLOAD', 'TCX_UPLOAD'].includes(source?.toUpperCase() ?? '');
}
