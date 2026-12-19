import { DASHBOARD_DENSITIES, DASHBOARD_WIDGET_IDS } from '@/lib/preferences/dashboard';
import { BIOMETRIC_RANGES } from '@/lib/units/biometrics';
import { z } from 'zod'
import { RaceType } from '@/generated/prisma/browser'
import { PASSWORD_POLICY } from '@/lib/constants'

// Activity dates are bounded: no older than 20 years, no more than 1 day in
// the future. Beyond rejecting obvious garbage, this bounds the DailyFitness
// cache rebuild that runs after every activity create — an unbounded
// backdated date would rebuild years of day-rows per request.
const ACTIVITY_DATE_MIN_AGE_MS = 20 * 365 * 24 * 60 * 60 * 1000
const withinActivityDateBounds = (value: string) => {
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return false
  const now = Date.now()
  return t > now - ACTIVITY_DATE_MIN_AGE_MS && t < now + 24 * 60 * 60 * 1000
}

export const activitySchema = z.object({
  name: z.string().min(1).max(200),
  date: z.string().datetime().refine(withinActivityDateBounds, {
    message: 'date must be within the last 20 years and not more than 1 day in the future',
  }),
  type: z.enum(['RUN', 'VIRTUAL_RIDE', 'RIDE', 'WALK', 'HIKE', 'SWIM', 'WORKOUT', 'OTHER']).optional(),
  sportType: z.enum(['TRAIL_RUN', 'TREADMILL']).optional(),
  distance: z.number().positive().max(500),
  duration: z.number().int().positive().max(2880),
  hr: z.number().min(30).max(250).optional().nullable(),
  hrZones: z.object({
    z1: z.number().int().nonnegative().optional(),
    z2: z.number().int().nonnegative().optional(),
    z3: z.number().int().nonnegative().optional(),
    z4: z.number().int().nonnegative().optional(),
    z5: z.number().int().nonnegative().optional(),
    z6: z.number().int().nonnegative().optional(),
    z7: z.number().int().nonnegative().optional(),
  }).optional()
})

export const goalSchema = z.object({
  name: z.string().min(1).max(255),
  raceType: z.nativeEnum(RaceType),
  // Plans are capped at 104 weeks everywhere (plan-import route, plan
  // creation service, generators) — reject far-future horizons early so a
  // raceDate cannot drive an unbounded generation loop.
  raceDate: z.string().datetime().refine((value) =>
    new Date(value).getTime() - Date.now() <= 104 * 7 * 24 * 60 * 60 * 1000,
    { message: 'raceDate too far in the future' }),
  targetTime: z.number().int().positive().optional(),
  weeklyMileageGoal: z.number().int().positive().optional(),
  planWeeks: z.number().int().positive().max(104).optional(),
  runsPerWeek: z.number().int().nonnegative().max(7).optional(),
  ridesPerWeek: z.number().int().nonnegative().max(7).optional(),
  strengthPerWeek: z.number().int().nonnegative().max(7).optional(),
  swimsPerWeek: z.number().int().nonnegative().max(7).optional(),
  taperWeeks: z.number().int().nonnegative().optional(),
  peakWeeks: z.number().int().nonnegative().optional(),
  buildWeeks: z.number().int().nonnegative().optional(),
  maxLongRunKm: z.number().int().min(6).max(200).optional(),
  longRunDay: z.number().int().min(0).max(6).optional(),
  workoutDay: z.number().int().min(0).max(6).optional(),
  calibrationTime: z.number().int().positive().optional(),
  calibrationDistance: z.enum(['5K', '10K', 'HALF', 'MARATHON']).optional(),
  calibrationFactor: z.number().positive().optional(),
  planStartDate: z.string().datetime().optional(),
  restDays: z.array(z.number().int().min(0).max(6)).optional(),
  swimDay: z.number().int().min(0).max(6).optional(),
  sport: z.enum(['RUN', 'TRIATHLON']).optional(),
  backyardLoopDistM: z.number().positive().optional(),
  targetLaps: z.number().int().positive().optional(),
  customDistanceM: z.number().positive().optional(),
  planSource: z.string().optional()
})

export const primaryLoadMetricSchema = z.enum(['TSS', 'DUAL', 'TRIMP']);

export const uiPreferencesSchema = z.object({
  dashboardDensity: z.enum(DASHBOARD_DENSITIES).optional(),
  dashboardWidgets: z.array(z.object({
    id: z.enum(DASHBOARD_WIDGET_IDS),
    visible: z.boolean(),
  })).length(DASHBOARD_WIDGET_IDS.length)
    .refine((widgets) => new Set(widgets.map(({ id }) => id)).size === widgets.length, 'Widget IDs must be unique')
    .refine((widgets) => widgets.some(({ visible }) => visible), 'At least one widget must be visible')
    .optional(),
  workoutCardStyle: z.string().optional(),
  countdownStyle: z.string().optional(),
  effortCardMode: z.string().optional(),
  calendarWeeksMode: z.string().optional(),
  primaryLoadMetric: primaryLoadMetricSchema.optional(),
}).passthrough();

export const userSettingsSchema = z.object({
  // Wire/storage units are always kg and cm, regardless of useImperial.
  // Validate supplied fields only; unrelated partial saves remain supported.
  weight: z.number().min(BIOMETRIC_RANGES.weight.min).max(BIOMETRIC_RANGES.weight.max).optional(),
  height: z.number().min(BIOMETRIC_RANGES.height.min).max(BIOMETRIC_RANGES.height.max).optional(),
  thresholdHeartRate: z.number().int().positive().optional(),
  thresholdPace: z.number().int().positive().optional(),
  hrZone1Max: z.number().int().positive().optional(),
  hrZone2Max: z.number().int().positive().optional(),
  hrZone3Max: z.number().int().positive().optional(),
  hrZone4Max: z.number().int().positive().optional(),
  hrZone5Max: z.number().int().positive().optional(),
  hrZone6Max: z.number().int().positive().optional(),
  hrZone7Max: z.number().int().positive().optional(),
  includeCrossTraining: z.boolean().optional(),
  useImperial: z.boolean().optional(),
  primaryLoadMetric: primaryLoadMetricSchema.optional(),
  uiPreferences: uiPreferencesSchema.optional().nullable(),
})

export const passwordSchema = z
    .string()
    .min(PASSWORD_POLICY.MIN_LENGTH, 'Password must be at least 12 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[^A-Za-z0-9]/, 'Password must contain at least one special character')

export const registrationSchema = z.object({
    email: z.string().email('Invalid email address'),
    password: passwordSchema,
    name: z.string().min(1, 'Name is required'),
})

export const passwordResetSchema = z.object({
    password: passwordSchema,
    confirmPassword: z.string(),
}).refine(data => data.password === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
})

const FORBIDDEN_PASSWORDS = [
  'password',
  '123456',
  'qwerty',
  'admin',
  'test',
] as const

export const passwordStrengthSchema = passwordSchema.refine(
  (value) => {
    const lowerValue = value.toLowerCase()
    return !FORBIDDEN_PASSWORDS.some(forbidden => lowerValue.includes(forbidden))
  },
  {
    message: 'Password contains a common/forbidden pattern',
  }
)

export const envVarSchema = z.object({
  NEXTAUTH_SECRET: z.string().min(32),
  DATABASE_URL: z.string().url(),
  ENCRYPTION_KEY: z.string().min(32).optional(),
  JWT_SECRET: z.string().min(32).optional(),
  STRAVA_CLIENT_SECRET: z.string().min(1).optional(),
})
