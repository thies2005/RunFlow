export function mockPkceDb() {
    const grants = new Map<string, { codeChallenge: string, expiresAt: Date }>();
    return { prisma: {
        mobileStravaPkce: {
            deleteMany: jest.fn(),
            create: async ({ data }: { data: { stateHash: string, codeChallenge: string, expiresAt: Date } }) => {
                grants.set(data.stateHash, data);
            },
        },
        $queryRaw: async (_sql: unknown, hash: string, now: Date) => {
            const grant = grants.get(hash);
            grants.delete(hash);
            return grant && grant.expiresAt > now ? [grant] : [];
        },
    } };
}
