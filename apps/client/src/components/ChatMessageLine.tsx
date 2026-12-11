// One rendered line of chat.
//
// Extracted from ChatPanel so the history view renders identically by
// construction rather than by a copy that drifts. Anything about how a message
// LOOKS belongs here; anything about fetching, sending, or channel state stays in
// the panels.

import Badge from './Badge'
import { PetMark } from './Cosmetics'
import { withEmotes } from '../lib/emoteText'
import { openChronicle } from '../lib/chronicleLink'
import type { ReactNode } from 'react'
import LootShareChip from './LootShareChip'

export interface ChatMessage {
    id: number
    channel: string
    /** What a server line is about, where a player may hide that kind ('museum'; Settings > Chat). */
    topic?: string | null
    playerName: string
    /** Who sent a public line, for the ignore list (lib/ignores.ts). Absent on whispers and server lines. */
    playerId?: number | null
    guildTag: string | null
    badge?: string | null
    badgeKey?: string | null
    /** A supporter's name color (server services/store.ts NAME_COLORS), or none. */
    nameColor?: string | null
    /** The worn pet beside the badge (server services/pets.ts), and its emoji until its sprite exists. */
    petKey?: string | null
    petEmoji?: string | null
    message: string
    /** Emote keys this line may draw (server services/cosmetics.ts emotesFor). */
    emotes?: string[] | null
    /** A loot log shared to chat (server services/lootShares.ts): the line is its title, the chip opens its card. */
    lootShareId?: number | null
    timestamp: string      // display format HH:MM
    rawTimestamp: number   // unix ms for sorting
    isWhisper?: boolean
    whisperTo?: string
}

/** Channel colours are theme tokens (index.css, --chat-*), so a light theme inks them darker. */
export const CHANNEL_COLORS: Record<string, string> = {
    world: 'var(--chat-world)',
    region: 'var(--chat-region)',
    guild: 'var(--chat-guild)',
    trade: 'var(--chat-trade)',
    help: 'var(--chat-help)',
    whisper: 'var(--chat-whisper)',
    server: 'var(--chat-server)',
    forum: 'var(--chat-forum)',
}

export const CHANNEL_SHORT: Record<string, string> = {
    world: 'W',
    region: 'R',
    guild: 'G',
    trade: 'T',
    help: 'H',
    whisper: 'w',
    server: 'S',
}

// Web addresses in a message: http(s) or a bare www. Nothing else becomes a
// link, so a javascript: or data: address stays plain text. The match stops at
// whitespace, and trailing punctuation that ends a sentence is left outside.
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi
const URL_TRAILING = /[.,!?;:'")\]]+$/

/**
 * Plain text with its web addresses as links that open in a new tab. Built as
 * React elements, never HTML, so a message cannot inject markup.
 */
function linkify(text: string, keyPrefix: string): ReactNode[] {
    const nodes: ReactNode[] = []
    let lastIndex = 0
    let n = 0
    for (const match of text.matchAll(URL_PATTERN)) {
        const start = match.index ?? 0
        const raw = match[0]
        const url = raw.replace(URL_TRAILING, '')
        if (!url.includes('.')) continue
        if (start > lastIndex) nodes.push(text.slice(lastIndex, start))
        const href = /^https?:\/\//i.test(url) ? url : `https://${url}`
        nodes.push(
            <a key={`${keyPrefix}-u${n++}`} className="chat-link" href={href} target="_blank" rel="noopener noreferrer nofollow">
                {url}
            </a>,
        )
        lastIndex = start + url.length
    }
    if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
    return nodes
}

/** Turns [[FORUMLINK|id|label]] markers into clickable spans, and web addresses into links. */
export function renderMessageText(text: string, onOpenForum?: (threadId: number) => void, emotes?: string[] | null) {
    const plain = (t: string, k: string) => withEmotes(t, emotes, linkify).map((n, i) => <span key={`${k}-${i}`}>{n}</span>)
    const nodes: ReactNode[] = []
    const regex = /\[\[FORUMLINK\|(\d+)\|(.*?)\]\]/g
    let lastIndex = 0
    let match: RegExpExecArray | null
    let key = 0

    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) nodes.push(...plain(text.slice(lastIndex, match.index), `t${key}`))
        const threadId = parseInt(match[1])
        nodes.push(
            <span
                key={`fl-${key++}`}
                className="chat-forum-link"
                style={{ color: CHANNEL_COLORS.forum, cursor: 'pointer', textDecoration: 'underline' }}
                onClick={() => onOpenForum?.(threadId)}
            >
                {match[2]}
            </span>,
        )
        lastIndex = regex.lastIndex
    }

    if (lastIndex < text.length) nodes.push(...plain(text.slice(lastIndex), 'end'))
    return nodes
}

interface ChatMessageLineProps {
    msg: ChatMessage
    onOpenForum?: (threadId: number) => void
    /** Omitted in history, where there is no input box to type a reply into. */
    onPlayerClick?: (playerName: string) => void
    /** The line says the reader's name (lib/chatMention.ts). */
    mention?: boolean
}

export default function ChatMessageLine({ msg, onOpenForum, onPlayerClick, mention }: ChatMessageLineProps) {
    const lineClass = `chat-message${mention ? ' chat-mention' : ''}`
    // Wenna's midnight line: `__CHRONICLE__<day>__<text>` opens that page of
    // the book (services/chronicleComposer.ts, GameLayout.tsx listens).
    if (msg.message.startsWith('__CHRONICLE__')) {
        const [, , dayKey, ...rest] = msg.message.split('__')
        return (
            <div className="chat-message">
                <span className="chat-timestamp muted-text">{msg.timestamp}</span>
                {' '}
                <span className="chat-channel-tag" style={{ color: CHANNEL_COLORS['server'] }}>[S]</span>
                {' '}
                <span
                    className="chat-text chat-forum-link"
                    style={{ color: CHANNEL_COLORS['server'], cursor: 'pointer' }}
                    onClick={() => openChronicle(dayKey)}
                >
                    {rest.join('__')}
                </span>
            </div>
        )
    }

    // Forum notifications are encoded into the message text rather than carried
    // as a separate type, so they are detected the same way in both views.
    if (msg.message.startsWith('__FORUM__')) {
        const parts = msg.message.split('__')
        const threadId = parseInt(parts[2])
        const displayText = parts[3]

        return (
            <div className="chat-message">
                <span className="chat-timestamp muted-text">{msg.timestamp}</span>
                {' '}
                <span className="chat-channel-tag" style={{ color: CHANNEL_COLORS['forum'] }}>
                    [F]
                </span>
                {' '}
                <span
                    className="chat-text chat-forum-link"
                    style={{ color: CHANNEL_COLORS['forum'], cursor: 'pointer' }}
                    onClick={() => onOpenForum?.(threadId)}
                >
                    {displayText}
                </span>
            </div>
        )
    }

    // An emote ("/me waves", routes/chat.ts): the name and the action as one
    // italic line in the channel's colour, "Pendragon waves", with no colon.
    if (msg.message.startsWith('/me ')) {
        const color = CHANNEL_COLORS[msg.channel]
        return (
            <div className={lineClass}>
                <span className="chat-timestamp muted-text">{msg.timestamp}</span>
                {' '}
                <span className="chat-channel-tag" style={{ color }}>
                    [{CHANNEL_SHORT[msg.channel] || msg.channel}]
                </span>
                {' '}
                <span className="chat-action" style={{ color }}>
                    <span
                        className="chat-action-name"
                        onClick={() => onPlayerClick?.(msg.playerName)}
                        style={{ cursor: onPlayerClick ? 'pointer' : 'default' }}
                    >
                        {msg.playerName}
                    </span>
                    {' '}
                    {renderMessageText(msg.message.slice(4), onOpenForum, msg.emotes)}
                </span>
            </div>
        )
    }

    return (
        <div className={lineClass}>
            <span className="chat-timestamp muted-text">{msg.timestamp}</span>
            {' '}
            <span className="chat-channel-tag" style={{ color: CHANNEL_COLORS[msg.channel] }}>
                [{CHANNEL_SHORT[msg.channel] || msg.channel}]
            </span>
            {' '}
            <span
                className={`chat-player gold-text${msg.nameColor ? ` name-color-${msg.nameColor}` : ''}`}
                onClick={() => onPlayerClick?.(msg.playerName)}
                style={{ cursor: onPlayerClick ? 'pointer' : 'default' }}
            >
                {msg.playerName.split('_').map((part, i, arr) => (
                    <span key={i}>
                        {part}
                        {i < arr.length - 1 && (
                            <span style={{ fontFamily: 'Tahoma, sans-serif' }}>_</span>
                        )}
                    </span>
                ))}
                {/* Against the name, before the guild tag, matching the players
                    list. A title would push the message off the line, which is
                    why only the badge appears here. */}
                <Badge badgeKey={msg.badgeKey} glyph={msg.badge} size={13} title="A feat badge" />
                <PetMark petKey={msg.petKey} emoji={msg.petEmoji} size={14} />
                {msg.guildTag && <span className="chat-guild-tag">[{msg.guildTag}]</span>}
            </span>
            <span className="chat-colon muted-text">: </span>
            <span className="chat-text" style={{ color: CHANNEL_COLORS[msg.channel] }}>
                {msg.lootShareId
                    ? <LootShareChip id={msg.lootShareId} title={msg.message} />
                    : renderMessageText(msg.message, onOpenForum, msg.emotes)}
            </span>
        </div>
    )
}
