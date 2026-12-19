import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { AlertCircle, BedDouble, Check, CircleHelp } from 'lucide-react'
import type { DateRange, Explore, Scenario, StudentImpact, Variant } from './api'

const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const DAY = 86_400_000
export const day = (iso: string) => formatDate.format(new Date(iso))
export const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
export const nightText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`
export const departure = (row: StudentImpact) =>
  row.required ? `Departs ${day(row.required.end)}` : 'Departure date not submitted'

export function optionsBetween(start: string, end: string) {
  const cursor = new Date(start)
  const days: string[] = []
  while (cursor <= new Date(end)) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

/** The nights a closure decision can change: from the earliest permitted closure to the last departure. */
export function decisionNights(roster: StudentImpact[], earliest: string) {
  return rosterNights(roster).filter(night => night >= earliest)
}

/** Every night that any student in the roster needs a bed for. Departure dates are excluded. */
function rosterNights(roster: StudentImpact[]) {
  const dates = roster.flatMap(row => row.required ? [row.required.start, row.required.end] : []).sort()
  const last = dates.at(-1)
  return dates[0] && last ? optionsBetween(dates[0], last).slice(0, -1) : []
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Counts from the previous value to the next one so a change in nights is seen, not just read. */
export function useCountTo(value: number, duration = 700) {
  const [shown, setShown] = useState(value)
  const current = useRef(value)
  useEffect(() => {
    const from = current.current
    if (from === value) return
    if (reducedMotion()) {
      current.current = value
      setShown(value)
      return
    }
    const started = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration)
      const next = Math.round(from + (value - from) * (1 - (1 - progress) ** 3))
      current.current = next
      setShown(next)
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, duration])
  return shown
}

export function Status({ row }: { row: StudentImpact }) {
  if (row.status === 'unknown') return <span className="status unknown"><CircleHelp size={14} /> Dates missing</span>
  if (row.status === 'covered') return <span className="status covered"><Check size={14} /> Covered</span>
  return <span className="status affected"><AlertCircle size={14} /> {nightText(row.nights ?? 0)} uncovered</span>
}

const coverageLabels = { hostel: 'Hostel', alternative: 'Alternative', exception: 'Exception' }

function nightState(row: StudentImpact, night: string) {
  const within = (range: DateRange) => range.start <= night && night < range.end
  if (!row.required) return { label: 'Unknown', style: 'uncertain', glyph: '?' }
  if (!within(row.required)) return { label: 'Outside required stay', style: 'none', glyph: '' }
  if (row.gaps.some(within)) return { label: 'Uncovered', style: 'gap', glyph: '!' }
  const kind = row.coverage.find(within)?.kind
  const label = kind ? coverageLabels[kind] : 'Covered'
  return { label, style: kind ?? 'hostel', glyph: label[0] }
}

/**
 * The break curve and the night-by-night timeline share one horizontal axis: each closure date sits on
 * the boundary before its first closed night, so the selected closure is a single line through both.
 */
export function BreakChart({ explore, variant, scenario, rows, selected, onClosure, onStudent }: {
  explore: Explore; variant: Variant; scenario: Scenario; rows: StudentImpact[]; selected: string
  onClosure: (closure: string) => void; onStudent: (id: string) => void
}) {
  // Nights before the earliest closure in the operating window are identical under every option, so the
  // shared axis starts there and the curve uses the full width.
  const nights = decisionNights(scenario.rows, explore.limits.earliest)
  const at = (date: string) => nights.length
    ? 100 * ((Date.parse(date) - Date.parse(nights[0])) / DAY) / nights.length : 0
  const peak = Math.max(...Object.values(explore.variants).flatMap(entry => entry.scenarios.map(item => item.nights)))
  const top = Math.max(8, Math.ceil((peak + 2) / 2) * 2)
  const y = (count: number) => 100 * (1 - count / top)
  const active = explore.variants[variant]
  const path = (scenarios: Scenario[]) => scenarios.map((item, index) => `${index ? 'L' : 'M'}${at(item.closure)},${y(item.nights)}`).join(' ')
  const area = (scenarios: Scenario[]) => `${path(scenarios)} L${at(scenarios.at(-1)!.closure)},100 L${at(scenarios[0].closure)},100 Z`
  const earliest = active.earliest_without_known_gaps
  const safeStart = earliest ? at(earliest) : 100
  const summary = active.scenarios.map(item => `${day(item.closure)} ${nightText(item.nights)}`).join(', ')
  const cut = at(scenario.closure)

  return <div className="break-chart" style={{ '--cut': `${cut}%` } as CSSProperties}>
    <div className="curve-stage">
      <p className="axis-title" aria-hidden="true">Uncovered nights<br />by closure date</p>
      <p className="sr-only">Uncovered nights by closure date, {variant === 'pending' ? 'with the guesthouse stay pending' : 'assuming the guesthouse stay is confirmed'}: {summary}.</p>
      <div className="curve-plot" aria-hidden="true">
        {earliest && <div className="safe-zone" style={{ left: `calc(${safeStart}% - 1.2rem)` }}>
          <span>No known gaps</span>
        </div>}
        <div className="closed-zone" />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs>
            <linearGradient id="area-pending" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#DC4545" stopOpacity=".55" /><stop offset="1" stopColor="#DC4545" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="area-assumed_confirmed" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#15966B" stopOpacity=".55" /><stop offset="1" stopColor="#15966B" stopOpacity="0" />
            </linearGradient>
          </defs>
          {(['pending', 'assumed_confirmed'] as Variant[]).map(name => {
            const scenarios = explore.variants[name].scenarios
            return <g key={name} className={`series ${name} ${name === variant ? 'active' : 'muted'}`}>
              <path className="series-area" d={area(scenarios)} fill={`url(#area-${name})`} />
              <path className="series-line" d={path(scenarios)} vectorEffect="non-scaling-stroke" />
            </g>
          })}
        </svg>
        {explore.variants[variant === 'pending' ? 'assumed_confirmed' : 'pending'].scenarios.map(item =>
          <span key={item.closure} className={`ghost-dot ${variant === 'pending' ? 'assumed_confirmed' : 'pending'}`}
            style={{ left: `${at(item.closure)}%`, top: `${y(item.nights)}%` }} />)}
      </div>
      <span className="closes-label" aria-hidden="true">Hostel closes</span>
      <div className="cut-line" aria-hidden="true" />
      <div className="closure-picker" role="group" aria-label="Closure date">
        {active.scenarios.map(item => {
          const on = item.closure === scenario.closure
          const existing = item.closure === explore.existing_closure
          return <button key={item.closure} aria-pressed={on} onClick={() => onClosure(item.closure)}
            className={`${item.nights ? 'has-gap' : 'no-gap'} ${existing ? 'existing' : ''}`}
            style={{ left: `${at(item.closure)}%`, '--y': y(item.nights) / 100 } as CSSProperties}>
            <strong>{item.nights}</strong>
            <span className="dot" aria-hidden="true" />
            <span className="chip">
              <span className="chip-month">{day(item.closure).split(' ')[0]} </span>{Number(item.closure.slice(-2))}
              {existing && <span className="chip-note"> existing</span>}
            </span>
            <span className="sr-only">uncovered {item.nights === 1 ? 'night' : 'nights'}</span>
          </button>
        })}
      </div>
    </div>

    <div className="timeline-wrap">
      <table className="timeline">
        <caption className="sr-only">Accommodation coverage by night and fictional student</caption>
        <thead><tr><th scope="col">Student</th>{nights.map(night => {
          const closed = night >= scenario.closure
          return <th scope="col" key={night} className={`${closed ? 'closed' : ''} ${night === scenario.closure ? 'closure' : ''}`}>
            <span className="sr-only">{day(night)}{night === scenario.closure ? ', first closed night' : ''}</span>
            <span aria-hidden="true"><span className="night-month">{day(night).split(' ')[0]} </span>{Number(night.slice(-2))}</span>
          </th>
        })}
          <th scope="col" className="plan-column">Outcome</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} className={`${row.id === selected ? 'selected-row' : ''} row-${row.status}`}>
          <th scope="row">
            <button className="student-row" aria-pressed={row.id === selected} onClick={() => onStudent(row.id)}>Student {row.id}</button>
            <small className="row-hostel"><span className="nowrap">{row.hostel}</span> · <span className={row.required ? 'nowrap' : ''}>{departure(row)}</span></small>
            <small className="row-mobile-status">{row.status === 'unknown' ? 'Dates missing' : row.status === 'covered' ? 'Covered' : `${row.nights} uncovered`}</small>
          </th>
          {nights.map((night, index) => {
            const state = nightState(row, night)
            const previous = index ? nightState(row, nights[index - 1]).style : ''
            const next = index < nights.length - 1 ? nightState(row, nights[index + 1]).style : ''
            const joins = `${previous === state.style ? 'join-left' : ''} ${next === state.style ? 'join-right' : ''}`
            return <td key={night} className={`${night >= scenario.closure ? 'closed' : ''} ${night === scenario.closure ? 'closure' : ''}`}>
              {/* Keyed by state so only cells whose coverage changes replay the transition. */}
              <span key={state.style} className={`night ${state.style} ${state.style === 'none' ? '' : joins}`} title={state.label}>
                <span className="sr-only">{state.label}</span>
                <span aria-hidden="true">{state.glyph}</span>
              </span>
            </td>
          })}
          <td className="plan-column"><Status row={row} /></td>
        </tr>)}</tbody>
      </table>
    </div>
  </div>
}

export type Step = { closure: string; variant: Variant; title: string; detail: string }

export function walkthroughSteps(explore: Explore): Step[] {
  const pendingProposed = explore.variants.pending.scenarios.find(item => item.closure === explore.proposed_closure)
  const target = explore.variants.assumed_confirmed.earliest_without_known_gaps
  if (!pendingProposed || !target || target === explore.proposed_closure) return []
  const { place } = explore.alternative
  return [
    { closure: explore.proposed_closure, variant: 'pending', title: `Close ${day(explore.proposed_closure)}`, detail: 'As proposed' },
    { closure: target, variant: 'pending', title: `Close ${day(target)}`, detail: 'Stay still pending' },
    { closure: target, variant: 'assumed_confirmed', title: 'Stay confirmed', detail: `If ${place.split(' ')[0]} confirms` },
  ]
}

export function Outcome({ row, scenario, explore, assumed, live }: {
  row: StudentImpact; scenario: Scenario; explore: Explore; assumed: boolean; live?: React.ReactNode
}) {
  const nights = rosterNights(scenario.rows).filter(night => row.required && row.required.start <= night && night < row.required.end)
  const isAlternative = row.id === explore.alternative.student_id
  const verdict = row.status === 'unknown'
    ? 'Travel dates not submitted'
    : row.status === 'covered'
      ? `A bed every night until ${day(row.required!.end)}`
      : `${nightText(row.nights ?? 0)} with nowhere confirmed to sleep`
  return <section className={`card outcome outcome-${row.status}`} aria-labelledby="student-heading">
    <div className="outcome-head">
      <div>
        <h2 id="student-heading">Student {row.id}</h2>
        <p>{row.hostel} · {departure(row)} · What-if at {day(scenario.closure)}</p>
      </div>
      <Status row={row} />
    </div>
    <p className="verdict" aria-live="polite">
      <span className="verdict-icon" aria-hidden="true">{row.status === 'covered' ? <BedDouble size={22} /> : row.status === 'unknown' ? <CircleHelp size={22} /> : <AlertCircle size={22} />}</span>
      {verdict}
    </p>
    {nights.length > 0 && <ol className="bed-strip" aria-label={`Student ${row.id}’s nights`}>
      {nights.map(night => {
        const state = nightState(row, night)
        return <li key={night} className={state.style}>
          <span key={state.style} className="bed-fill" aria-hidden="true" />
          <span className="bed-date">{day(night)}</span>
          <span className="bed-label">{state.label}</span>
        </li>
      })}
    </ol>}
    <p className="reason">{row.status === 'unknown'
      ? 'Required stay dates are missing, so BreakGraph cannot call this student safe.'
      : row.status === 'covered'
        ? `Every night until ${day(row.required!.end)} has confirmed coverage in this what-if.`
        : `Needs a bed until ${day(row.required!.end)}. The hostel closes ${day(scenario.closure)}, leaving ${nightText(row.nights ?? 0)} with no confirmed place to stay.`}</p>
    {row.gaps.length > 0 && <p className="reason">Uncovered ranges (end date excluded): {row.gaps.map(dateRange).join(', ')}.</p>}
    {isAlternative && assumed && row.status === 'covered' && <p className="reason assumed-note">
      This assumes {explore.alternative.place} confirms. It is a what-if, not a booking.</p>}
    {live}
  </section>
}
