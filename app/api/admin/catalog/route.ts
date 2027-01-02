import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/admin-api'
import { loadAdminCatalog } from '@/lib/admin-catalog'

export async function GET() {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const catalog = await loadAdminCatalog(auth.supabase)
  if (catalog.error) return NextResponse.json({ error: catalog.error }, { status: 500 })
  return NextResponse.json({ competitions: catalog.competitions, teams: catalog.teams, schemaReady: catalog.schemaReady })
}
