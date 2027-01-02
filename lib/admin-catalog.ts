import { z } from 'zod'
import type { serviceClient } from '@/lib/admin-api'

type Supabase = ReturnType<typeof serviceClient>
type QueryError = { code?: string | null; message?: string | null } | null | undefined

export type AdminCompetition = { id: string; name: string; code: string | null }
export type AdminTeam = { id: string; name: string; short_name: string | null; competition_id: string | null }
export type AdminCatalog = { competitions: AdminCompetition[]; teams: AdminTeam[]; schemaReady: boolean; error?: string }

export const CATALOG_MIGRATION_FILE = 'supabase/migrations/20270102000000_competition_teams_admin.sql'

export function isMissingColumnError(error: QueryError) {
  return Boolean(error && (error.code === '42703' || /column .*does not exist/i.test(error.message ?? '')))
}

function asRecord(row: unknown): Record<string, unknown> {
  return row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
}

// The code/short_name columns arrive with 20270102000000_competition_teams_admin.sql.
// Until that migration runs, fall back to the base columns so competitions and teams stay manageable.
export async function loadAdminCatalog(supabase: Supabase): Promise<AdminCatalog> {
  const [competitionsResult, teamsResult] = await Promise.all([
    supabase.from('competitions').select('id,name,code').order('name'),
    supabase.from('teams').select('id,name,short_name,competition_id').order('name'),
  ])

  const competitionsMissingColumns = isMissingColumnError(competitionsResult.error)
  const teamsMissingColumns = isMissingColumnError(teamsResult.error)

  const legacyCompetitions = competitionsMissingColumns ? await supabase.from('competitions').select('id,name').order('name') : null
  const legacyTeams = teamsMissingColumns ? await supabase.from('teams').select('id,name,competition_id').order('name') : null

  const failure = legacyCompetitions?.error ?? legacyTeams?.error ?? (competitionsMissingColumns ? null : competitionsResult.error) ?? (teamsMissingColumns ? null : teamsResult.error)
  if (failure) return { competitions: [], teams: [], schemaReady: false, error: failure.message }

  const competitionRows = legacyCompetitions?.data ?? competitionsResult.data ?? []
  const teamRows = legacyTeams?.data ?? teamsResult.data ?? []

  return {
    schemaReady: !competitionsMissingColumns && !teamsMissingColumns,
    competitions: competitionRows.map((row) => {
      const record = asRecord(row)
      return { id: String(record.id), name: String(record.name), code: typeof record.code === 'string' && record.code ? record.code : null }
    }),
    teams: teamRows.map((row) => {
      const record = asRecord(row)
      return {
        id: String(record.id),
        name: String(record.name),
        short_name: typeof record.short_name === 'string' && record.short_name ? record.short_name : null,
        competition_id: typeof record.competition_id === 'string' && record.competition_id ? record.competition_id : null,
      }
    }),
  }
}

const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} .&'()-]*$/u

const nameField = z
  .string()
  .trim()
  .min(2, 'Use at least 2 characters')
  .max(60, 'Keep it under 60 characters')
  .regex(NAME_PATTERN, 'Use letters, numbers and . & \' ( ) - only')

export const competitionInputSchema = z
  .object({
    name: nameField,
    code: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value.toUpperCase() : undefined))
      .refine((value) => value === undefined || /^[A-Z0-9]{2,10}$/.test(value), 'Code must be 2-10 capital letters or numbers'),
  })
  .strict()

export const teamInputSchema = z
  .object({
    name: nameField,
    competition_id: z.string().uuid('Choose a competition'),
    short_name: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value.toUpperCase() : undefined))
      .refine((value) => value === undefined || /^[A-Z0-9]{2,5}$/.test(value), 'Short name must be 2-5 capital letters or numbers'),
  })
  .strict()

export function firstIssueMessage(error: z.ZodError) {
  const issue = error.issues[0]
  if (!issue) return 'Invalid input'
  return issue.path.length ? `${issue.path.map(String).join('.')}: ${issue.message}` : issue.message
}
