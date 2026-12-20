import { prisma } from '@/lib/db';
import { ATL_TIME_CONSTANT, stepEwma } from './fitness';

// DailyFitness stores running CTL and load, but not running ATL. A range is a
// display filter. Restarting the smoother at that date changes even today's form.
export async function fitnessInRange(userId: string, cutoff: Date) {
    const rows = await prisma.dailyFitness.findMany({
        where: { userId },
        orderBy: { date: 'asc' },
    });
    let atlRunning = 0;
    const series = [];
    for (const row of rows) {
        atlRunning = stepEwma(atlRunning, row.runningTss || 0, ATL_TIME_CONSTANT);
        if (row.date >= cutoff) series.push({ row, atlRunning });
    }
    return series;
}
