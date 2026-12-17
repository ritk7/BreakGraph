import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, AlertCircle, ArrowRight, Bell, CalendarDays, Check,
  CircleHelp, GitCompareArrows, Moon, ShieldCheck, Users,
} from 'lucide-react'
import { api, readOnly } from './api'
import type { Dashboard, DateRange, Review, StudentImpact } from './api'
import '@fontsource-variable/inter'
import './style.css'

const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const day = (iso: string) => formatDate.format(new Date(iso))
const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const nightText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`
const optionsBetween = (start: string, end: string) => {
  const cursor = new Date(start)
  const days: string[] = []
  while (cursor <= new Date(end)) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

function Status({ row }: { row: StudentImpact }) {
  if (row.status === 'unknown') return <span className="status unknown"><CircleHelp size={14} /> Incomplete</span>
  if (row.status === 'covered') return <span className="status covered"><Check size={14} /> Covered</span>
  return <span className="status affected"><AlertCircle size={14} /> {nightText(row.nights ?? 0)} uncovered</span>
}

function Timeline({ rows, closure }: { rows: StudentImpact[]; closure: string }) {
  const dates = rows.flatMap(row => row.required ? [row.required.start, row.required.end] : []).sort()
  const lastDate = dates.at(-1)
  const nights = dates[0] && lastDate ? optionsBetween(dates[0], lastDate).slice(0, -1) : []
  return <div className="timeline-wrap">
    <table className="timeline">
      <caption className="sr-only">Proposed coverage by night and fictional student</caption>
      <thead><tr><th scope="col">Student</th>{nights.map(night =>
        <th scope="col" className={night === closure ? 'closure' : ''} key={night}>{day(night)}</th>)}
        <th scope="col">Plan status</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        <th scope="row">Student {row.id}<small>{row.hostel}</small></th>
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
            <span className={`night ${style}`} title={label}>
              <span className="sr-only">{label}</span>
              <span aria-hidden="true">{gap ? '!' : !row.required ? '?' : label === 'Outside required stay' ? '·' : label[0]}</span>
            </span>
          </td>
        })}
        <td><Status row={row} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [dates, setDates] = useState({ proposed: '', comparison: '' })
  const [selected, setSelected] = useState('C')
  const [allRows, setAllRows] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<Review>()
  const [noticeView, setNoticeView] = useState(false)
  const [approved, setApproved] = useState(false)

  const load = useCallback(async (current: typeof dates) => {
    const query = new URLSearchParams()
    if (current.proposed) query.set('proposed', current.proposed)
    if (current.comparison) query.set('comparison', current.comparison)
    return api<Dashboard>(`/simulation?${query}`)
  }, [])

  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    load(dates).then(result => { if (active) setData(result) })
      .catch((cause: Error) => { if (active) setError(cause.message) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [dates, load])

  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await work()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The request failed.')
      try {
        setData(await load(dates))
        setReview(undefined)
        setApproved(false)
      } catch {
        // Keep the last successful simulation visible.
      }
    } finally {
      setBusy(false)
    }
  }

  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }
  const row = data?.proposed.rows.find(student => student.id === selected)
  const visibleRows = data?.proposed.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []

  return <>
    <header className="topbar">
      <div className="shell nav">
        <a className="brand" href="./"><span className="brand-mark"><Activity size={21} /></span>BreakGraph</a>
        <div className="nav-right">
          <span className="demo-label">Fictional demo data</span>
          {data && !readOnly && <button className="nav-button" onClick={() => setNoticeView(true)} aria-label="Open targeted updates">
            <Bell size={17} /> <span>Updates</span> <span className="count">{data.notices.length}</span>
          </button>}
        </div>
      </div>
    </header>
    <main className="shell main">
      <div className="page-heading">
        <div><h1>Winter Housing Simulator</h1><p>See who needs a place to stay before changing hostel closure dates.</p></div>
        {data && request && !readOnly && <button className="primary" disabled={busy || data.proposed.closure === data.baseline.closure}
          onClick={() => act(async () => { setApproved(false); setReview(await api('/review', request)) })}>
          Review policy <ArrowRight size={17} />
        </button>}
      </div>
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}
      {!data && <p role="status">{error ? 'Reload to try the simulation again.' : 'Calculating housing coverage…'}</p>}
      {data && request && <>
        <section className="card dates" aria-label="Closure dates">
          <div className="date-field"><CalendarDays size={19} /><div><span>Existing closure</span><strong>{day(data.baseline.closure)}, 2026</strong></div></div>
          <div className="date-field"><CalendarDays size={19} /><label>Proposed closure
            <select disabled={busy} value={dates.proposed || data.proposed.closure}
              onChange={event => setDates({ ...dates, proposed: event.target.value })}>
              {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}, 2026</option>)}
            </select></label></div>
          <div className="date-field date-window"><ShieldCheck size={20} /><div><span>Confirmed operating window</span><strong>{day(data.limits.earliest)}–{day(data.limits.latest)}</strong></div></div>
        </section>
        <section className="stats" aria-label="Proposed impact" aria-live="polite">
          <div className="card stat"><span className="stat-icon red"><Users size={19} /></span><div><h2>Affected students</h2><strong>{data.proposed.affected}</strong><p>{data.baseline.affected} under existing policy</p></div></div>
          <div className="card stat"><span className="stat-icon red"><Moon size={19} /></span><div><h2>Uncovered nights</h2><strong>{data.proposed.nights}</strong><p>{data.baseline.nights} under existing policy</p></div></div>
          <div className="card stat"><span className="stat-icon amber"><CircleHelp size={19} /></span><div><h2>Incomplete plans</h2><strong>{data.proposed.unknown}</strong><p>Still awaiting required stay dates</p></div></div>
        </section>

        <div className="detail-grid">
          <section className="card panel">
            <div className="panel-heading"><div><h2>Accommodation timeline</h2><p>Proposed closure begins on {day(data.proposed.closure)}.</p></div>
              <button className="secondary compact" aria-pressed={allRows} onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button>
            </div>
            <Timeline rows={visibleRows} closure={data.proposed.closure} />
            <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span><span className="none">· Outside stay</span></div>
          </section>
          <div className="side-stack">
            <section className="card panel">
              <div className="section-title"><GitCompareArrows size={18} /><h2>Compare a closure</h2></div>
              <label className="comparison-label">Comparison date
                <select disabled={busy} value={dates.comparison || data.comparison.closure}
                  onChange={event => setDates({ ...dates, comparison: event.target.value })}>
                  {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
                </select>
              </label>
              <p className="comparison-result" aria-live="polite"><strong>{data.comparison.affected} affected</strong> <span>·</span> <strong>{nightText(data.comparison.nights)} uncovered</strong></p>
              <p className="muted">{data.comparison.unknown} incomplete {data.comparison.unknown === 1 ? 'plan' : 'plans'}</p>
              <button className="secondary full" disabled={busy || data.proposed.closure === data.comparison.closure}
                onClick={() => setDates({ ...dates, proposed: data.comparison.closure })}>Use comparison date <ArrowRight size={16} /></button>
            </section>
            {row && <section className="card panel">
              <div className="section-title"><Users size={18} /><h2>Student detail</h2></div>
              <label className="comparison-label">Fictional student
                <select value={selected} onChange={event => setSelected(event.target.value)}>
                  {data.proposed.rows.map(student => <option key={student.id} value={student.id}>Student {student.id}</option>)}
                </select>
              </label>
              <p className="student-status"><Status row={row} /></p>
              {row.required && <p className="muted">Required stay {dateRange(row.required)}. Departs {day(row.required.end)}.</p>}
              <p className="reason">{row.reason}</p>
              {row.gaps.length > 0 && <p className="reason">Uncovered ranges (end date excluded) {row.gaps.map(dateRange).join(', ')}.</p>}
              {row.id === data.alternative.student_id && <div className="alternative-box">
                <p><strong>{data.alternative.confirmed ? 'Alternative confirmed' : 'Pending alternative'}</strong><br />{dateRange(data.alternative)} at Cedar Guesthouse</p>
                {!data.alternative.confirmed && !readOnly && <button className="secondary full" disabled={busy}
                  onClick={() => act(async () => {
                    await api('/confirm-alternative', request)
                    setData(await load(dates))
                    setFeedback('Confirmed Student C’s alternative stay. All scenarios have been recalculated.')
                  })}>Confirm alternative <Check size={15} /></button>}
              </div>}
            </section>}
          </div>
        </div>
        <footer>Policy v{data.policy_version} <span>·</span> Itinerary v{data.itinerary_version}
          {readOnly && <><span>·</span> Hosted read-only demo</>}</footer>
      </>}
      {review && request && <Dialog title="Review policy" onClose={() => setReview(undefined)} busy={busy}>
        <p>Publish the {day(request.closure)} closure and create {review.notices.length} targeted in-app {review.notices.length === 1 ? 'update' : 'updates'}.</p>
        <ul className="notice-list">{review.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
        <label className="approval"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> I reviewed the housing impacts and targeted updates.</label>
        <button className="primary full" disabled={busy || !approved} onClick={() => act(async () => {
          await api('/publish', { ...request, token: review.token, approved })
          setReview(undefined)
          setData(await load(dates))
          setFeedback('Policy published. The targeted in-app updates are ready to view.')
        })}>Publish policy <ArrowRight size={17} /></button>
      </Dialog>}
      {noticeView && data && <Dialog title="Targeted updates" onClose={() => setNoticeView(false)}>
        {data.notices.length === 0 && <p>Published updates will appear here. The current inbox is empty.</p>}
        <ul className="notice-list">{data.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
      </Dialog>}
    </main>
  </>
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
