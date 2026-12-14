import { prisma } from '@/lib/db';
import { auth } from '@/auth';
import { redirect } from 'next/navigation';
import ClientAnalysis from '@/components/analysis/ClientAnalysis';
import { Activity } from '@/lib/types';

export default async function AnalysisPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const session = await auth();

    if (!session?.user?.id) {
        redirect('/login');
    }

    const activity = await prisma.activity.findFirst({
        where: { id, userId: session.user.id },
    });

    if (!activity) {
        return <div className="p-8 text-center text-foreground-muted">Activity not found</div>;
    }

    const serialized = {
        ...activity,
        stravaId: activity.stravaId != null ? activity.stravaId.toString() : null,
    };

    return <ClientAnalysis activity={serialized as unknown as Activity} />;
}
