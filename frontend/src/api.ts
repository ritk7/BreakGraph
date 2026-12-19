export type DateRange = { start: string; end: string }
export type StudentImpact = {
  id: string
  hostel: string
  required: DateRange | null
  gaps: DateRange[]
  coverage: (DateRange & { kind: 'hostel' | 'alternative' | 'exception' })[]
  status: 'affected' | 'covered' | 'unknown'
  nights: number | null
  reason: string
}
export type Scenario = {
  closure: string
  affected: number
  nights: number
  unknown: number
  rows: StudentImpact[]
}
export type Versions = { policy_version: number; itinerary_version: number }
export type Notice = { id: string; student_id: string; message: string }
export type Updates = Versions & {
  notices: Notice[]
  delivery: { status: 'none' | 'pending' | 'partial' | 'delivered'; delivered: number; expected: number }
}
export type Dashboard = Versions & {
  baseline: Scenario
  proposed: Scenario
  comparison: Scenario
  limits: { earliest: string; latest: string }
  alternative: DateRange & { student_id: string; place: string; confirmed: boolean }
  notices: Notice[]
}
export type Review = { token: string; notices: Notice[] }
export type Variant = 'pending' | 'assumed_confirmed'
export type Explore = {
  kind: 'hypothetical'
  existing_closure: string
  proposed_closure: string
  limits: { earliest: string; latest: string }
  alternative: DateRange & { student_id: string; place: string }
  variants: Record<Variant, {
    alternative_assumed_confirmed: boolean
    earliest_without_known_gaps: string | null
    scenarios: Scenario[]
  }>
}

const base = (import.meta.env.VITE_API_BASE || '/api').replace(/\/$/, '')
export const readOnly = Boolean(import.meta.env.VITE_API_BASE)
// The hosted build reads AWS directly; the loopback operator on port 8766 signs requests to AWS.
export const liveSource = readOnly || window.location.port === '8766' ? 'AWS' : 'local demo server'

export async function api<T>(path: string, data?: object): Promise<T> {
  const response = await fetch(base + path, data && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.error === 'string' ? body.error : `The API returned HTTP ${response.status}.`)
  }
  return response.json()
}
