import { badRequest, requireAdminApi, serverError, writeAudit } from '@/lib/admin-api'
import { CATALOG_MIGRATION_FILE, competitionInputSchema, firstIssueMessage, loadAdminCatalog } from '@/lib/admin-catalog'

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response

  const parsed = competitionInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return badRequest(firstIssueMessage(parsed.error))

  const { name, code } = parsed.data
  const catalog = await loadAdminCatalog(auth.supabase)
  if (catalog.error) {
    console.error('[admin] create competition catalog load', { message: catalog.error })
    return serverError('Unable to load competitions right now')
  }

  const duplicateName = catalog.competitions.find((competition) => competition.name.toLowerCase() === name.toLowerCase())
  if (duplicateName) return Response.json({ error: `${duplicateName.name} already exists.` }, { status: 409 })

  if (code) {
    if (!catalog.schemaReady) {
      return Response.json({ error: `Competition codes are not enabled yet. Run ${CATALOG_MIGRATION_FILE} in Supabase, then add the code.` }, { status: 409 })
    }
    const duplicateCode = catalog.competitions.find((competition) => competition.code === code)
    if (duplicateCode) return Response.json({ error: `Code ${code} is already used by ${duplicateCode.name}.` }, { status: 409 })
  }

  const result = code
    ? await auth.supabase.from('competitions').insert({ name, code }).select('id,name,code').single()
    : await auth.supabase.from('competitions').insert({ name }).select('id,name').single()

  if (result.error) {
    if (result.error.code === '23505') return Response.json({ error: 'That competition or code already exists.' }, { status: 409 })
    console.error('[admin] create competition', { message: result.error.message, code: result.error.code })
    return serverError('Unable to create competition')
  }

  const row = result.data as { id: string; name: string; code?: string | null }
  await writeAudit(auth.supabase, 'create_competition', 'competition', row.id, { name: row.name, code: row.code ?? null })
  return Response.json({ competition: { id: row.id, name: row.name, code: row.code ?? null } }, { status: 201 })
}
