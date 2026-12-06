export function safeRelativePath(value: string | null, fallback = '/'): string {
    if (!value?.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) {
        return fallback;
    }
    try {
        const parsed = new URL(value, 'https://runflow.local');
        if (parsed.origin !== 'https://runflow.local' || parsed.pathname.startsWith('//')) {
            return fallback;
        }
    } catch {
        return fallback;
    }
    return value;
}
