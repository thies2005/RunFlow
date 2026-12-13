/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getHealthStatus } from '@/lib/monitoring/health';
import { GET } from '../route';

jest.mock('@/lib/monitoring/health', () => ({ getHealthStatus: jest.fn() }));
jest.mock('@/lib/admin/auth', () => ({ requireAdmin: jest.fn(), COOKIE_NAME: 'runflow_admin_token' }));
jest.mock('@/lib/db', () => ({ prisma: { $queryRaw: jest.fn() } }));

it('keeps internal error details out of the public health response', async () => {
    jest.mocked(getHealthStatus).mockRejectedValueOnce(new Error('internal database details'));

    const response = await GET(new NextRequest('http://localhost/api/health'));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'unhealthy' });
});
