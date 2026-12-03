import type { ReactNode } from 'react'
import { Avatar } from '../../components/Avatar'
import { Markdown } from '../../components/Markdown'
import { relativeTime } from '../../lib/time'

export function TimelineComment({
  login,
  avatar,
  date,
  badge,
  body,
  href,
  isAuthor,
}: {
  login: string
  avatar?: string
  date: string
  badge?: ReactNode
  body: string | null
  href?: string
  isAuthor?: boolean
}) {
  return (
    <article className="tl-comment">
      <header className="tl-comment-head">
        {avatar && <Avatar src={avatar} size={28} alt="" />}
        <div className="tl-comment-who">
          <span className="tl-login">{login}</span>
          {isAuthor && <span className="tl-author-tag">Author</span>}
          <a className="tl-time" href={href} target="_blank" rel="noreferrer">
            {relativeTime(date)}
          </a>
        </div>
        {badge}
      </header>
      {body?.trim() && <Markdown source={body} className="tl-body" />}
    </article>
  )
}
