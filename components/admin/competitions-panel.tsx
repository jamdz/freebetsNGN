'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'

type Competition = { id: string; name: string; code: string | null }
type Team = { id: string; name: string; short_name: string | null; competition_id: string | null }
type Catalog = { competitions: Competition[]; teams: Team[]; schemaReady: boolean }
type Feedback = { tone: 'error' | 'success'; message: string }

const CATALOG_KEY = '/api/admin/catalog'

async function loadCatalog(url: string): Promise<Catalog> {
  const response = await fetch(url)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? 'Unable to load competitions')
  return { competitions: body.competitions ?? [], teams: body.teams ?? [], schemaReady: Boolean(body.schemaReady) }
}

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error ?? 'Request failed')
  return payload
}

const fieldClass = 'h-10 w-full rounded-lg border bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'
const labelClass = 'text-xs font-medium text-muted-foreground'
const chipClass = 'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40'
const badgeClass = 'rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted-foreground'

export function CompetitionsPanel({ onOpenFixtures }: { onOpenFixtures?: () => void }) {
  const { data, error, isLoading, mutate } = useSWR<Catalog>(CATALOG_KEY, loadCatalog, { revalidateOnFocus: false })
  const competitions = data?.competitions ?? []
  const teams = data?.teams ?? []
  const schemaReady = Boolean(data?.schemaReady)

  const [selectedCompetitionId, setSelectedCompetitionId] = useState('')
  const [competitionName, setCompetitionName] = useState('')
  const [competitionCode, setCompetitionCode] = useState('')
  const [teamName, setTeamName] = useState('')
  const [teamShortName, setTeamShortName] = useState('')
  const [competitionBusy, setCompetitionBusy] = useState(false)
  const [teamBusy, setTeamBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const activeCompetitionId = selectedCompetitionId || competitions[0]?.id || ''
  const activeCompetition = competitions.find((competition) => competition.id === activeCompetitionId) ?? null
  const activeTeams = teams.filter((team) => team.competition_id === activeCompetitionId)
  const teamCountFor = (competitionId: string) => teams.filter((team) => team.competition_id === competitionId).length

  const createCompetition = async (event: React.FormEvent) => {
    event.preventDefault()
    const name = competitionName.trim()
    if (name.length < 2) return setFeedback({ tone: 'error', message: 'Enter a competition name with at least 2 characters.' })
    const code = schemaReady ? competitionCode.trim().toUpperCase() : ''
    if (code && !/^[A-Z0-9]{2,10}$/.test(code)) return setFeedback({ tone: 'error', message: 'Code must be 2-10 capital letters or numbers.' })
    setCompetitionBusy(true)
    setFeedback(null)
    try {
      const payload = await postJson('/api/admin/competitions', code ? { name, code } : { name })
      const created = payload.competition as Competition
      setCompetitionName('')
      setCompetitionCode('')
      setSelectedCompetitionId(created.id)
      setFeedback({ tone: 'success', message: `${created.name} added. You can now add its teams.` })
      await mutate()
    } catch (caught) {
      setFeedback({ tone: 'error', message: caught instanceof Error ? caught.message : 'Unable to add competition' })
    } finally {
      setCompetitionBusy(false)
    }
  }

  const createTeam = async (event: React.FormEvent) => {
    event.preventDefault()
    const name = teamName.trim()
    if (name.length < 2) return setFeedback({ tone: 'error', message: 'Enter a team name with at least 2 characters.' })
    if (!activeCompetition) return setFeedback({ tone: 'error', message: 'Choose the competition this team plays in.' })
    const shortName = schemaReady ? teamShortName.trim().toUpperCase() : ''
    if (shortName && !/^[A-Z0-9]{2,5}$/.test(shortName)) return setFeedback({ tone: 'error', message: 'Short name must be 2-5 capital letters or numbers.' })
    setTeamBusy(true)
    setFeedback(null)
    try {
      const payload = await postJson('/api/admin/teams', { name, competition_id: activeCompetition.id, ...(shortName ? { short_name: shortName } : {}) })
      const created = payload.team as Team
      setTeamName('')
      setTeamShortName('')
      setFeedback({ tone: 'success', message: `${created.name} added to ${activeCompetition.name}. It is now selectable when creating fixtures.` })
      await mutate()
    } catch (caught) {
      setFeedback({ tone: 'error', message: caught instanceof Error ? caught.message : 'Unable to add team' })
    } finally {
      setTeamBusy(false)
    }
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary">Admin console</p>
          <h1 className="mt-1 font-display text-2xl font-bold">Competitions and teams</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Add competitions, then add the teams that play in each one. Every team you add here becomes available in the fixture builder.</p>
        </div>
        {onOpenFixtures && (
          <Button type="button" variant="outline" onClick={onOpenFixtures}>
            <ListChecks />
            Go to fixtures
          </Button>
        )}
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <span>{error instanceof Error ? error.message : 'Unable to load competitions'}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>Retry</Button>
        </div>
      )}

      {data && !schemaReady && (
        <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          Competition codes and team short names need one database step: run <code className="font-mono text-xs text-foreground">supabase/migrations/20270102000000_competition_teams_admin.sql</code> in Supabase. Competitions and teams can still be added right now.
        </p>
      )}

      {feedback && (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={feedback.tone === 'error'
            ? 'rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive'
            : 'rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-sm text-foreground'}
        >
          {feedback.message}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border bg-card">
        <form onSubmit={createCompetition} className="space-y-4 p-5">
          <div>
            <h2 className="font-display text-lg font-semibold">Create competition</h2>
            <p className="text-sm text-muted-foreground">Leagues and cups that group your teams and fixtures.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <label htmlFor="competition-name" className={labelClass}>Name</label>
              <input
                id="competition-name"
                className={fieldClass}
                value={competitionName}
                onChange={(event) => setCompetitionName(event.target.value)}
                placeholder="Premier League"
                maxLength={60}
                autoComplete="off"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="competition-code" className={labelClass}>Code (2-10 capitals)</label>
              <input
                id="competition-code"
                className={`${fieldClass} font-mono uppercase tracking-wide`}
                value={competitionCode}
                onChange={(event) => setCompetitionCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                placeholder="EPL"
                maxLength={10}
                autoComplete="off"
                disabled={!schemaReady}
                aria-describedby="competition-code-hint"
              />
              <p id="competition-code-hint" className="text-xs text-muted-foreground">
                {schemaReady ? 'Optional short code shown beside the competition name.' : 'Available once the migration above is applied.'}
              </p>
            </div>
          </div>
          <Button type="submit" disabled={competitionBusy || !data}>
            {competitionBusy ? 'Adding competition...' : 'Add competition'}
          </Button>
        </form>

        <div className="space-y-3 border-t p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Competitions</h3>
            <span className="text-xs text-muted-foreground">{isLoading ? 'Loading...' : `${competitions.length} total`}</span>
          </div>
          {competitions.length ? (
            <ul className="flex flex-wrap gap-2" aria-label="Competitions">
              {competitions.map((competition) => {
                const active = competition.id === activeCompetitionId
                return (
                  <li key={competition.id}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedCompetitionId(competition.id)}
                      className={`${chipClass} ${active ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border bg-background text-foreground hover:bg-muted'}`}
                    >
                      {competition.code && <span className={badgeClass}>{competition.code}</span>}
                      {competition.name}
                      <span className="text-xs text-muted-foreground">{teamCountFor(competition.id)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{isLoading ? 'Loading competitions...' : 'No competitions yet. Add your first one above.'}</p>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <form onSubmit={createTeam} className="space-y-4 p-5">
          <div>
            <h2 className="font-display text-lg font-semibold">Create team</h2>
            <p className="text-sm text-muted-foreground">Pick the competition the team plays in, then name the team.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <label htmlFor="team-competition" className={labelClass}>Competition</label>
              <select
                id="team-competition"
                className={fieldClass}
                value={activeCompetitionId}
                onChange={(event) => setSelectedCompetitionId(event.target.value)}
                disabled={!competitions.length}
                required
              >
                {competitions.length === 0 && <option value="">Create a competition first</option>}
                {competitions.map((competition) => (
                  <option key={competition.id} value={competition.id}>{competition.name}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="team-name" className={labelClass}>Team name</label>
              <input
                id="team-name"
                className={fieldClass}
                value={teamName}
                onChange={(event) => setTeamName(event.target.value)}
                placeholder="Lagos City"
                maxLength={60}
                autoComplete="off"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="team-short-name" className={labelClass}>Short name (2-5 chars)</label>
              <input
                id="team-short-name"
                className={`${fieldClass} font-mono uppercase tracking-wide`}
                value={teamShortName}
                onChange={(event) => setTeamShortName(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                placeholder="LAG"
                maxLength={5}
                autoComplete="off"
                disabled={!schemaReady}
                aria-describedby="team-short-name-hint"
              />
              <p id="team-short-name-hint" className="text-xs text-muted-foreground">
                {schemaReady ? 'Optional abbreviation for compact fixture lists.' : 'Available once the migration above is applied.'}
              </p>
            </div>
          </div>
          <Button type="submit" disabled={teamBusy || !data || !activeCompetition}>
            {teamBusy ? 'Adding team...' : 'Add team'}
          </Button>
        </form>

        <div className="space-y-3 border-t p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {activeCompetition ? `${activeCompetition.name} teams` : 'Teams'}
            </h3>
            <span className="text-xs text-muted-foreground">{activeTeams.length} {activeTeams.length === 1 ? 'team' : 'teams'}</span>
          </div>
          {activeTeams.length ? (
            <ul className="flex flex-wrap gap-2" aria-label={activeCompetition ? `${activeCompetition.name} teams` : 'Teams'}>
              {activeTeams.map((team) => (
                <li key={team.id} className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1.5 text-sm">
                  {team.short_name && <span className={badgeClass}>{team.short_name}</span>}
                  {team.name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              {isLoading ? 'Loading teams...' : activeCompetition ? `No teams in ${activeCompetition.name} yet. Add one above and it will appear in the fixture builder.` : 'Add a competition first, then add its teams.'}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
