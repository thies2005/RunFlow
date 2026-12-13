import { generateAuthCode, createAuthCode, verifyAuthCode } from '../tokens';
import { prisma } from '@/lib/db';
import { checkRateLimitAsync, resetRateLimit } from '@/lib/rateLimit';
import { logger } from '@/lib/logging/logger';
import { AuthCodeType } from '@/generated/prisma/browser';

jest.mock('@/lib/db', () => ({
    prisma: {
        authCode: {
            create: jest.fn(),
            deleteMany: jest.fn(),
            findFirst: jest.fn(),
            delete: jest.fn(),
        },
    },
}));

jest.mock('@/lib/rateLimit', () => ({
    checkRateLimit: jest.fn(),
    checkRateLimitAsync: jest.fn(),
    resetRateLimit: jest.fn(),
}));

jest.mock('@/lib/logging/logger', () => ({
    logger: {
        warn: jest.fn(),
        info: jest.fn(),
        error: jest.fn(),
    },
}));

describe('tokens', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('generateAuthCode', () => {
        it('should generate a code of length 6', () => {
            const code = generateAuthCode();
            expect(code).toHaveLength(6);
        });

        it('should generate a code with allowed characters', () => {
            const code = generateAuthCode();
            const allowedChars = /^[0-9A-Z]{6}$/;
            expect(code).toMatch(allowedChars);
        });

        it('should generate unique codes', () => {
            const codes = new Set();
            for (let i = 0; i < 100; i++) {
                codes.add(generateAuthCode());
            }
            expect(codes.size).toBe(100);
        });
    });

    describe('createAuthCode', () => {
        it('should generate a code and store it in the database', async () => {
            const email = 'test@example.com';
            const type = AuthCodeType.VERIFY_EMAIL;

            const code = await createAuthCode(email, type);

            expect(code).toHaveLength(6);
            expect(prisma.authCode.deleteMany).toHaveBeenCalledWith({
                where: { email, type }
            });
            expect(prisma.authCode.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    email,
                    code,
                    type,
                    expiresAt: expect.any(Date),
                })
            });
        });
    });

    describe('verifyAuthCode', () => {
        const email = 'test@example.com';
        const code = 'ABC123';
        const type = AuthCodeType.VERIFY_EMAIL;

        it('SEC-AUTH-06: keys rate limit on email:codeId and deletes only that specific AuthCode when exceeded', async () => {
            const checkRateLimitMock = checkRateLimitAsync as jest.Mock;
            checkRateLimitMock.mockResolvedValue({ allowed: false });
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValue({
                id: 'code-1',
                code: 'ABC123',
            });

            const result = await verifyAuthCode(email, code, type);

            expect(result).toBe(false);
            expect(checkRateLimitMock).toHaveBeenCalledWith(
                `${email}:code-1`,
                expect.objectContaining({ limit: 10, prefix: `auth_code_verify:${type}` })
            );
            expect(logger.warn).toHaveBeenCalledWith(
                'Rate limit exceeded for auth code verification attempts; invalidating active code',
                { email, type, codeId: 'code-1' }
            );
            expect(prisma.authCode.deleteMany).toHaveBeenCalledWith({
                where: { id: 'code-1' },
            });
        });

        it('should return false if no active record exists', async () => {
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValue(null);

            const result = await verifyAuthCode(email, code, type);

            expect(result).toBe(false);
            expect(checkRateLimitAsync).not.toHaveBeenCalled();
            expect(prisma.authCode.deleteMany).not.toHaveBeenCalled();
        });

        it('should return false if submitted code does not match active record', async () => {
            (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValue({
                id: 'record-123',
                code: 'ZZZ999',
            });

            const result = await verifyAuthCode(email, code, type);

            expect(result).toBe(false);
            expect(prisma.authCode.deleteMany).not.toHaveBeenCalled();
        });

        it('should return true and atomically delete record if valid', async () => {
            (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
            const recordId = 'record-123';
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValue({ id: recordId, code: 'ABC123' });
            (prisma.authCode.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

            const result = await verifyAuthCode(email, code, type);

            expect(result).toBe(true);
            expect(prisma.authCode.deleteMany).toHaveBeenCalledWith({
                where: { id: recordId }
            });
            expect(resetRateLimit).toHaveBeenCalledWith(`${email}:${recordId}`, `auth_code_verify:${type}`);
        });

        it('should handle case-insensitivity of the code', async () => {
            (checkRateLimitAsync as jest.Mock).mockResolvedValue({ allowed: true });
            const recordId = 'record-123';
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValue({ id: recordId, code: 'ABC123' });
            (prisma.authCode.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

            const result = await verifyAuthCode(email, 'abc123', type);

            expect(result).toBe(true);
        });

        it('SEC-AUTH-06: exhausting attempts on code-1 does not block a freshly issued code-2', async () => {
            const checkRateLimitMock = checkRateLimitAsync as jest.Mock;
            checkRateLimitMock.mockImplementation(async (key: string) => ({
                allowed: key !== `${email}:code-1`,
            }));

            // Old code-1 is locked out and deleted by id
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'code-1', code: 'OLD111' });
            expect(await verifyAuthCode(email, 'OLD111', type)).toBe(false);
            expect(prisma.authCode.deleteMany).toHaveBeenCalledWith({ where: { id: 'code-1' } });

            // Newly issued code-2 gets a fresh bucket and succeeds
            (prisma.authCode.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'code-2', code: 'NEW222' });
            (prisma.authCode.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
            expect(await verifyAuthCode(email, 'NEW222', type)).toBe(true);
        });
    });
});
