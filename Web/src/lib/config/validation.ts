import { z } from 'zod'

const FORBIDDEN_PATTERNS = [
  'your-',
  'example-',
  'change-me-',
  '<test>',
  'changeme',
  'change-in-production',
  'min-32-chars',
  'development-secret',
] as const

function containsForbiddenPattern(value: string): boolean {
  const lowerValue = value.toLowerCase()
  return FORBIDDEN_PATTERNS.some(pattern => lowerValue.includes(pattern))
}

const REQUIRED_ENV_VARS = [
  'NEXTAUTH_SECRET',
  'DATABASE_URL',
  'ENCRYPTION_KEY',
] as const

const OPTIONAL_ENV_VARS = [
  'JWT_SECRET',
  'STRAVA_CLIENT_SECRET',
] as const

const envVarSchema = z.object({
  NEXTAUTH_SECRET: z.string().min(32),
  DATABASE_URL: z.string().url(),
  // Must actually decode to exactly 32 bytes (256 bits). A string-length
  // check alone accepts values like the shipped .env.example placeholder,
  // which decodes to 27 bytes and silently disables encryption at rest.
  ENCRYPTION_KEY: z.string().refine(
    (v) => Buffer.from(v, 'base64').length === 32,
    'ENCRYPTION_KEY must be a base64 string decoding to exactly 32 bytes. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"'
  ),
  JWT_SECRET: z.string().min(32).optional(),
  STRAVA_CLIENT_SECRET: z.string().min(1).optional(),
})

export type EnvVarSchema = z.infer<typeof envVarSchema>

export function validateEnvironmentVariables(): void {
  const errors: string[] = []

  if (process.env.ADMIN_USERNAME === 'admin' && process.env.ADMIN_PASSWORD === 'admin') {
    errors.push(`Security: ADMIN_USERNAME and ADMIN_PASSWORD are using default 'admin/admin' credentials`)
  }

  if (process.env.POSTGRES_PASSWORD === 'runflow') {
    errors.push(`Security: POSTGRES_PASSWORD is using the default 'runflow' credential`)
  }

  for (const envVar of REQUIRED_ENV_VARS) {
    const value = process.env[envVar]

    if (!value) {
      errors.push(`Missing required environment variable: ${envVar}`)
      continue
    }

    if (containsForbiddenPattern(value)) {
      errors.push(
        `Security: ${envVar} appears to be using a default/example value. ` +
        `Generate a secure value with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
      )
    }
  }

  const optionalValue = (name: (typeof OPTIONAL_ENV_VARS)[number]): string | undefined => {
    const raw = process.env[name]
    if (raw === undefined || raw.trim() === '') return undefined
    return raw
  }

  for (const envVar of OPTIONAL_ENV_VARS) {
    const value = optionalValue(envVar)
    if (value && containsForbiddenPattern(value)) {
      errors.push(`Security: ${envVar} appears to be using a default/example value.`)
    }
  }

  const normalizedJwtSecret = optionalValue('JWT_SECRET')
  const normalizedStravaSecret = optionalValue('STRAVA_CLIENT_SECRET')

  const envConfig: Partial<EnvVarSchema> = {
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
    JWT_SECRET: normalizedJwtSecret,
    STRAVA_CLIENT_SECRET: normalizedStravaSecret,
  }

  const failingVars = new Set<string>()
  for (const envVar of REQUIRED_ENV_VARS) {
    const value = process.env[envVar]
    if (!value || containsForbiddenPattern(value)) failingVars.add(envVar)
  }
  for (const envVar of OPTIONAL_ENV_VARS) {
    const value = optionalValue(envVar)
    if (value && containsForbiddenPattern(value)) failingVars.add(envVar)
  }

  const validationResult = envVarSchema.safeParse(envConfig)
  if (!validationResult.success) {
    (validationResult.error as { issues: Array<{ path: (string | number)[]; message: string }> }).issues.forEach((err) => {
      const varName = err.path.join('.')
      if (varName) failingVars.add(varName)
      errors.push(`Validation error for ${varName}: ${err.message}`)
    })
  }

  if (errors.length > 0 && process.env.NODE_ENV === 'production') {
    console.error('\n=== CONFIGURATION ERROR ===')
    errors.forEach(err => console.error(`  - ${err}`))
    console.error('===========================\n')
    const summary = failingVars.size > 0 ? ` Invalid/missing: ${Array.from(failingVars).join(', ')}.` : ''
    throw new Error(
      `Environment variable validation failed with ${errors.length} error(s).${summary}`
    )
  }

  if (errors.length > 0) {
    console.warn('\n=== CONFIGURATION WARNINGS (dev only) ===')
    errors.forEach(err => console.warn(`  - ${err}`))
    console.warn('==========================================\n')
  }
}

export function getValidatedEnv(): EnvVarSchema {
  validateEnvironmentVariables()

  return {
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET!,
    DATABASE_URL: process.env.DATABASE_URL!,
    ENCRYPTION_KEY: process.env.ENCRYPTION_KEY!,
    JWT_SECRET: process.env.JWT_SECRET?.trim() || undefined,
    STRAVA_CLIENT_SECRET: process.env.STRAVA_CLIENT_SECRET?.trim() || undefined,
  }
}
