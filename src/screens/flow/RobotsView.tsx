import { useState } from 'react'
import { Icon } from '../../components/Icon'
import type { FlowConfig } from './config'
import type { FlowData } from './load'
import { daysBetween, nestEmbedded, shortSha, stageText } from './model'

export function RobotsView({ data, flow, visible, now, onOpen }: { data: FlowData; flow: FlowConfig; visible: Set<number>; now: number; onOpen: (n: number) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className="fl-robots">
      {data.targets.map((t, ti) => (
        <section key={t.name} className="card fl-robot-group">
          <h2 className="ck-h2">
            {t.name}
            {t.stage !== t.name && <span className="muted"> · {t.stage}</span>}
          </h2>
          <ul>
            {t.images.map((img, ii) => {
              const key = `${ti}:${ii}`
              const idx = [...visible].filter((i) => data.pullRequests[i].deployments[ti]?.[ii])
              idx.sort((a, b) => {
                const pa = data.pullRequests[a].deployments[ti][ii]!.timestamp
                const pb = data.pullRequests[b].deployments[ti][ii]!.timestamp
                return pb - pa || data.pullRequests[b].number - data.pullRequests[a].number
              })
              const rows = nestEmbedded(data.pullRequests, idx)
              const newest = idx.length ? data.pullRequests[idx[0]].deployments[ti][ii]! : null
              const isOpen = open === key
              return (
                <li key={img}>
                  <button className="fl-robot" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : key)}>
                    <span className="fl-robot-name">{img}</span>
                    <span className="muted fl-robot-rev">{t.revisions[ii] ? shortSha(t.revisions[ii] as string) : ''}</span>
                    <span className="fl-robot-count">
                      {idx.length} {idx.length === 1 ? 'pull request' : 'pull requests'}
                      {newest && <span className="muted"> · newest {daysBetween(newest.timestamp, now)} d</span>}
                    </span>
                    <Icon name={isOpen ? 'chevronUp' : 'chevronDown'} size={16} className="fg-muted" />
                  </button>
                  {isOpen && (
                    <ul className="fl-robot-prs">
                      {rows.map(([i, depth], k) => {
                        const pr = data.pullRequests[i]
                        const pin = pr.deployments[ti][ii]!
                        const stage = stageText(flow, pr)
                        return (
                          <li key={`${i}-${k}`}>
                            <button className="fl-robot-pr" style={{ ['--depth' as string]: depth }} onClick={() => onOpen(pr.number)}>
                              <span className="tone-success fl-robot-days">{daysBetween(pin.timestamp, now)} d</span>
                              <span className="muted">#{pr.number}</span>
                              <span className="fl-robot-title">
                                {depth > 0 && <span className="muted">└ </span>}
                                {pr.title}
                              </span>
                              {flow.branches.length > 0 && <span className={`fl-stage tone-${stage.tone}`}>{stage.text}</span>}
                            </button>
                          </li>
                        )
                      })}
                      {!rows.length && <li className="muted fl-robot-empty">No tracked pull request on {img}.</li>}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
