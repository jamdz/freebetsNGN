import { badRequest, requireAdminApi, serverError, writeAudit } from '@/lib/admin-api'
import { CATALOG_MIGRATION_FILE, firstIssueMessage, loadAdminCatalog, teamInputSchema } from '@/lib/admin-catalog'

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response

  const parsed = teamInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return badRequest(firstIssueMessage(parsed.error))

  const { name, competition_id: competitionId, short_name: shortName } = parsed.data
  const catalog = await loadAdminCatalog(auth.supabase)
  if (catalog.error) {
    console.error('[admin] create team catalog load', { message: catalog.error })
    return serverError('Unable to load competitions right now')
  }

  const competition = catalog.competitions.find((item) => item.id === competitionId)
  if (!competition) return badRequest('That competition no longer exists')

  const competitionTeams = catalog.teams.filter((team) => team.competition_id === competitionId)
  const duplicateName = competitionTeams.find((team) => team.name.toLowerCase() === name.toLowerCase())
  if (duplicateName) return Response.json({ error: `${duplicateName.name} is already in ${competition.name}.` }, { status: 409 })

  if (shortName) {
    if (!catalog.schemaReady) {
      return Response.json({ error: `Team short names are not enabled yet. Run ${CATALOG_MIGRATION_FILE} in Supabase, then add the short name.` }, { status: 409 })
    }
    const duplicateShortName = competitionTeams.find((team) => team.short_name === shortName)
    if (duplicateShortName) return Response.json({ error: `Short name ${shortName} is already used by ${duplicateShortName.name}.` }, { status: 409 })
  }

  const result = shortName
    ? await auth.supabase.from('teams').insert({ name, competition_id: competitionId, short_name: shortName }).select('id,name,short_name,competition_id').single()
    : await auth.supabase.from('teams').insert({ name, competition_id: competitionId }).select('id,name,competition_id').single()

  if (result.error) {
    if (result.error.code === '23505') return Response.json({ error: 'That team already exists in this competition.' }, { status: 409 })
    if (result.error.code === '23503') return badRequest('That competition no longer exists')
    console.error('[admin] create team', { message: result.error.message, code: result.error.code })
    return serverError('Unable to create team')
  }

  const row = result.data as { id: string; name: string; short_name?: string | null; competition_id: string | null }
  await writeAudit(auth.supabase, 'create_team', 'team', row.id, { name: row.name, competition_id: row.competition_id, short_name: row.short_name ?? null })
  return Response.json({
    team: { id: row.id, name: row.name, short_name: row.short_name ?? null, competition_id: row.competition_id },
  }, { status: 201 })
}
