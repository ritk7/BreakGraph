import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, AlertCircle, ArrowRight, Bell, Check, CircleHelp, Cloud, FlaskConical, Moon, ShieldCheck, Users,
} from 'lucide-react'
import { api, liveSource, readOnly } from './api'
import type { Dashboard, DateRange, Explore, Review, Scenario, StudentImpact, Updates, Variant } from './api'
import '@fontsource-variable/inter'
import './style.css'

const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const day = (iso: string) => formatDate.format(new Date(iso))
const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const nightText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`
const studentText = (count: number) => `${count} ${count === 1 ? 'student' : 'students'}`
const planText = (count: number) => `${count} incomplete ${count === 1 ? 'plan' : 'plans'}`
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'
const optionsBetween = (start: string, end: string) => {
  const cursor = new Date(start)
  const days: string[] = []
  while (cursor <= new Date(end)) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

function headline(scenario: Scenario) {
  const closure = day(scenario.closure)
  if (!scenario.affected) {
    return scenario.unknown
      ? `A ${closure} closure leaves no known gaps, but ${studentText(scenario.unknown)} ${scenario.unknown === 1 ? 'has' : 'have'} not submitted dates.`
      : `A ${closure} closure leaves no known accommodation gaps.`
  }
  return `A ${closure} closure leaves ${studentText(scenario.affected)} with ${nightText(scenario.nights)} and no confirmed place to stay.`
}

function Status({ row }: { row: StudentImpact }) {
  if (row.status === 'unknown') return <span className="status unknown"><CircleHelp size={14} /> Dates missing</span>
  if (row.status === 'covered') return <span className="status covered"><Check size={14} /> Covered</span>
  return <span className="status affected"><AlertCircle size={14} /> {nightText(row.nights ?? 0)} uncovered</span>
}

function departure(row: StudentImpact) {
  return row.required ? `Departs ${day(row.required.end)}` : 'Departure date not submitted'
}

function Timeline({ rows, roster, closure, selected, onSelect }: {
  rows: StudentImpact[]; roster: StudentImpact[]; closure: string; selected: string
  onSelect: (id: string) => void
}) {
  const dates = roster.flatMap(row => row.required ? [row.required.start, row.required.end] : []).sort()
  const lastDate = dates.at(-1)
  const nights = dates[0] && lastDate ? optionsBetween(dates[0], lastDate).slice(0, -1) : []
  return <div className="timeline-wrap">
    <table className="timeline">
      <caption className="sr-only">Accommodation coverage by night and fictional student</caption>
      <thead><tr><th scope="col">Student</th>{nights.map(night =>
        <th scope="col" className={night === closure ? 'closure' : ''} key={night}>
          <span className="sr-only">{day(night)}{night === closure ? ', first closed night' : ''}</span>
          <span aria-hidden="true"><span className="night-month">{day(night).split(' ')[0]} </span>{Number(night.slice(-2))}</span>
        </th>)}
        <th scope="col" className="plan-column">Outcome</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} className={row.id === selected ? 'selected-row' : ''}>
        <th scope="row">
          <button className="student-row" aria-pressed={row.id === selected} onClick={() => onSelect(row.id)}>Student {row.id}</button>
          <small className="row-hostel">{row.hostel} · {departure(row)}</small>
          <small className="row-mobile-status">{row.status === 'unknown' ? 'Dates missing' : row.status === 'covered' ? 'Covered' : `${row.nights} uncovered`}</small>
        </th>
        {nights.map(night => {
          const within = (range: DateRange) => range.start <= night && night < range.end
          const gap = row.gaps.some(within)
          const kind = row.coverage.find(within)?.kind
          let label = 'Outside required stay'
          if (!row.required) label = 'Unknown'
          else if (within(row.required)) {
            const coverageLabels = { hostel: 'Hostel', alternative: 'Alternative', exception: 'Exception' }
            label = gap ? 'Uncovered' : kind ? coverageLabels[kind] : 'Covered'
          }
          const style = label === 'Outside required stay' ? 'none'
            : label === 'Uncovered' ? 'gap' : label === 'Unknown' ? 'uncertain' : kind
          return <td className={night === closure ? 'closure' : ''} key={night}>
            {/* Keyed by state so only cells whose coverage changes replay the transition. */}
            <span key={style} className={`night ${style}`} title={label}>
              <span className="sr-only">{label}</span>
              <span aria-hidden="true">{gap ? '!' : !row.required ? '?' : label === 'Outside required stay' ? '·' : label[0]}</span>
            </span>
          </td>
        })}
        <td className="plan-column"><Status row={row} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

const CHART = { width: 640, height: 250, left: 40, right: 16, top: 48, bottom: 40, inset: 36 }

function BreakCurve({ explore, variant, closure, onSelect }: {
  explore: Explore; variant: Variant; closure: string; onSelect: (closure: string) => void
}) {
  const closures = explore.variants.pending.scenarios.map(scenario => scenario.closure)
  const peak = Math.max(...Object.values(explore.variants).flatMap(entry => entry.scenarios.map(item => item.nights)))
  const top = Math.max(8, Math.ceil((peak + 2) / 2) * 2)
  const plotWidth = CHART.width - CHART.left - CHART.right
  const plotHeight = CHART.height - CHART.top - CHART.bottom
  const step = closures.length > 1 ? (plotWidth - 2 * CHART.inset) / (closures.length - 1) : 0
  const x = (index: number) => CHART.left + CHART.inset + index * step
  const y = (nights: number) => CHART.top + plotHeight * (1 - nights / top)
  const ticks = [0, top / 2, top]
  const active = explore.variants[variant]
  const selectedIndex = closures.indexOf(closure)
  const earliest = active.earliest_without_known_gaps
  const existingIndex = closures.indexOf(explore.existing_closure)
  const line = (scenarios: Scenario[]) => scenarios.map((item, index) => `${index ? 'L' : 'M'}${x(index)},${y(item.nights)}`).join(' ')
  const area = (scenarios: Scenario[]) => `${line(scenarios)} L${x(scenarios.length - 1)},${y(0)} L${x(0)},${y(0)} Z`
  const summary = active.scenarios.map(item => `${day(item.closure)} ${nightText(item.nights)}`).join(', ')
  return <svg className="curve" viewBox={`0 0 ${CHART.width} ${CHART.height}`} role="img"
    aria-label={`Uncovered nights by closure date, ${variant === 'pending' ? 'with the guesthouse stay pending' : 'assuming the guesthouse stay is confirmed'}: ${summary}.`}>
    {ticks.map(tick => <g key={tick} aria-hidden="true">
      <line className="curve-grid" x1={CHART.left} x2={CHART.width - CHART.right} y1={y(tick)} y2={y(tick)} />
      <text className="curve-tick" x={CHART.left - 10} y={y(tick) + 4} textAnchor="end">{tick}</text>
    </g>)}
    <text className="curve-axis" x={CHART.left} y={16}>Uncovered nights across the fictional roster</text>
    {earliest && closures.includes(earliest) && <g className="curve-safe" aria-hidden="true">
      <rect x={x(closures.indexOf(earliest)) - step / 2} y={CHART.top - 22}
        width={CHART.width - CHART.right - x(closures.indexOf(earliest)) + step / 2} height={y(0) - CHART.top + 22} rx={8} />
      <text x={x(closures.indexOf(earliest)) - step / 2 + 8} y={CHART.top - 8}>
        <tspan className="safe-long">No known gaps</tspan><tspan className="safe-short">No gaps</tspan>
      </text>
    </g>}
    {selectedIndex >= 0 && <line className="curve-selected" style={{ transform: `translateX(${x(selectedIndex)}px)` }}
      x1={0} x2={0} y1={Math.min(y(active.scenarios[selectedIndex].nights) + 10, y(0))} y2={y(0)} />}
    {(['pending', 'assumed_confirmed'] as Variant[]).map(name => {
      const scenarios = explore.variants[name].scenarios
      const on = name === variant
      return <g key={name} className={`curve-series ${name} ${on ? 'active' : 'muted'}`} aria-hidden="true">
        <path className="curve-area" d={area(scenarios)} />
        <path className="curve-line" d={line(scenarios)} />
        {scenarios.map((item, index) => <g key={item.closure} className="curve-point" onClick={() => onSelect(item.closure)}>
          <circle cx={x(index)} cy={y(item.nights)} r={on ? (index === selectedIndex ? 8 : 6) : 4} />
          {on && <text x={x(index)} y={y(item.nights) - 13} textAnchor="middle">{item.nights}</text>}
          <rect className="curve-hit" x={x(index) - 22} y={CHART.top - 10} width={44} height={plotHeight + 20} />
        </g>)}
      </g>
    })}
    {closures.map((item, index) => <text key={item} aria-hidden="true" className={`curve-date ${index === selectedIndex ? 'on' : ''}`}
      x={x(index)} y={CHART.height - 16} textAnchor="middle">{day(item)}</text>)}
    {existingIndex >= 0 && <text aria-hidden="true" className="curve-existing" x={x(existingIndex)} y={CHART.height - 2} textAnchor="middle">existing</text>}
  </svg>
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [explore, setExplore] = useState<Explore>()
  const [exploreError, setExploreError] = useState('')
  const [variant, setVariant] = useState<Variant>('pending')
  const [closure, setClosure] = useState('')
  const [selected, setSelected] = useState('C')
  const [allRows, setAllRows] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(true)
  const [simulationStale, setSimulationStale] = useState(false)
  const [review, setReview] = useState<Review>()
  const [noticeView, setNoticeView] = useState(false)
  const [noticeStudent, setNoticeStudent] = useState('')
  const [updates, setUpdates] = useState<Updates>()
  const [updatesError, setUpdatesError] = useState('')
  const [updatesRefresh, setUpdatesRefresh] = useState(0)
  const [approved, setApproved] = useState(false)

  const refresh = useCallback(async (dates?: { proposed: string; comparison: string }) => {
    const query = dates ? `?${new URLSearchParams(dates)}` : ''
    try {
      setData(await api<Dashboard>(`/simulation${query}`))
      setSimulationStale(false)
    } catch (cause) {
      setSimulationStale(true)
      throw cause
    }
  }, [])

  const loadExplore = useCallback(async () => {
    try {
      const next = await api<Explore>('/simulation?view=explore')
      if (next.kind !== 'hypothetical' || !next.variants?.pending?.scenarios.length) {
        throw new Error('The explorer is unavailable on this API version.')
      }
      setExplore(next)
      setClosure(current => current || next.proposed_closure)
      setExploreError('')
    } catch (cause) {
      setExploreError(errorMessage(cause))
    }
  }, [])

  useEffect(() => {
    void Promise.all([
      refresh().catch(cause => setError(errorMessage(cause))),
      loadExplore(),
    ]).finally(() => setBusy(false))
  }, [refresh, loadExplore])

  useEffect(() => {
    if (!noticeView) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function fetchUpdates() {
      try {
        const query = noticeStudent ? `?${new URLSearchParams({ student_id: noticeStudent })}` : ''
        const next = await api<Updates>(`/updates${query}`)
        if (!active) return
        setUpdates(next)
        setUpdatesError('')
        if (next.delivery.status === 'pending' || next.delivery.status === 'partial') {
          timer = setTimeout(fetchUpdates, 1500)
        }
      } catch (cause) {
        if (active) {
          setUpdates(undefined)
          setUpdatesError(errorMessage(cause))
        }
      }
    }
    void fetchUpdates()
    return () => { active = false; clearTimeout(timer) }
  }, [noticeView, noticeStudent, updatesRefresh])

  async function act(work: () => Promise<void>, checkLatestOnFailure = false) {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await work()
    } catch (cause) {
      setError(errorMessage(cause))
      if (checkLatestOnFailure) {
        try {
          await refresh(dates)
        } catch (refreshError) {
          setError(`${errorMessage(cause)} Refresh failed: ${errorMessage(refreshError)}`)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function change(path: string, payload: object, success: string) {
    await act(async () => {
      await api(path, payload)
      setFeedback(success)
      try {
        await refresh(dates)
      } catch (cause) {
        setError(`Could not refresh the simulation. ${errorMessage(cause)}`)
      }
    }, true)
  }

  const dates = data && { proposed: data.proposed.closure, comparison: data.comparison.closure }
  const canWrite = !readOnly && !busy && !simulationStale
  const noticeCount = updates && updates.policy_version === data?.policy_version
    && updates.itinerary_version === data.itinerary_version ? updates.delivery.delivered : data?.notices.length
  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }

  const scenarios = explore?.variants[variant].scenarios
  const scenario = scenarios?.find(item => item.closure === closure) ?? scenarios?.[0]
  const existing = scenarios?.find(item => item.closure === explore?.existing_closure)
  const pendingSafe = explore?.variants.pending.earliest_without_known_gaps
  const assumedSafe = explore?.variants.assumed_confirmed.earliest_without_known_gaps
  const assumed = variant === 'assumed_confirmed'
  const row = scenario?.rows.find(student => student.id === selected)
  const visibleRows = scenario?.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []

  return <>
    <header className="topbar">
      <div className="shell nav">
        <a className="brand" href="./"><span className="brand-mark"><Activity size={21} /></span>BreakGraph</a>
        <div className="nav-right">
          <span className="demo-label">Fictional demo data</span>
          {data && !readOnly && <button className="nav-button" onClick={() => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeStudent('')
            setNoticeView(true)
          }} aria-label="Open targeted updates">
            <Bell size={17} /> <span>Updates</span> {!simulationStale && <span className="count" title="Delivered updates">{noticeCount}</span>}
          </button>}
        </div>
      </div>
    </header>
    <main className="shell main">
      <div className="page-heading">
        <div><h1>Winter Housing Simulator</h1><p>Test a hostel closure date before students lose a place to stay.</p></div>
      </div>
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}
      {!explore && !exploreError && busy && <p role="status">Calculating housing coverage…</p>}

      {exploreError && <p className="message bad" role="alert">What-if explorer unavailable. {exploreError}
        {' '}<button className="secondary compact" onClick={() => void loadExplore()}>Retry</button></p>}

      {explore && scenario && existing && <section className="card hero" aria-labelledby="explorer-heading">
        <p className="eyebrow"><FlaskConical size={15} /> What-if explorer · fictional roster · nothing is saved</p>
        <h2 id="explorer-heading" className="headline" aria-live="polite">{headline(scenario)}</h2>
        <p className="subline">
          Earliest closure with no known gaps: <strong>{pendingSafe ? day(pendingSafe) : 'none in window'}</strong> while
          Student {explore.alternative.student_id}’s guesthouse stay is pending, or <strong>{assumedSafe ? day(assumedSafe) : 'none in window'}</strong> if
          it is confirmed. {scenario.unknown > 0 && <>{planText(scenario.unknown)} still {scenario.unknown === 1 ? 'needs' : 'need'} follow-up.</>}
        </p>

        <div className="hero-grid">
          <div className="curve-card">
            <BreakCurve explore={explore} variant={variant} closure={scenario.closure} onSelect={setClosure} />
            <div className="closure-picker" role="group" aria-label="Closure date">
              {scenarios!.map(item => <button key={item.closure} aria-pressed={item.closure === scenario.closure}
                onClick={() => setClosure(item.closure)}>
                <span>{day(item.closure)}{item.closure === explore.existing_closure ? ' · existing' : ''}</span>
                <strong>{item.nights}</strong>
                <span className="sr-only">uncovered {item.nights === 1 ? 'night' : 'nights'}</span>
              </button>)}
            </div>
          </div>
          <div className="hero-side">
            <div className="stats" aria-label="Hypothetical impact" aria-live="polite">
              <div className={scenario.affected ? 'stat danger' : 'stat'}><Users size={17} /><div><h3>Affected students</h3><strong>{scenario.affected}</strong><p>{existing.affected} at existing {day(existing.closure)}</p></div></div>
              <div className={scenario.nights ? 'stat danger' : 'stat safe'}><Moon size={17} /><div><h3>Uncovered nights</h3><strong>{scenario.nights}</strong><p>{existing.nights} at existing {day(existing.closure)}</p></div></div>
              <div className={scenario.unknown ? 'stat unresolved' : 'stat'}><CircleHelp size={17} /><div><h3>Incomplete plans</h3><strong>{scenario.unknown}</strong><p>{scenario.unknown ? 'Never counted as safe' : 'All dates supplied'}</p></div></div>
            </div>
            <div className="hypothesis" role="group" aria-labelledby="hypothesis-label">
              <p id="hypothesis-label"><strong>Hypothesis:</strong> Student {explore.alternative.student_id} stays at {explore.alternative.place}, {dateRange(explore.alternative)}</p>
              <div className="toggle">
                <button aria-pressed={!assumed} onClick={() => setVariant('pending')}>Stay pending</button>
                <button aria-pressed={assumed} onClick={() => setVariant('assumed_confirmed')}>Assume confirmed</button>
              </div>
              <p className="hint">This only changes the what-if. It never confirms the stay or changes the live policy.</p>
            </div>
            <div className="legend curve-legend" aria-hidden="true">
              <span className="key pending">Stay pending</span>
              <span className="key assumed">Stay assumed confirmed</span>
            </div>
          </div>
        </div>

        <div className="hero-heading">
          <div>
            <h3 className="timeline-title">Who loses a bed, night by night</h3>
            <p>What-if: closure begins {day(scenario.closure)}, guesthouse stay {assumed ? 'assumed confirmed' : 'pending'}.</p>
          </div>
          <button className="secondary compact" aria-pressed={allRows}
            onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button>
        </div>
        <Timeline rows={visibleRows} roster={scenario.rows} closure={scenario.closure} selected={selected} onSelect={setSelected} />
        <div className="timeline-caption">
          <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span><span className="none">· Outside stay</span></div>
          <p>Each column is one night. Departure dates are excluded.</p>
        </div>
      </section>}

      {(explore || data) && <div className="details detail-grid">
        {row && explore && <section className="card panel student-detail" aria-labelledby="student-heading">
          <div className="panel-heading">
            <div>
              <h2 id="student-heading">Student {row.id}</h2>
              <p>{row.hostel} · {departure(row)} · What-if at {day(scenario!.closure)}</p>
            </div>
            <Status row={row} />
          </div>
          <p className="reason">{row.status === 'unknown'
            ? 'Required stay dates are missing, so BreakGraph cannot call this student safe.'
            : row.status === 'covered'
              ? `Every night until ${day(row.required!.end)} has confirmed coverage in this what-if.`
              : `Needs a bed until ${day(row.required!.end)}. The hostel closes ${day(scenario!.closure)}, leaving ${nightText(row.nights ?? 0)} with no confirmed place to stay.`}</p>
          {row.gaps.length > 0 && <p className="reason">Uncovered ranges (end date excluded): {row.gaps.map(dateRange).join(', ')}.</p>}
          {row.id === explore.alternative.student_id && <div className="alternative-box">
            <dl>
              <div><dt>What-if</dt><dd>{explore.alternative.place}, {dateRange(explore.alternative)}: {assumed ? 'assumed confirmed' : 'pending'}</dd></div>
              {data && <div><dt>Live record ({liveSource})</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'} · itinerary v{data.itinerary_version}</dd></div>}
            </dl>
            {data && !data.alternative.confirmed && !readOnly && <button className="secondary compact" disabled={!canWrite}
              onClick={() => change('/confirm-alternative', request!, 'Student C’s alternative stay was confirmed.')}>
              Confirm stay in live record <Check size={15} /></button>}
          </div>}
        </section>}

        {data && request && dates && <section className="card panel live-panel" aria-labelledby="live-heading">
          <div className="section-title"><Cloud size={18} /><h2 id="live-heading">Live policy</h2>
            <span className="source">{readOnly ? 'Read from AWS' : liveSource === 'AWS' ? 'Signed AWS operator' : 'Local demo server'}</span></div>
          {simulationStale && <div className="message bad">
            Showing the last successful simulation. Refresh before changing a plan or policy.
            {' '}<button className="secondary compact" disabled={busy} onClick={() => act(() => refresh(dates))}>Refresh simulation</button>
          </div>}
          <dl className="live-facts">
            <div><dt>Published closure</dt><dd>{day(data.baseline.closure)}</dd></div>
            <div><dt>Versions</dt><dd>Policy v{data.policy_version} · Itinerary v{data.itinerary_version}</dd></div>
            <div><dt>Student {data.alternative.student_id}’s stay</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'}</dd></div>
          </dl>
          <label className="comparison-label">{readOnly ? 'Proposed closure (check only)' : 'Proposed closure to publish'}
            <select disabled={busy} value={dates.proposed} onChange={event => {
              const proposed = event.target.value
              void act(() => refresh({ ...dates, proposed }))
            }}>
              {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
            </select>
          </label>
          <p className="comparison-result" aria-live="polite">Using live records: <strong>{studentText(data.proposed.affected)} · {nightText(data.proposed.nights)} uncovered</strong> · {planText(data.proposed.unknown)}</p>
          {readOnly
            ? <p className="hint"><ShieldCheck size={14} /> Read-only. Reviews, confirmations and publishing require the IAM-signed operator.</p>
            : <button className="primary full" disabled={!canWrite || data.proposed.closure === data.baseline.closure}
              onClick={() => act(async () => { setApproved(false); setReview(await api('/review', request)) }, true)}>
              Review policy <ArrowRight size={17} />
            </button>}
        </section>}
      </div>}

      {review && request && <Dialog title="Review policy" onClose={() => setReview(undefined)} busy={busy}>
        <p>Publish the {day(request.closure)} closure and create {review.notices.length} targeted in-app {review.notices.length === 1 ? 'update' : 'updates'}.</p>
        <ul className="notice-list">{review.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
        <label className="approval"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> I reviewed the housing impacts and targeted updates.</label>
        <button className="primary full" disabled={!canWrite || !approved} onClick={() => {
          setReview(undefined)
          void change('/publish', { ...request, token: review.token, approved }, 'Policy published.')
        }}>Publish policy <ArrowRight size={17} /></button>
      </Dialog>}
      {noticeView && <Dialog title="Targeted updates" onClose={() => setNoticeView(false)}>
        <label className="comparison-label">Student inbox preview
          <select value={noticeStudent} onChange={event => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeStudent(event.target.value)
          }}>
            <option value="">All delivered updates</option>
            {data?.proposed.rows.map(student =>
              <option value={student.id} key={student.id}>Student {student.id}</option>)}
          </select>
        </label>
        {updatesError && <p className="message bad" role="alert">Delivery status is unavailable. {updatesError}</p>}
        {!updates && !updatesError && <p role="status">Checking delivery status…</p>}
        {updates && <>
          <p className="muted">Policy v{updates.policy_version} · Itinerary v{updates.itinerary_version}</p>
          {noticeStudent ? <StudentInbox student={noticeStudent} updates={updates} /> : <>
            <p role="status">{updates.delivery.status === 'none' ? 'No targeted updates for this version.'
            : updates.delivery.status === 'delivered' ? `Delivered ${updates.delivery.delivered} of ${updates.delivery.expected} updates.`
            : `Delivery pending. ${updates.delivery.delivered} of ${updates.delivery.expected} updates delivered.`}</p>
            <ul className="notice-list">{updates.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
          </>}
        </>}
        <button className="secondary compact" onClick={() => {
          setUpdates(undefined)
          setUpdatesError('')
          setUpdatesRefresh(value => value + 1)
        }}>Refresh updates</button>
      </Dialog>}
    </main>
  </>
}

function StudentInbox({ student, updates }: { student: string; updates: Updates }) {
  const notices = updates.notices.filter(notice => notice.student_id === student)
  const pending = updates.delivery.status === 'pending' || updates.delivery.status === 'partial'
  return <section className="phone" aria-label={`Student ${student} inbox`}>
    <p className="phone-title">Student {student} · Housing inbox</p>
    {notices.length > 0
      ? <ul className="notice-list">{notices.map(notice =>
        <li key={notice.id}><strong>Housing update</strong><p>{notice.message}</p></li>)}</ul>
      : <p role="status">No delivered updates for Student {student}.{pending && ' Policy delivery is still in progress.'}</p>}
  </section>
}

function Dialog({ title, onClose, busy = false, children }: {
  title: string; onClose: () => void; busy?: boolean; children: React.ReactNode
}) {
  return <dialog aria-labelledby="dialog-title" ref={element => { if (element && !element.open) element.showModal() }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="panel-heading"><h2 id="dialog-title">{title}</h2><button className="secondary compact" disabled={busy} onClick={onClose}>Close</button></div>
    {children}
  </dialog>
}

createRoot(document.getElementById('root')!).render(<App />)
