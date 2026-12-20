/**
 * Permission-gated AI Coach tool registry.
 *
 * Every tool is strictly scoped to `userId`, respects `UserAiSettings` privacy toggles,
 * fences user-authored fields with `fenceUntrusted`, and computes stream-derived splits,
 * running Pa:HR decoupling, and offline city locations on demand when older rows lack them.
 */

import pLimit from 'p-limit';
import { isValidIsoDate } from '@/lib/readiness/serialization';
import { prisma } from '@/lib/db';
import { DAY_MS } from '@/lib/constants';
import { fenceUntrusted } from '@/lib/ai/prompts';
import type { AiToolDefinition } from '@/lib/ai/providers';
import {
    calculateRunningAerobicDecoupling,
    compareTwoActivities,
    computeStreamSplits,
    formatPaceSecPerKm,
    parseActivityStreams,
    type ActivityComparisonResult,
} from '@/lib/metrics/runningAnalytics';
import {
    classifyTerrain,
    extractStartLatLng,
    offlineReverseGeocode,
} from '@/lib/metrics/offlineGeocode';
import { calculateAerobicDecoupling, calculateEfficiencyFactor, calculateNormalizedPower } from '@/lib/metrics/power';
import type { Prisma, UserAiSettings } from '@/generated/prisma/client';
import { ActivityType } from '@/generated/prisma/client';
import { previewPlanChange } from '@/lib/plans/plan-change';
import { healthDataConsentWithdrawn, HEALTH_DATA_WITHDRAWN_MESSAGE } from '@/lib/health/consent-gate';
import { lockHealthDataUser } from '@/lib/readiness/write';

export interface CoachVisualCard {
    type: 'workout_comparison' | 'decoupling_trends' | 'plan_change_proposal' | 'advanced_plan_editor' | 'plan_draft_proposal';
    data: Record<string, unknown>;
}

export interface ToolExecutionContext {
    userId: string;
    settings: UserAiSettings;
    diaryTransaction?: Prisma.TransactionClient;
    clientLocalDate?: string;
}

export interface ToolExecutionOutput {
    result: Record<string, unknown>;
    card?: CoachVisualCard;
    widgetMarker?: string;
}

const VALID_SPORT_FILTERS = new Set<string>(Object.values(ActivityType));
const MAX_LAZY_STREAM_BACKFILL = 15;
const lazyDbLimit = pLimit(3);

function clampString(val: string | null | undefined, maxLen = 200): string | null {
    if (!val) return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

const VALID_MEAL_TYPES = new Set(['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK']);

function getEffectiveDateString(dateArg?: unknown, clientLocalDate?: string): string {
    if (typeof dateArg === 'string' && isValidIsoDate(dateArg)) {
        return dateArg;
    }
    if (clientLocalDate && isValidIsoDate(clientLocalDate)) {
        return clientLocalDate;
    }
    return new Date().toISOString().split('T')[0];
}

function finiteBoundedInt(val: unknown, fallback: number, min: number, max: number): number {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(Math.max(min, Math.round(val)), max);
}

function finiteNonNegative(val: unknown, max: number): number {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, max);
}

function mealArguments(args: Record<string, unknown>, clientLocalDate?: string) {
    const mealName = clampString(typeof args.name === 'string' ? args.name : 'Logged Meal', 120) || 'Logged Meal';
    const calories = finiteNonNegative(args.calories, 10000);
    const protein = finiteNonNegative(args.protein, 1000);
    const carbs = finiteNonNegative(args.carbs, 1000);
    const fats = finiteNonNegative(args.fats, 1000);
    const rawMealType = typeof args.mealType === 'string' ? args.mealType.trim().toUpperCase() : 'SNACK';
    const mealType = VALID_MEAL_TYPES.has(rawMealType) ? rawMealType : 'SNACK';
    const dateStr = getEffectiveDateString(args.date, clientLocalDate);
    return { mealName, calories, protein, carbs, fats, mealType, dateStr };
}

export function diaryWriteKey(name: 'log_meal' | 'log_water', args: Record<string, unknown>, clientLocalDate?: string) {
    return name + JSON.stringify(name === 'log_meal'
        ? mealArguments(args, clientLocalDate)
        : [getEffectiveDateString(args.date, clientLocalDate), Math.min(Math.round(Number(args.amountMl)), 10000)]);
}

function safeWidgetJson(payload: Record<string, unknown>): string {
    return JSON.stringify(payload).replace(/-->/g, '--\\u003e');
}

function stripHeartRateFromStreams(streams: unknown): unknown {
    if (!streams || typeof streams !== 'object' || Array.isArray(streams)) return streams;
    const copy = { ...(streams as Record<string, unknown>) };
    delete copy.heartrate;
    return copy;
}

export function getToolProgressLabel(name: string, args?: Record<string, unknown>): string {
    switch (name) {
        case 'search_activities':
            return args?.location
                ? `Searching activities near ${String(args.location).slice(0, 30)}…`
                : args?.query
                    ? `Searching activities for "${String(args.query).slice(0, 30)}"…`
                    : 'Searching activity history…';
        case 'get_activity_detail':
            return 'Inspecting workout splits & telemetry…';
        case 'compare_activities':
            return 'Comparing workouts split-by-split…';
        case 'get_decoupling_trends':
            return `Calculating ${args?.sport === 'RIDE' ? 'cycling' : 'running'} aerobic decoupling trends…`;
        case 'get_fitness_and_readiness_trends':
            return 'Analyzing CTL/ATL & readiness trends…';
        case 'get_training_plan':
            return 'Checking training plan & race goals…';
        case 'propose_plan_change':
            return 'Drafting a safe training plan adjustment…';
        case 'propose_new_plan':
            return 'Drafting a new training plan blueprint…';
        case 'log_meal':
            return 'Logging meal to nutrition diary…';
        case 'log_water':
            return 'Logging water intake…';
        default:
            return `Running ${name}…`;
    }
}

/**
 * Build the list of tool definitions allowed for this user's privacy settings.
 */
export function getAllowedToolsForUser(settings: UserAiSettings): AiToolDefinition[] {
    const tools: AiToolDefinition[] = [];

    if (settings.accessActivityHistory) {
        tools.push(
            {
                name: 'search_activities',
                description:
                    'Search the athlete’s past workouts by date range, sport type (RUN, RIDE, VIRTUAL_RIDE, SWIM, WALK, HIKE, WORKOUT), keyword/name, city/location, distance range, or training type. Use this to find activity IDs before calling get_activity_detail or compare_activities, or to answer "where did I run" questions.',
                parameters: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'Optional keyword to match activity name or description' },
                        sport: { type: 'string', description: 'Optional sport filter: RUN, RIDE, VIRTUAL_RIDE, SWIM, WALK, HIKE, WORKOUT' },
                        location: { type: 'string', description: 'Optional city or country substring (e.g. "Cluj", "Munich", "RO", "DE")' },
                        startDate: { type: 'string', description: 'Optional inclusive start date YYYY-MM-DD' },
                        endDate: { type: 'string', description: 'Optional inclusive end date YYYY-MM-DD' },
                        minDistanceKm: { type: 'number', description: 'Optional minimum distance in km' },
                        maxDistanceKm: { type: 'number', description: 'Optional maximum distance in km' },
                        limit: { type: 'number', description: 'Max results to return (default 15, max 25)' },
                    },
                },
            },
            {
                name: 'get_activity_detail',
                description:
                    'Get full telemetry for one workout by activityId: pace, GAP, HR zones, power/NP/IF, aerobic decoupling (Pa:HR or Pw:HR), efficiency factor, first-half vs second-half drift, city/location, terrain, and stream-derived per-km splits.',
                parameters: {
                    type: 'object',
                    properties: {
                        activityId: { type: 'string', description: 'Exact RunFlow activity ID' },
                        includeSplits: { type: 'boolean', description: 'Include per-km splits computed from streams (default true)' },
                    },
                    required: ['activityId'],
                },
            },
            {
                name: 'compare_activities',
                description:
                    'Perform a structured one-to-one comparison between two workouts (activityIdA vs activityIdB): pace delta, HR delta, HR-at-same-pace efficiency shift, aerobic decoupling delta, elevation, HR zone shift, and aligned split-by-split comparison.',
                parameters: {
                    type: 'object',
                    properties: {
                        activityIdA: { type: 'string', description: 'Primary/newer activity ID' },
                        activityIdB: { type: 'string', description: 'Baseline/past activity ID to compare against' },
                    },
                    required: ['activityIdA', 'activityIdB'],
                },
            }
        );

        if (settings.accessHeartRateData) {
            tools.push({
                name: 'get_decoupling_trends',
                description:
                    'Compute overall aerobic decoupling (Pa:HR for RUN, Pw:HR for RIDE) and efficiency factor trends over time across steady-state workouts. Always specify sport ("RUN" or "RIDE") so units are never mixed.',
                parameters: {
                    type: 'object',
                    properties: {
                        sport: { type: 'string', enum: ['RUN', 'RIDE'], description: 'Sport to analyze: RUN (Pa:HR) or RIDE (Pw:HR)' },
                        days: { type: 'number', description: 'Lookback window in days (default 90, max 365)' },
                        minDurationMin: { type: 'number', description: 'Minimum workout duration in minutes (default 25)' },
                    },
                    required: ['sport'],
                },
            });
        }
    }

    if (settings.accessFitnessMetrics || settings.accessBiometrics) {
        tools.push({
            name: 'get_fitness_and_readiness_trends',
            description:
                'Retrieve multi-week training load (CTL, ATL, TSB for running and cycling), weekly volume by sport, and physiological recovery trends (readiness score, HRV, resting HR, sleep hours).',
            parameters: {
                type: 'object',
                properties: {
                    days: { type: 'number', description: 'Lookback window in days (default 28, max 180)' },
                },
            },
        });
    }

    if (settings.accessTrainingPlan || settings.accessGoals) {
        tools.push({
            name: 'get_training_plan',
            description:
                'Retrieve active race goals, upcoming scheduled workouts, and recent workout completion/compliance.',
            parameters: {
                type: 'object',
                properties: {
                    daysAhead: { type: 'number', description: 'Upcoming days to include (default 14, max 60)' },
                    daysBack: { type: 'number', description: 'Past days to check completion (default 7, max 30)' },
                },
            },
        });
    }

    if (settings.accessNutritionLogs) {
        tools.push(
            {
                name: 'log_meal',
                description:
                    'Log a meal or food item to the user’s nutrition diary when the user explicitly asks to log food or a meal.',
                parameters: {
                    type: 'object',
                    properties: {
                        name: { type: 'string', description: 'Short descriptive meal name' },
                        calories: { type: 'number', description: 'Estimated total kcal' },
                        protein: { type: 'number', description: 'Protein in grams' },
                        carbs: { type: 'number', description: 'Carbohydrates in grams' },
                        fats: { type: 'number', description: 'Fats in grams' },
                        mealType: { type: 'string', enum: ['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK'], description: 'Meal category' },
                        date: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today)' },
                    },
                    required: ['name', 'calories', 'protein', 'carbs', 'fats'],
                },
            },
            {
                name: 'log_water',
                description: 'Log water intake in milliliters when the user explicitly asks to log water or hydration.',
                parameters: {
                    type: 'object',
                    properties: {
                        amountMl: { type: 'number', description: 'Water amount in milliliters (e.g. 500)' },
                        date: { type: 'string', description: 'Optional YYYY-MM-DD local date (defaults to today)' },
                    },
                    required: ['amountMl'],
                },
            }
        );
    }

    if (settings.accessGoals && settings.accessTrainingPlan) {
        tools.push({
            name: 'propose_plan_change',
            description:
                'Propose a safe, reviewable adjustment to the athlete\'s active training plan (ADD new workouts, MODIFY workout contents/targets/structuredSteps/date, MOVE a workout to another YYYY-MM-DD date, REDUCE a time-based workout\'s targetDurationSeconds, or DELETE workouts — up to 14 operations). Does NOT modify the plan immediately—returns an interactive Approve/Undo card for the user. Call get_training_plan first to obtain exact goalId and workoutId values. For mass adaptations (>14 operations or full multi-week block rewrites), direct the athlete to the Advanced Plan Editor using the goal\'s editorUrl link.',
            parameters: {
                type: 'object',
                properties: {
                    goalId: { type: 'string', description: 'Active goal ID from get_training_plan' },
                    reason: { type: 'string', description: 'Brief athlete-facing explanation for this adjustment' },
                    operations: {
                        type: 'array',
                        description: 'List of ADD, MODIFY, MOVE, REDUCE, or DELETE operations (max 14 inline)',
                        items: {
                            type: 'object',
                            properties: {
                                type: { type: 'string', enum: ['ADD', 'MODIFY', 'MOVE', 'REDUCE', 'DELETE'] },
                                workoutId: { type: 'string', description: 'Existing workout ID (required for MODIFY, MOVE, REDUCE, DELETE)' },
                                scheduledDate: { type: 'string', description: 'Target YYYY-MM-DD date (required for ADD and MOVE; optional for MODIFY)' },
                                workoutType: { type: 'string', description: 'WorkoutType enum e.g. EASY, LONG_RUN, TEMPO, INTERVALS, FARTLEK, RECOVERY, RIDE, LONG_RIDE, RIDE_INTERVALS, SWIM, STRENGTH, REST' },
                                customName: { type: 'string', description: 'Short display title for the workout' },
                                description: { type: 'string', description: 'Workout content / interval breakdown' },
                                notes: { type: 'string', description: 'Optional coaching notes' },
                                phase: { type: 'string', description: 'Optional phase: BASE, BUILD, PEAK, TAPER, RACE_WEEK, RECOVERY' },
                                targetDistance: { type: 'number', description: 'Target distance in meters (for ADD/MODIFY)' },
                                targetDuration: { type: 'number', description: 'Target duration in seconds (for ADD/MODIFY)' },
                                targetDurationSeconds: { type: 'number', description: 'Reduced target duration in seconds (for REDUCE)' },
                                targetFtpPercent: { type: 'number', description: 'Target %FTP for cycling (20-250)' },
                                targetPaceMin: { type: 'number', description: 'Faster pace bound in sec/km (60-1800)' },
                                targetPaceMax: { type: 'number', description: 'Slower pace bound in sec/km (60-1800)' },
                                targetHrZone: { type: 'number', description: 'Target heart rate zone (1-6)' },
                                structuredSteps: { type: 'object', description: 'Optional StructuredWorkoutV2 object ({ version: 2, source: "editor", steps: [...] })' },
                            },
                            required: ['type'],
                        },
                    },
                },
                required: ['goalId', 'operations'],
            },
        });

        tools.push({
            name: 'propose_new_plan',
            description:
                'Present a structured new training plan blueprint card while brainstorming a new race, season block, or training plan with the athlete. Use whenever the athlete asks to brainstorm, design, or start a new plan (even if they already have an active plan or have no plan yet). Does NOT overwrite any active plan—shows a visual blueprint card with a direct link to the Plan Generator.',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: 'Proposed plan name (e.g. "Autumn Half Marathon Sub-1:35")' },
                    sport: { type: 'string', enum: ['RUN', 'BIKE', 'TRIATHLON', 'SWIM', 'OTHER'], description: 'Primary sport' },
                    raceType: { type: 'string', description: 'Event or block type (e.g. HALF_MARATHON, MARATHON, TEN_K, FIVE_K, 70.3, BASE_BUILD)' },
                    raceDate: { type: 'string', description: 'Optional target race date YYYY-MM-DD' },
                    weeks: { type: 'number', description: 'Total plan duration in weeks (e.g. 12)' },
                    weeklyVolumeHint: { type: 'string', description: 'Target weekly volume/hours summary (e.g. "45-60 km/wk" or "8-10 hrs/wk")' },
                    method: { type: 'string', description: 'Recommended methodology (e.g. "80/20 Polarized", "Daniels 2Q", "Sweet Spot Base")' },
                    phases: {
                        type: 'array',
                        description: 'High-level phase breakdown',
                        items: {
                            type: 'object',
                            properties: {
                                name: { type: 'string' },
                                weeks: { type: 'number' },
                                focus: { type: 'string' },
                            },
                            required: ['name'],
                        },
                    },
                    sampleWeek: {
                        type: 'array',
                        description: 'Representative weekly template (up to 7 entries)',
                        items: { type: 'string' },
                    },
                    rationale: { type: 'string', description: 'Why this structure fits the athlete\'s current fitness and goals' },
                },
                required: ['name', 'sport', 'rationale'],
            },
        });
    }

    return tools;
}

/**
 * Resolve & lazily cache locationLabel and aerobicDecoupling for an activity row if missing.
 */
async function ensureDerivedMetrics(activity: {
    id: string;
    type: string;
    distance: number;
    totalElevation: number | null;
    averageHr: number | null;
    averageWatts: number | null;
    weightedAverageWatts: number | null;
    aerobicDecoupling: number | null;
    efficiencyFactor: number | null;
    locationLabel: string | null;
    streams?: unknown;
    rawJson?: unknown;
}): Promise<{
    aerobicDecoupling: number | null;
    efficiencyFactor: number | null;
    locationLabel: string | null;
}> {
    let decoupling = activity.aerobicDecoupling;
    let ef = activity.efficiencyFactor;
    let loc = activity.locationLabel;
    const updates: Record<string, unknown> = {};

    if (!loc && (activity.rawJson || activity.streams)) {
        const resolved = offlineReverseGeocode(
            extractStartLatLng({ rawJson: activity.rawJson, streams: activity.streams })
        );
        if (resolved) {
            loc = resolved;
            updates.locationLabel = resolved;
        }
    }

    if (decoupling === null && activity.streams) {
        const isRide = activity.type === 'RIDE' || activity.type === 'VIRTUAL_RIDE';
        if (isRide) {
            const parsed = parseActivityStreams(activity.streams);
            if (parsed?.watts && parsed.heartrate && parsed.time) {
                const d = calculateAerobicDecoupling(parsed.watts, parsed.heartrate, parsed.time);
                if (d !== null) {
                    decoupling = d;
                    updates.aerobicDecoupling = d;
                }
                if (ef === null && activity.averageHr && activity.averageHr > 0) {
                    const np = calculateNormalizedPower(parsed.watts, parsed.time, activity.weightedAverageWatts, activity.averageWatts);
                    if (np) {
                        const computedEf = calculateEfficiencyFactor(np, activity.averageHr);
                        if (computedEf !== null) {
                            ef = computedEf;
                            updates.efficiencyFactor = computedEf;
                        }
                    }
                }
            }
        } else if (activity.type === 'RUN') {
            const runDrift = calculateRunningAerobicDecoupling(activity.streams, {
                totalElevationM: activity.totalElevation,
                distanceM: activity.distance,
            });
            if (runDrift) {
                decoupling = runDrift.decouplingPct;
                updates.aerobicDecoupling = runDrift.decouplingPct;
                if (ef === null) {
                    ef = runDrift.efficiencyFactor;
                    updates.efficiencyFactor = runDrift.efficiencyFactor;
                }
            }
        }
    }

    if (Object.keys(updates).length > 0) {
        // Fire-and-forget bounded DB cache write so future calls are instant
        void lazyDbLimit(() =>
            prisma.activity.update({
                where: { id: activity.id },
                data: updates,
            }).catch(() => undefined)
        );
    }

    return { aerobicDecoupling: decoupling, efficiencyFactor: ef, locationLabel: loc };
}

/**
 * Execute a single tool call with strict userId scoping & permission enforcement.
 */
export async function executeCoachTool(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolExecutionContext
): Promise<ToolExecutionOutput> {
    const { userId, settings, clientLocalDate, diaryTransaction } = ctx;
    const write = <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) =>
        diaryTransaction ? run(diaryTransaction) : prisma.$transaction(run);

    switch (name) {
        case 'search_activities': {
            if (!settings.accessActivityHistory) {
                return { result: { error: 'Activity history access is disabled in AI Settings.' } };
            }
            const requestedLimit = finiteBoundedInt(args.limit, 15, 1, 25);
            const where: Record<string, unknown> = { userId };

            // Enforce accessAllActivities gate for lookbacks > 30 days
            const thirtyDaysAgo = new Date(Date.now() - 30 * DAY_MS);
            let startDateObj: Date | undefined;
            if (typeof args.startDate === 'string' && !Number.isNaN(Date.parse(args.startDate))) {
                startDateObj = new Date(args.startDate);
            }
            if (!settings.accessAllActivities) {
                startDateObj = startDateObj && startDateObj > thirtyDaysAgo ? startDateObj : thirtyDaysAgo;
            }
            const dateFilter: Record<string, Date> = {};
            if (startDateObj) dateFilter.gte = startDateObj;
            if (typeof args.endDate === 'string' && !Number.isNaN(Date.parse(args.endDate))) {
                const endD = new Date(args.endDate);
                endD.setUTCHours(23, 59, 59, 999);
                dateFilter.lte = endD;
            }
            if (Object.keys(dateFilter).length > 0) {
                where.startDate = dateFilter;
            }

            if (typeof args.sport === 'string' && VALID_SPORT_FILTERS.has(args.sport.toUpperCase())) {
                where.type = args.sport.toUpperCase();
            }
            if (typeof args.query === 'string' && args.query.trim()) {
                const q = args.query.trim().slice(0, 80);
                where.OR = [
                    { name: { contains: q, mode: 'insensitive' } },
                    { description: { contains: q, mode: 'insensitive' } },
                ];
            }
            const hasMinDist = typeof args.minDistanceKm === 'number' && Number.isFinite(args.minDistanceKm) && args.minDistanceKm >= 0;
            const hasMaxDist = typeof args.maxDistanceKm === 'number' && Number.isFinite(args.maxDistanceKm) && args.maxDistanceKm >= 0;
            if (hasMinDist || hasMaxDist) {
                const distFilter: Record<string, number> = {};
                if (hasMinDist) distFilter.gte = Math.min(args.minDistanceKm as number, 1000) * 1000;
                if (hasMaxDist) distFilter.lte = Math.min(args.maxDistanceKm as number, 1000) * 1000;
                where.distance = distFilter;
            }

            const locationQuery = typeof args.location === 'string' ? args.location.trim().toLowerCase() : '';

            const rows = await prisma.activity.findMany({
                where,
                orderBy: { startDate: 'desc' },
                take: locationQuery ? 60 : requestedLimit,
                select: {
                    id: true,
                    name: true,
                    type: true,
                    startDate: true,
                    distance: true,
                    movingTime: true,
                    averageSpeed: true,
                    averageHr: true,
                    maxHr: true,
                    totalElevation: true,
                    runningTss: true,
                    bikeTss: true,
                    trimp: true,
                    aerobicDecoupling: true,
                    efficiencyFactor: true,
                    locationLabel: true,
                    trainingType: true,
                    rawJson: true,
                },
            });

            // Lazily resolve locationLabel from rawJson.start_latlng for rows missing it
            const enriched = await Promise.all(
                rows.map(async (r) => {
                    let loc = r.locationLabel;
                    if (!loc && r.rawJson) {
                        loc = offlineReverseGeocode(extractStartLatLng({ rawJson: r.rawJson }));
                        if (loc) {
                            const finalLoc = loc;
                            void lazyDbLimit(() =>
                                prisma.activity.update({ where: { id: r.id }, data: { locationLabel: finalLoc } }).catch(() => undefined)
                            );
                        }
                    }
                    return { ...r, locationLabel: loc };
                })
            );

            const filtered = locationQuery
                ? enriched.filter((r) => (r.locationLabel || '').toLowerCase().includes(locationQuery)).slice(0, requestedLimit)
                : enriched.slice(0, requestedLimit);

            return {
                result: {
                    count: filtered.length,
                    activities: filtered.map((a) => {
                        const paceSec = a.distance > 0 ? a.movingTime / (a.distance / 1000) : null;
                        return {
                            id: a.id,
                            date: a.startDate.toISOString().slice(0, 10),
                            name: fenceUntrusted(clampString(a.name, 80) || 'Untitled'),
                            type: a.type,
                            trainingType: a.trainingType,
                            distanceKm: Math.round((a.distance / 1000) * 100) / 100,
                            durationMin: Math.round((a.movingTime / 60) * 10) / 10,
                            pace: formatPaceSecPerKm(paceSec),
                            avgHr: settings.accessHeartRateData && a.averageHr ? Math.round(a.averageHr) : null,
                            maxHr: settings.accessHeartRateData && a.maxHr ? Math.round(a.maxHr) : null,
                            elevGainM: Math.round(a.totalElevation ?? 0),
                            terrain: classifyTerrain(a.totalElevation, a.distance),
                            location: a.locationLabel,
                            aerobicDecouplingPct: settings.accessHeartRateData ? a.aerobicDecoupling : null,
                            efficiencyFactor: settings.accessHeartRateData ? a.efficiencyFactor : null,
                            tss: Math.round(a.runningTss ?? a.bikeTss ?? (settings.accessHeartRateData ? a.trimp : null) ?? 0) || null,
                        };
                    }),
                },
            };
        }

        case 'get_activity_detail': {
            if (!settings.accessActivityHistory) {
                return { result: { error: 'Activity history access is disabled in AI Settings.' } };
            }
            const activityId = typeof args.activityId === 'string' ? args.activityId.trim() : '';
            if (!activityId) return { result: { error: 'Missing required activityId.' } };

            const thirtyDaysAgo = new Date(Date.now() - 30 * DAY_MS);
            const act = await prisma.activity.findFirst({
                where: {
                    id: activityId,
                    userId,
                    ...(!settings.accessAllActivities ? { startDate: { gte: thirtyDaysAgo } } : {}),
                },
            });
            if (!act) return { result: { error: 'Activity not found or outside allowed history window.' } };

            const derived = await ensureDerivedMetrics(act);
            const includeSplits = args.includeSplits !== false;
            const safeStreams = settings.accessHeartRateData ? act.streams : stripHeartRateFromStreams(act.streams);
            const splits = includeSplits ? computeStreamSplits(safeStreams, 1000, 35) : [];
            const halfSplitDrift =
                settings.accessHeartRateData && act.type === 'RUN'
                    ? calculateRunningAerobicDecoupling(act.streams, {
                          totalElevationM: act.totalElevation,
                          distanceM: act.distance,
                      })
                    : null;

            const paceSec = act.distance > 0 ? act.movingTime / (act.distance / 1000) : null;
            const hrZones = settings.accessHeartRateData
                ? [
                      act.hrZone1Time,
                      act.hrZone2Time,
                      act.hrZone3Time,
                      act.hrZone4Time,
                      act.hrZone5Time,
                      act.hrZone6Time,
                      act.hrZone7Time,
                  ].map((s, idx) => ({ zone: `Z${idx + 1}`, minutes: Math.round((s || 0) / 60) }))
                : null;

            return {
                result: {
                    id: act.id,
                    date: act.startDate.toISOString().slice(0, 10),
                    name: fenceUntrusted(clampString(act.name, 100) || 'Untitled'),
                    description: act.description ? fenceUntrusted(clampString(act.description, 250) || '') : null,
                    type: act.type,
                    trainingType: act.trainingType,
                    location: derived.locationLabel,
                    timezone: act.timezone,
                    terrain: classifyTerrain(act.totalElevation, act.distance),
                    distanceKm: Math.round((act.distance / 1000) * 100) / 100,
                    durationMin: Math.round((act.movingTime / 60) * 10) / 10,
                    avgPace: formatPaceSecPerKm(paceSec),
                    gapPace: act.gradeAdjustedSpeed ? formatPaceSecPerKm(1000 / act.gradeAdjustedSpeed) : null,
                    avgHr: settings.accessHeartRateData && act.averageHr ? Math.round(act.averageHr) : null,
                    maxHr: settings.accessHeartRateData && act.maxHr ? Math.round(act.maxHr) : null,
                    elevGainM: Math.round(act.totalElevation ?? 0),
                    elevHighM: act.elevHigh ? Math.round(act.elevHigh) : null,
                    elevLowM: act.elevLow ? Math.round(act.elevLow) : null,
                    avgCadence: act.averageCadence ? Math.round(act.averageCadence) : null,
                    averageWatts: act.averageWatts ? Math.round(act.averageWatts) : null,
                    npWatts: act.npWatts ? Math.round(act.npWatts) : null,
                    intensityFactor: act.intensityFactor,
                    tss: Math.round(act.runningTss ?? act.bikeTss ?? (settings.accessHeartRateData ? act.trimp : null) ?? 0) || null,
                    aerobicDecouplingPct: settings.accessHeartRateData ? derived.aerobicDecoupling : null,
                    efficiencyFactor: settings.accessHeartRateData ? derived.efficiencyFactor : null,
                    efficiencyUnit: act.type === 'RIDE' || act.type === 'VIRTUAL_RIDE' ? 'W/bpm' : 'm/min/bpm',
                    halfSplitDrift,
                    hrZones,
                    splits: splits.map((sp) => ({
                        km: sp.km,
                        pace: formatPaceSecPerKm(sp.paceSecPerKm),
                        paceSecPerKm: sp.paceSecPerKm,
                        avgHr: settings.accessHeartRateData ? sp.avgHr : null,
                        elevGainM: sp.elevGainM,
                        avgWatts: sp.avgWatts,
                    })),
                },
            };
        }

        case 'compare_activities': {
            if (!settings.accessActivityHistory) {
                return { result: { error: 'Activity history access is disabled in AI Settings.' } };
            }
            const idA = typeof args.activityIdA === 'string' ? args.activityIdA.trim() : '';
            const idB = typeof args.activityIdB === 'string' ? args.activityIdB.trim() : '';
            if (!idA || !idB) return { result: { error: 'Both activityIdA and activityIdB are required.' } };

            const thirtyDaysAgo = new Date(Date.now() - 30 * DAY_MS);
            const historyWindowFilter = !settings.accessAllActivities ? { startDate: { gte: thirtyDaysAgo } } : {};
            const [actA, actB] = await Promise.all([
                prisma.activity.findFirst({ where: { id: idA, userId, ...historyWindowFilter } }),
                prisma.activity.findFirst({ where: { id: idB, userId, ...historyWindowFilter } }),
            ]);
            if (!actA || !actB) {
                return { result: { error: !actA ? `Activity ${idA} not found or outside allowed history window.` : `Activity ${idB} not found or outside allowed history window.` } };
            }

            const [derA, derB] = await Promise.all([ensureDerivedMetrics(actA), ensureDerivedMetrics(actB)]);
            const allowHr = Boolean(settings.accessHeartRateData);
            const sanitizeForCompare = (act: typeof actA, der: typeof derA) => ({
                ...act,
                streams: allowHr ? act.streams : stripHeartRateFromStreams(act.streams),
                aerobicDecoupling: allowHr ? der.aerobicDecoupling : null,
                efficiencyFactor: allowHr ? der.efficiencyFactor : null,
                averageHr: allowHr ? act.averageHr : null,
                maxHr: allowHr ? act.maxHr : null,
                hrZone1Time: allowHr ? act.hrZone1Time : null,
                hrZone2Time: allowHr ? act.hrZone2Time : null,
                hrZone3Time: allowHr ? act.hrZone3Time : null,
                hrZone4Time: allowHr ? act.hrZone4Time : null,
                hrZone5Time: allowHr ? act.hrZone5Time : null,
                hrZone6Time: allowHr ? act.hrZone6Time : null,
                hrZone7Time: allowHr ? act.hrZone7Time : null,
                locationLabel: der.locationLabel,
            });
            const comparison: ActivityComparisonResult = compareTwoActivities(
                sanitizeForCompare(actA, derA),
                sanitizeForCompare(actB, derB)
            );

            // Fence names before returning to LLM
            const fencedComparison = {
                ...comparison,
                activityA: { ...comparison.activityA, name: fenceUntrusted(clampString(comparison.activityA.name, 80) || 'Workout A') },
                activityB: { ...comparison.activityB, name: fenceUntrusted(clampString(comparison.activityB.name, 80) || 'Workout B') },
            };

            return {
                result: fencedComparison as unknown as Record<string, unknown>,
                card: {
                    type: 'workout_comparison',
                    data: {
                        activityA: {
                            id: comparison.activityA.id,
                            name: clampString(comparison.activityA.name, 60) || 'Workout A',
                            date: comparison.activityA.date,
                            locationLabel: comparison.activityA.locationLabel,
                            distanceKm: comparison.activityA.distanceKm,
                            durationMin: comparison.activityA.durationMin,
                            avgPaceFormatted: comparison.activityA.avgPaceFormatted,
                            avgHr: comparison.activityA.avgHr,
                            aerobicDecoupling: comparison.activityA.aerobicDecoupling,
                            elevGainM: comparison.activityA.elevGainM,
                        },
                        activityB: {
                            id: comparison.activityB.id,
                            name: clampString(comparison.activityB.name, 60) || 'Workout B',
                            date: comparison.activityB.date,
                            locationLabel: comparison.activityB.locationLabel,
                            distanceKm: comparison.activityB.distanceKm,
                            durationMin: comparison.activityB.durationMin,
                            avgPaceFormatted: comparison.activityB.avgPaceFormatted,
                            avgHr: comparison.activityB.avgHr,
                            aerobicDecoupling: comparison.activityB.aerobicDecoupling,
                            elevGainM: comparison.activityB.elevGainM,
                        },
                        deltas: comparison.deltas,
                        splitComparisons: comparison.splitComparisons.slice(0, 25),
                    },
                },
            };
        }

        case 'get_decoupling_trends': {
            if (!settings.accessActivityHistory || !settings.accessHeartRateData) {
                return { result: { error: 'Activity history and heart rate access are required for decoupling trends.' } };
            }
            const sport = args.sport === 'RIDE' ? 'RIDE' : 'RUN';
            const maxDays = settings.accessAllActivities ? 365 : 30;
            const days = finiteBoundedInt(args.days, Math.min(90, maxDays), 7, maxDays);
            const minDurSec = finiteBoundedInt(args.minDurationMin, 25, 15, 720) * 60;
            const since = new Date(Date.now() - days * DAY_MS);

            // Phase 1: Scalar-only query (no streams/rawJson) to avoid OOM
            const sportTypes: ActivityType[] = sport === 'RIDE' ? [ActivityType.RIDE, ActivityType.VIRTUAL_RIDE] : [ActivityType.RUN];
            const rows = await prisma.activity.findMany({
                where: {
                    userId,
                    type: { in: sportTypes },
                    startDate: { gte: since },
                    movingTime: { gte: minDurSec },
                    hasHeartrate: true,
                },
                orderBy: { startDate: 'desc' },
                take: 100,
                select: {
                    id: true,
                    name: true,
                    type: true,
                    startDate: true,
                    distance: true,
                    movingTime: true,
                    averageHr: true,
                    totalElevation: true,
                    averageWatts: true,
                    weightedAverageWatts: true,
                    aerobicDecoupling: true,
                    efficiencyFactor: true,
                    locationLabel: true,
                },
            });

            // Phase 2: Lazily compute decoupling for up to MAX_LAZY_STREAM_BACKFILL missing rows
            const missingIds = rows.filter((r) => r.aerobicDecoupling === null).slice(0, MAX_LAZY_STREAM_BACKFILL).map((r) => r.id);
            const backfilledMap = new Map<string, { aerobicDecoupling: number | null; efficiencyFactor: number | null }>();

            if (missingIds.length > 0) {
                const streamRows = await prisma.activity.findMany({
                    where: { id: { in: missingIds }, userId },
                    select: {
                        id: true,
                        type: true,
                        distance: true,
                        totalElevation: true,
                        averageHr: true,
                        averageWatts: true,
                        weightedAverageWatts: true,
                        aerobicDecoupling: true,
                        efficiencyFactor: true,
                        locationLabel: true,
                        streams: true,
                    },
                });
                for (const sr of streamRows) {
                    const derived = await ensureDerivedMetrics(sr);
                    backfilledMap.set(sr.id, {
                        aerobicDecoupling: derived.aerobicDecoupling,
                        efficiencyFactor: derived.efficiencyFactor,
                    });
                }
            }

            const points = rows
                .map((r) => {
                    const bf = backfilledMap.get(r.id);
                    const decoupling = r.aerobicDecoupling ?? bf?.aerobicDecoupling ?? null;
                    const ef = r.efficiencyFactor ?? bf?.efficiencyFactor ?? null;
                    return {
                        id: r.id,
                        date: r.startDate.toISOString().slice(0, 10),
                        name: clampString(r.name, 50) || 'Workout',
                        distanceKm: Math.round((r.distance / 1000) * 10) / 10,
                        durationMin: Math.round(r.movingTime / 60),
                        avgHr: r.averageHr ? Math.round(r.averageHr) : null,
                        decouplingPct: decoupling !== null ? Math.round(decoupling * 10) / 10 : null,
                        efficiencyFactor: ef !== null ? Math.round(ef * 100) / 100 : null,
                    };
                })
                .filter((p): p is typeof p & { decouplingPct: number } => p.decouplingPct !== null)
                .reverse(); // chronological

            if (points.length === 0) {
                return {
                    result: {
                        sport,
                        days,
                        sampleCount: 0,
                        note: 'No steady-state workouts with heart rate and speed/power streams found in this window.',
                    },
                };
            }

            const avgDecoupling = Math.round((points.reduce((s, p) => s + p.decouplingPct, 0) / points.length) * 10) / 10;
            const efPoints = points.filter((p) => p.efficiencyFactor !== null);
            const avgEf = efPoints.length > 0
                ? Math.round((efPoints.reduce((s, p) => s + (p.efficiencyFactor || 0), 0) / efPoints.length) * 100) / 100
                : null;
            const mid = Math.floor(points.length / 2);
            const earlyAvg = mid > 0 ? points.slice(0, mid).reduce((s, p) => s + p.decouplingPct, 0) / mid : avgDecoupling;
            const recentAvg = points.slice(mid).reduce((s, p) => s + p.decouplingPct, 0) / (points.length - mid);
            const trendDeltaPct = Math.round((recentAvg - earlyAvg) * 10) / 10;

            return {
                result: {
                    sport,
                    efficiencyUnit: sport === 'RIDE' ? 'W/bpm' : 'm/min/bpm',
                    days,
                    sampleCount: points.length,
                    avgDecouplingPct: avgDecoupling,
                    avgEfficiencyFactor: avgEf,
                    trendDeltaPct,
                    interpretation:
                        avgDecoupling <= 5
                            ? 'Strong aerobic durability (<=5% drift)'
                            : avgDecoupling <= 8
                                ? 'Moderate aerobic drift (5-8%)'
                                : 'Elevated aerobic drift (>8% — aerobic base or pacing opportunity)',
                    recentWorkouts: points.slice(-15).map((p) => ({
                        ...p,
                        name: fenceUntrusted(p.name),
                    })),
                },
                card: {
                    type: 'decoupling_trends',
                    data: {
                        sport,
                        days,
                        sampleCount: points.length,
                        avgDecouplingPct: avgDecoupling,
                        avgEfficiencyFactor: avgEf,
                        efficiencyUnit: sport === 'RIDE' ? 'W/bpm' : 'm/min/bpm',
                        trendDeltaPct,
                        points: points.slice(-20).map((p) => ({
                            date: p.date,
                            name: p.name,
                            decouplingPct: p.decouplingPct,
                            efficiencyFactor: p.efficiencyFactor,
                        })),
                    },
                },
            };
        }

        case 'get_fitness_and_readiness_trends': {
            const days = finiteBoundedInt(args.days, 28, 7, 180);
            const since = new Date(Date.now() - days * DAY_MS);

            const [fitnessRows, readinessRows] = await Promise.all([
                settings.accessFitnessMetrics
                    ? prisma.dailyFitness.findMany({
                          where: { userId, date: { gte: since } },
                          orderBy: { date: 'asc' },
                          select: { date: true, ctl: true, atl: true, tsb: true, ctlRunning: true, ctlBike: true, atlBike: true, tsbBike: true },
                      })
                    : Promise.resolve([]),
                settings.accessBiometrics
                    ? prisma.dailyReadinessRecord.findMany({
                          where: { userId, date: { gte: since } },
                          orderBy: { date: 'asc' },
                          select: { date: true, compositeScore: true, state: true, restingHr: true, hrvJson: true, sleepJson: true },
                      })
                    : Promise.resolve([]),
            ]);

            const latestFitness = fitnessRows[fitnessRows.length - 1];
            const firstFitness = fitnessRows[0];

            return {
                result: {
                    days,
                    fitness: latestFitness
                        ? {
                              latest: {
                                  date: latestFitness.date.toISOString().slice(0, 10),
                                  ctl: Math.round(latestFitness.ctl * 10) / 10,
                                  atl: Math.round(latestFitness.atl * 10) / 10,
                                  tsb: Math.round(latestFitness.tsb * 10) / 10,
                                  ctlRunning: Math.round(latestFitness.ctlRunning * 10) / 10,
                                  ctlBike: Math.round(latestFitness.ctlBike * 10) / 10,
                                  tsbBike: Math.round(latestFitness.tsbBike * 10) / 10,
                              },
                              ctlChangeOverWindow: firstFitness ? Math.round((latestFitness.ctl - firstFitness.ctl) * 10) / 10 : 0,
                          }
                        : null,
                    readiness: readinessRows.length > 0
                        ? (() => {
                              const latest = readinessRows[readinessRows.length - 1];
                              const hrvObj = latest.hrvJson as Record<string, unknown> | null;
                              const sleepObj = latest.sleepJson as Record<string, unknown> | null;
                              const hrvMs = typeof hrvObj?.todayHrv === 'number'
                                  ? hrvObj.todayHrv
                                  : typeof hrvObj?.rmssdMs === 'number'
                                      ? hrvObj.rmssdMs
                                      : null;
                              const sleepHours = typeof sleepObj?.durationMinutes === 'number' && sleepObj.durationMinutes > 0
                                  ? Math.round((sleepObj.durationMinutes / 60) * 10) / 10
                                  : null;
                              return {
                                  sampleCount: readinessRows.length,
                                  avgScore: Math.round(readinessRows.reduce((s, r) => s + r.compositeScore, 0) / readinessRows.length),
                                  latest: {
                                      date: latest.date.toISOString().slice(0, 10),
                                      score: Math.round(latest.compositeScore),
                                      state: latest.state,
                                      restingHr: settings.accessHeartRateData ? latest.restingHr : null,
                                      hrvMs,
                                      sleepHours,
                                  },
                              };
                          })()
                        : null,
                },
            };
        }

        case 'get_training_plan': {
            if (!settings.accessTrainingPlan && !settings.accessGoals) {
                return { result: { error: 'Training plan & goals access are disabled in AI Settings.' } };
            }
            const daysAhead = finiteBoundedInt(args.daysAhead, 14, 1, 60);
            const daysBack = finiteBoundedInt(args.daysBack, 7, 1, 30);
            const now = new Date();

            const [goals, workouts] = await Promise.all([
                settings.accessGoals
                    ? prisma.goal.findMany({ where: { userId, isActive: true, deletedAt: null } })
                    : Promise.resolve([]),
                settings.accessTrainingPlan
                    ? prisma.workout.findMany({
                          where: {
                              goal: { userId, isActive: true, deletedAt: null },
                              scheduledDate: {
                                  gte: new Date(now.getTime() - daysBack * DAY_MS),
                                  lte: new Date(now.getTime() + daysAhead * DAY_MS),
                              },
                          },
                          orderBy: { scheduledDate: 'asc' },
                          take: 40,
                      })
                    : Promise.resolve([]),
            ]);

            return {
                result: {
                    goals: goals.map((g) => ({
                        id: g.id,
                        name: fenceUntrusted(clampString(g.name, 80) || 'Goal'),
                        raceType: g.raceType,
                        raceDate: g.raceDate?.toISOString().slice(0, 10) ?? null,
                        targetTimeSec: g.targetTime,
                        currentVdot: g.currentVdot,
                        editorUrl: `/plan-advanced/${g.id}`,
                    })),
                    workouts: workouts.map((w) => ({
                        id: w.id,
                        goalId: w.goalId,
                        date: w.scheduledDate.toISOString().slice(0, 10),
                        type: w.workoutType,
                        description: fenceUntrusted(clampString(w.description, 150) || ''),
                        targetDistanceKm: w.targetDistance ? Math.round((w.targetDistance / 1000) * 10) / 10 : null,
                        targetDurationMin: w.targetDuration ? Math.round(w.targetDuration / 60) : null,
                        isCompleted: w.isCompleted,
                    })),
                },
            };
        }

        case 'propose_plan_change': {
            if (!settings.accessGoals || !settings.accessTrainingPlan) {
                return { result: { error: 'Training plan access is disabled in AI Settings.' } };
            }
            const goalId = typeof args.goalId === 'string' ? args.goalId.trim() : '';
            const reason = clampString(typeof args.reason === 'string' ? args.reason : 'Coach suggested plan adjustment', 240) || 'Coach suggested plan adjustment';
            const rawOps = Array.isArray(args.operations) ? args.operations : [];
            if (!goalId || rawOps.length === 0) {
                return { result: { error: 'goalId and at least one operation are required.' } };
            }

            const pickContentFields = (o: Record<string, unknown>) => {
                const out: Record<string, unknown> = {};
                if (typeof o.workoutType === 'string') out.workoutType = o.workoutType.trim().toUpperCase().replace(/[\s-]+/g, '_');
                if (typeof o.customName === 'string' || o.customName === null) out.customName = o.customName;
                if (typeof o.description === 'string' || o.description === null) out.description = o.description;
                if (typeof o.notes === 'string' || o.notes === null) out.notes = o.notes;
                if (typeof o.phase === 'string') out.phase = o.phase.trim().toUpperCase().replace(/[\s-]+/g, '_');
                if (typeof o.targetDistance === 'number' || o.targetDistance === null) out.targetDistance = o.targetDistance;
                if (typeof o.targetDuration === 'number' || o.targetDuration === null) {
                    out.targetDuration = typeof o.targetDuration === 'number' ? Math.round(o.targetDuration) : null;
                }
                if (typeof o.targetFtpPercent === 'number' || o.targetFtpPercent === null) {
                    out.targetFtpPercent = typeof o.targetFtpPercent === 'number' ? Math.round(o.targetFtpPercent) : null;
                }
                if (typeof o.targetPaceMin === 'number' || o.targetPaceMin === null) out.targetPaceMin = o.targetPaceMin;
                if (typeof o.targetPaceMax === 'number' || o.targetPaceMax === null) out.targetPaceMax = o.targetPaceMax;
                if (typeof o.targetHrZone === 'number' || o.targetHrZone === null) {
                    out.targetHrZone = typeof o.targetHrZone === 'number' ? Math.round(o.targetHrZone) : null;
                }
                if (o.structuredSteps !== undefined) out.structuredSteps = o.structuredSteps;
                return out;
            };

            const operations = rawOps
                .map((op: unknown) => {
                    if (!op || typeof op !== 'object') return null;
                    const o = op as Record<string, unknown>;
                    const rawType = typeof o.type === 'string' ? o.type.trim().toUpperCase() : '';
                    if (rawType === 'MOVE' && typeof o.workoutId === 'string' && typeof o.scheduledDate === 'string') {
                        return { type: 'MOVE' as const, workoutId: o.workoutId, scheduledDate: o.scheduledDate };
                    }
                    if (rawType === 'REDUCE' && typeof o.workoutId === 'string' && typeof o.targetDurationSeconds === 'number') {
                        return { type: 'REDUCE' as const, workoutId: o.workoutId, targetDurationSeconds: Math.round(o.targetDurationSeconds) };
                    }
                    if (rawType === 'ADD' && typeof o.scheduledDate === 'string' && typeof o.workoutType === 'string') {
                        return {
                            type: 'ADD' as const,
                            scheduledDate: o.scheduledDate.trim(),
                            ...pickContentFields(o),
                        };
                    }
                    if (rawType === 'MODIFY' && typeof o.workoutId === 'string') {
                        return {
                            type: 'MODIFY' as const,
                            workoutId: o.workoutId.trim(),
                            ...(typeof o.scheduledDate === 'string' ? { scheduledDate: o.scheduledDate.trim() } : {}),
                            ...pickContentFields(o),
                        };
                    }
                    if (rawType === 'DELETE' && typeof o.workoutId === 'string') {
                        return { type: 'DELETE' as const, workoutId: o.workoutId.trim() };
                    }
                    return null;
                })
                .filter((x): x is NonNullable<typeof x> => x !== null);

            const editorUrl = `/plan-advanced/${encodeURIComponent(goalId)}`;
            if (operations.length > 14) {
                return {
                    result: {
                        error: 'This adjustment exceeds 14 operations. Direct the athlete to the Advanced Plan Editor.',
                        editorUrl,
                    },
                    card: {
                        type: 'advanced_plan_editor',
                        data: {
                            goalId,
                            url: editorUrl,
                            title: 'Bigger Plan Changes — Open Advanced Plan Editor',
                            reason: reason || 'Use the Advanced Plan Editor AI Chat to add, remove, or restructure multiple weeks of workouts at once.',
                        },
                    },
                };
            }
            if (operations.length === 0) {
                return { result: { error: 'No valid ADD, MODIFY, MOVE, REDUCE, or DELETE operations provided.', editorUrl } };
            }

            const preview = await previewPlanChange({ userId, goalId, operations });
            if ('error' in preview) {
                const isComplexEdit = preview.status === 422;
                return {
                    result: { error: preview.error, status: preview.status, editorUrl },
                    ...(isComplexEdit
                        ? {
                              card: {
                                  type: 'advanced_plan_editor' as const,
                                  data: {
                                      goalId,
                                      url: editorUrl,
                                      title: 'Edit in Advanced Plan Editor',
                                      reason: 'Some requested workouts require full editing (e.g., distance-based intervals or structural changes). Open the Advanced Plan Editor to apply them.',
                                  },
                              },
                          }
                        : {}),
                };
            }

            const cardData: Record<string, unknown> = {
                goalId,
                reason,
                operations,
                basePlanRevision: preview.basePlanRevision,
                proposalHash: preview.proposalHash,
                changes: preview.changes,
                safetyAdvisories: preview.safetyAdvisories ?? [],
            };

            if (!preview.changes || preview.changes.length === 0) {
                return { result: { proposed: false, note: 'No changes needed; workouts already match the requested schedule.' } };
            }
            return {
                result: {
                    proposed: true,
                    goalId,
                    basePlanRevision: preview.basePlanRevision,
                    changeCount: preview.changes.length,
                    safetyAdvisories: preview.safetyAdvisories ?? [],
                    note: 'Proposal card shown to the athlete for explicit Approve or Undo.',
                },
                card: {
                    type: 'plan_change_proposal',
                    data: cardData,
                },
            };
        }

        case 'propose_new_plan': {
            if (!settings.accessGoals || !settings.accessTrainingPlan) {
                return { result: { error: 'Training plan access is disabled in AI Settings.' } };
            }
            const name = clampString(typeof args.name === 'string' ? args.name : '', 120) || 'New Training Plan';
            const sport = typeof args.sport === 'string' ? args.sport.trim().toUpperCase() : 'RUN';
            const raceType = clampString(typeof args.raceType === 'string' ? args.raceType : '', 60) || undefined;
            const raceDate = typeof args.raceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.raceDate.trim())
                ? args.raceDate.trim()
                : undefined;
            const weeks = typeof args.weeks === 'number' && Number.isFinite(args.weeks)
                ? Math.max(1, Math.min(52, Math.round(args.weeks)))
                : undefined;
            const weeklyVolumeHint = clampString(typeof args.weeklyVolumeHint === 'string' ? args.weeklyVolumeHint : '', 100) || undefined;
            const method = clampString(typeof args.method === 'string' ? args.method : '', 100) || undefined;
            const rationale = clampString(typeof args.rationale === 'string' ? args.rationale : '', 400) || 'Structured progression tailored to your goal.';
            const phases = Array.isArray(args.phases)
                ? args.phases
                    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
                    .slice(0, 8)
                    .map(p => ({
                        name: clampString(typeof p.name === 'string' ? p.name : 'Phase', 40) || 'Phase',
                        ...(typeof p.weeks === 'number' && Number.isFinite(p.weeks) ? { weeks: Math.max(1, Math.round(p.weeks)) } : {}),
                        ...(typeof p.focus === 'string' ? { focus: clampString(p.focus, 120) } : {}),
                    }))
                : [];
            const sampleWeek = Array.isArray(args.sampleWeek)
                ? args.sampleWeek
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .slice(0, 7)
                    .map(s => clampString(s, 140) || '')
                : [];

            const params = new URLSearchParams();
            params.set('draftName', name);
            params.set('sport', sport);
            if (raceType) params.set('raceType', raceType);
            if (raceDate) params.set('raceDate', raceDate);
            if (weeks) params.set('weeks', String(weeks));
            const generatorUrl = `/plan-generator?${params.toString()}`;

            const cardData: Record<string, unknown> = {
                name,
                sport,
                raceType,
                raceDate,
                weeks,
                weeklyVolumeHint,
                method,
                phases,
                sampleWeek,
                rationale,
                generatorUrl,
            };

            return {
                result: {
                    proposed: true,
                    name,
                    sport,
                    generatorUrl,
                    note: 'Plan blueprint card shown to the athlete. Keep brainstorming or let them open the Plan Generator when ready.',
                },
                card: {
                    type: 'plan_draft_proposal',
                    data: cardData,
                },
            };
        }

        case 'log_meal': {
            if (!settings.accessNutritionLogs) {
                return { result: { error: 'Nutrition logging access is disabled in AI Settings.' } };
            }
            if (await healthDataConsentWithdrawn(userId, diaryTransaction)) {
                return { result: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }
            const { mealName, calories, protein, carbs, fats, mealType, dateStr } = mealArguments(args, clientLocalDate);

            const savedMeal = await write(async (tx) => {
                await lockHealthDataUser(tx, userId);
                if (await healthDataConsentWithdrawn(userId, tx)) {
                    return null;
                }
                const foodItem = await tx.foodItem.create({
                    data: {
                        userId,
                        name: mealName,
                        calories,
                        protein,
                        carbs,
                        fats,
                        servingSize: '1 serving',
                    },
                });
                await tx.nutritionLog.create({
                    data: {
                        userId,
                        date: dateStr,
                        mealType,
                        foodItemId: foodItem.id,
                        quantity: 1,
                        calories,
                        protein,
                        carbs,
                        fats,
                    },
                });
                return true;
            });

            if (!savedMeal) {
                return { result: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }

            const widgetPayload = { name: mealName, calories, protein, carbs, fats };
            return {
                result: { logged: true, date: dateStr, ...widgetPayload },
                widgetMarker: `<!-- MEAL_LOGGED_WIDGET: ${safeWidgetJson(widgetPayload)} -->`,
            };
        }

        case 'log_water': {
            if (!settings.accessNutritionLogs) {
                return { result: { error: 'Nutrition logging access is disabled in AI Settings.' } };
            }
            if (await healthDataConsentWithdrawn(userId, diaryTransaction)) {
                return { result: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }
            const rawAmount = Number(args.amountMl);
            if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
                return { result: { error: 'amountMl must be a positive number.' } };
            }
            const amountMl = Math.min(Math.round(rawAmount), 10000);
            const dateStr = getEffectiveDateString(args.date, clientLocalDate);
            const dateObj = new Date(`${dateStr}T00:00:00.000Z`);

            const receipt = await write(async (tx) => {
                await lockHealthDataUser(tx, userId);
                if (await healthDataConsentWithdrawn(userId, tx)) {
                    return null;
                }
                const existing = await tx.dailyHealthLog.findUnique({
                    where: { userId_date: { userId, date: dateObj } },
                    select: { waterIntake: true },
                });
                const previous = existing?.waterIntake ?? 0;
                if (previous >= 8000 || amountMl < 1) return { added: 0, total: previous };
                const nextWater = Math.min(8000, previous + amountMl);
                const updated = await tx.dailyHealthLog.upsert({
                    where: { userId_date: { userId, date: dateObj } },
                    create: { userId, date: dateObj, waterIntake: nextWater },
                    update: { waterIntake: nextWater },
                });
                const total = updated?.waterIntake ?? nextWater;
                return { added: total - previous, total };
            });

            if (receipt === null) {
                return { result: { error: HEALTH_DATA_WITHDRAWN_MESSAGE } };
            }

            if (!receipt.added) {
                return { result: { error: 'Water unchanged. Log at least 1 mL and stay within the 8,000 mL daily limit.' } };
            }
            // WaterLoggedWidget expects `amount` in liters
            const widgetPayload = { amount: receipt.added / 1000, total: receipt.total };
            return {
                result: { logged: true, date: dateStr, amountMl: receipt.added, totalMl: receipt.total, ...(receipt.added < amountMl && { limitMl: 8000 }) },
                widgetMarker: `<!-- WATER_LOGGED_WIDGET: ${safeWidgetJson(widgetPayload)} -->`,
            };
        }

        default:
            return { result: { error: `Unknown tool: ${name}` } };
    }
}
