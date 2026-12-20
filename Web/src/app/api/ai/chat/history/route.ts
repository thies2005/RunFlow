
import { NextRequest } from 'next/server';
import { getAuthenticatedUser } from '@/lib/mobile/auth';
import { hydrateCoachProposals } from '@/lib/ai/coachReceipt';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        const userId = user.id;
        const { searchParams } = new URL(request.url);
        const activityId = searchParams.get('activityId');
        const sessionId = searchParams.get('sessionId');

        // Fetch messages
        const messagesStart = await prisma.chatMessage.findMany({
            where: {
                userId,
                ...(activityId ? { activityId } : {}),
                ...(sessionId ? { sessionId } : (!activityId ? { sessionId: null } : {})),
            },
            orderBy: {
                createdAt: 'desc', // Get newest first
            },
            take: 50,
        });

        // Reverse to show oldest first (chronological)
        const messages = messagesStart.reverse();

        await hydrateCoachProposals(userId, messages);

        return new Response(JSON.stringify({ messages }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    } catch (error) {
        console.error('Error fetching chat history:', error);
        return new Response(JSON.stringify({ error: 'Failed to fetch chat history' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        });
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user?.id) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        const userId = user.id;
        const { searchParams } = new URL(request.url);
        const activityId = searchParams.get('activityId');
        const sessionId = searchParams.get('sessionId');

        // Delete messages
        await prisma.chatMessage.deleteMany({
            where: {
                userId,
                ...(activityId ? { activityId } : {}),
                ...(sessionId ? { sessionId } : (!activityId ? { sessionId: null } : {})),
            },
        });

        return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    } catch (error) {
        console.error('Error clearing chat history:', error);
        return new Response(JSON.stringify({ error: 'Failed to clear chat history' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        });
    }
}
