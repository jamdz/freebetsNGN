export type SpinEventFormValues = {
  name: string
  starts_at: string
  ends_at: string
  spins_per_user: string
  eligibility: 'all' | 'qualified'
  winners_target: string
  fixed_prizes: [string, string, string]
  random_min: string
  random_max: string
  win_chance: string
  cap_naira: string
  notify_email: boolean
}

export type CreateSpinEventPayload = {
  name: string
  starts_at: string
  ends_at?: string
  spins_per_user: number
  eligibility: 'all' | 'qualified'
  winners_target: number
  fixed_prizes: number[]
  random_min: number
  random_max: number
  win_chance: number
  cap_naira: number
  notify_email: boolean
}

export type CreateSpinEventResult =
  | { ok: true; payload: CreateSpinEventPayload }
  | { ok: false; errors: string[] }

export const emptySpinEventForm = (): SpinEventFormValues => ({
  name: '',
  starts_at: '',
  ends_at: '',
  spins_per_user: '1',
  eligibility: 'qualified',
  winners_target: '3',
  fixed_prizes: ['', '', ''],
  random_min: '100',
  random_max: '1000',
  win_chance: '0.02',
  cap_naira: '',
  notify_email: true,
})

const WAT_OFFSET = '+01:00'
const DATETIME_LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/

// Admin forms collect Nigeria local time (WAT, UTC+1 with no DST) and the API expects UTC ISO strings.
function toWatIso(value: string): string | null {
  const trimmed = value.trim()
  if (!DATETIME_LOCAL.test(trimmed)) return null
  const withSeconds = trimmed.length === 16 ? `${trimmed}:00` : trimmed
  const date = new Date(`${withSeconds}${WAT_OFFSET}`)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function toNumber(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function buildCreateSpinEventPayload(values: SpinEventFormValues): CreateSpinEventResult {
  const errors: string[] = []

  const name = values.name.trim()
  if (!name) errors.push('Name is required')
  else if (name.length > 120) errors.push('Name must be 120 characters or fewer')

  const startsAt = toWatIso(values.starts_at)
  if (!startsAt) errors.push('Start time is required')

  let endsAt: string | null = null
  if (values.ends_at.trim()) {
    endsAt = toWatIso(values.ends_at)
    if (!endsAt) errors.push('End time is invalid')
    else if (startsAt && new Date(endsAt) <= new Date(startsAt)) errors.push('End time must be after start time')
  }

  const spinsPerUser = toNumber(values.spins_per_user)
  if (spinsPerUser === null || !Number.isInteger(spinsPerUser) || spinsPerUser < 1 || spinsPerUser > 5) {
    errors.push('Spins per user must be a whole number from 1 to 5')
  }

  if (values.eligibility !== 'all' && values.eligibility !== 'qualified') {
    errors.push('Eligibility must be all or qualified')
  }

  const winnersTarget = toNumber(values.winners_target)
  if (winnersTarget === null || !Number.isInteger(winnersTarget) || winnersTarget < 3 || winnersTarget > 500) {
    errors.push('Winners target must be a whole number of at least 3')
  }

  const fixedPrizes = values.fixed_prizes.map(toNumber)
  if (fixedPrizes.length !== 3 || fixedPrizes.some((prize) => prize === null || prize <= 0)) {
    errors.push('Enter three positive fixed prize amounts')
  }

  const randomMin = toNumber(values.random_min)
  if (randomMin === null || randomMin <= 0) errors.push('Random minimum must be a positive amount')
  else if (randomMin % 10 !== 0) errors.push('Random minimum must be a multiple of 10')

  const randomMax = toNumber(values.random_max)
  if (randomMax === null || randomMax <= 0) errors.push('Random maximum must be a positive amount')
  else if (randomMax % 10 !== 0) errors.push('Random maximum must be a multiple of 10')

  if (randomMin !== null && randomMax !== null && randomMin > randomMax) {
    errors.push('Random minimum must not exceed random maximum')
  }

  const winChance = toNumber(values.win_chance)
  if (winChance === null || winChance < 0.001 || winChance > 1) {
    errors.push('Win chance must be between 0.001 and 1')
  }

  const capNaira = toNumber(values.cap_naira)
  if (capNaira === null || capNaira <= 0) errors.push('Cap must be a positive amount')

  if (errors.length > 0 || !startsAt || spinsPerUser === null || winnersTarget === null || randomMin === null || randomMax === null || winChance === null || capNaira === null) {
    return { ok: false, errors: errors.length > 0 ? errors : ['Invalid event'] }
  }

  return {
    ok: true,
    payload: {
      name,
      starts_at: startsAt,
      ...(endsAt ? { ends_at: endsAt } : {}),
      spins_per_user: spinsPerUser,
      eligibility: values.eligibility,
      winners_target: winnersTarget,
      fixed_prizes: fixedPrizes as number[],
      random_min: randomMin,
      random_max: randomMax,
      win_chance: winChance,
      cap_naira: capNaira,
      notify_email: values.notify_email,
    },
  }
}
