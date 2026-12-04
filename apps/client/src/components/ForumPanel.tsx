import { Fragment, useState, useEffect, useRef } from 'react'
import { avatarSrc } from '../lib/avatar'
import Badge from './Badge'
import { FramedAvatar, PetMark, ProfileBackdrop } from './Cosmetics'
import { formatGameDate, formatGameDateTime, timeAgo } from '../lib/time'
import { apiFetch } from '../lib/api'
import { onSocket } from '../lib/socket'
import './ForumPanel.css'
import ConfirmModal from './ConfirmModal'
import MarkdownRenderer from './MarkdownRenderer'
import MarkdownToolbar from './MarkdownToolbar'
import { useMarkdownEditor } from '../lib/useMarkdownEditor'
import { useIsMobile } from '../lib/useIsMobile'
import { useDockableWindow } from '../lib/useDockableWindow'
import DockableWindow from './DockableWindow'
import { TEXT_LIMITS } from '../lib/textLimits'
import { useDraft, readDraft, writeDraft, clearDraft } from '../lib/drafts'
import ErrorLine from './ErrorLine'

const POLL_DRAFT = 'forum:new-thread:poll'

interface ForumCategory {
    id: number
    name: string
    description: string
    staff_only: boolean
    /** Set when this board belongs to a guild. The server only ever sends boards the player may see, so its presence alone marks it private. */
    guild_id?: number | null
    admin_post_only: boolean
    has_voting: boolean
    /** What a new thread's box starts with here (Bug Reports' prompts), or null. */
    post_template?: string | null
    threadCount: number
    /** Threads here with something new since this player last opened them (server UNREAD_SQL). */
    unreadCount?: number
    lastThread: {
        id: number
        title: string
        last_post_at: string
        last_post_username: string
    } | null
}

interface ForumThread {
    id: number
    title: string
    author_name: string
    reply_count: number
    view_count: number
    last_post_at: string
    last_poster_name: string
    is_pinned: boolean
    is_locked: boolean
    created_at: string
    /** Both people's pictures and frames, for the thread card. */
    author_avatar_url?: string | null
    author_avatar_frame?: string | null
    last_poster_avatar_url?: string | null
    last_poster_avatar_frame?: string | null
    /** Something new since this player last opened it. */
    unread?: boolean
}

/** A small round picture of a player in their frame, or their initial. */
function ThreadAvatar({ name, url, frame, size }: { name: string; url?: string | null; frame?: string | null; size: number }) {
    return (
        <FramedAvatar frame={frame} size={size}>
            <span className="forum-thread-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }} aria-hidden>
                {url ? <img src={avatarSrc(url)!} alt="" /> : name.charAt(0).toUpperCase()}
            </span>
        </FramedAvatar>
    )
}

interface ForumPost {
    id: number
    content: string
    // Was missing, so onViewProfile(post.author_id) had no type behind it.
    author_id: number
    author_name: string
    avatar_url: string | null
    /** Worn cosmetics (server services/cosmetics.ts): the avatar's frame and the backdrop behind the card. */
    avatar_frame?: string | null
    profile_backdrop?: string | null
    forum_signature: string | null
    forum_post_count: number
    guild_tag: string | null
    worn_title: string | null
    badge_key: string | null
    badge: string | null
    /** The worn pet beside the badge (server services/pets.ts). */
    pet_key: string | null
    pet_emoji: string | null
    player_joined: string
    is_admin: boolean
    is_mod: boolean
    is_first_post: boolean
    upvotes: number
    downvotes: number
    myVote?: number
    created_at: string
    edited_at: string | null
}

interface Poll {
    id: number
    question: string
    is_closed: boolean
    options: { id: number; option_text: string; vote_count: number }[]
    myVoteOptionId: number | null
}

interface RecentThread {
    thread_id: number
    thread_title: string
    last_post_at: string
    category_id: number
    category_name: string
    last_poster_name: string
}

/** One of this player's threads with replies they have not seen (routes/forum.ts). */
interface ThreadWithReplies {
    thread_id: number
    title: string
    newReplies: number
    firstNewPage: number
    lastReplyAt: string
}

type ForumView = 'home' | 'category' | 'thread' | 'new_thread'

/** Where the forum was left, for reopening there (this browser session). */
interface ForumPlace { view: ForumView; threadId: number | null; categoryId: number | null; page: number; scroll: number }
const FORUM_PLACE_KEY = 'talaran:forum:place'

function readForumPlace(): ForumPlace | null {
    try { return JSON.parse(sessionStorage.getItem(FORUM_PLACE_KEY) || 'null') } catch { return null }
}

function writeForumPlace(place: ForumPlace): void {
    try { sessionStorage.setItem(FORUM_PLACE_KEY, JSON.stringify(place)) } catch { /* storage blocked */ }
}

/**
 * A thread's first post opens with a drop cap only when it opens with a word
 * (forum, 2026-12-01): not a link, a web address, a picture, a quote, or
 * markdown, where a giant first character reads as a mistake.
 */
function opensWithLetter(content: string): boolean {
    const t = content.trimStart()
    if (/^(https?:\/\/|www\.)/i.test(t)) return false
    return /^\p{L}/u.test(t)
}

export default function ForumPanel({ onClose, playerUsername, isAdmin, isMod, canModerate, closing, onViewProfile, openThreadId, onThreadOpened, onShareToChat }: {
    onClose: () => void
    playerUsername: string
    isAdmin: boolean
    isMod: boolean
    /** May pin, lock, delete and edit others' posts (an admin, or a moderator with forum rights). */
    canModerate: boolean
    closing?: boolean
    onViewProfile?: (playerId: number) => void
    openThreadId?: number | null
    onThreadOpened?: () => void
    /** Drops a link to the open thread into the chat box, unsent. */
    onShareToChat?: (text: string) => void
}) {
    const [view, setView] = useState<ForumView>('home')
    // Follow a thread to be told of its new replies; the starter and anyone
    // who replies follow it already, and anyone may stop (forum, 2026-11-10).
    const [following, setFollowing] = useState(false)
    const [categories, setCategories] = useState<ForumCategory[]>([])
    const [recentThreads, setRecentThreads] = useState<RecentThread[]>([])
    // Threads this player started that have new replies; the Forum button's count.
    const [myReplies, setMyReplies] = useState<ThreadWithReplies[]>([])
    const [refreshing, setRefreshing] = useState(false)
    const [currentCategory, setCurrentCategory] = useState<any>(null)
    const [threads, setThreads] = useState<ForumThread[]>([])
    const [currentThread, setCurrentThread] = useState<any>(null)
    const [posts, setPosts] = useState<ForumPost[]>([])
    const [poll, setPoll] = useState<Poll | null>(null)
    const [page, setPage] = useState(1)
    const [totalPages, setTotalPages] = useState(1)
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState<string | null>(null)
    const [confirmDialog, setConfirmDialog] = useState<{ message: string; onConfirm: () => void } | null>(null)

    // New thread form. Title and body are drafts (lib/drafts.ts): backing out
    // of the Forum mid-post no longer loses them.
    const [newTitle, setNewTitle, clearNewTitle] = useDraft('forum:new-thread:title')
    const [newContent, setNewContent, clearNewContent] = useDraft('forum:new-thread:body')
    const [newCategoryId, setNewCategoryId] = useState<number | null>(null)
    // A category's template (Bug Reports, Nathan 2026-12-04) fills an empty box,
    // or one still holding another category's untouched template; anything
    // the player has written stays. Leaving for a category with none clears an
    // untouched template away.
    useEffect(() => {
        if (view !== 'new_thread') return
        const bare = (t: string) => t.replace(/\s+/g, ' ').trim()
        const templates = categories.map(c => c.post_template).filter((t): t is string => !!t).map(bare)
        const untouched = !newContent.trim() || templates.includes(bare(newContent))
        if (!untouched) return
        const template = categories.find(c => c.id === newCategoryId)?.post_template ?? ''
        if (bare(template) !== bare(newContent)) setNewContent(template)
        // Only the category or the view changing refills the box, never typing.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, newCategoryId, categories])
    // The poll is a draft too (forum, 2026-11-03): it was plain state, so a
    // half-written thread came back without it. Kept as one JSON draft.
    const [savedPoll] = useState<{ on?: boolean; question?: string; options?: string[] } | null>(() => {
        try { return JSON.parse(readDraft(POLL_DRAFT) || 'null') } catch { return null }
    })
    const [hasPoll, setHasPoll] = useState(!!savedPoll?.on)
    const [pollQuestion, setPollQuestion] = useState(savedPoll?.question ?? '')
    const [pollOptions, setPollOptions] = useState<string[]>(
        Array.isArray(savedPoll?.options) && savedPoll!.options.length >= 2 ? savedPoll!.options.map(String) : ['', ''],
    )
    useEffect(() => {
        if (hasPoll || pollQuestion.trim() || pollOptions.some(o => o.trim())) {
            writeDraft(POLL_DRAFT, JSON.stringify({ on: hasPoll, question: pollQuestion, options: pollOptions }))
        } else {
            clearDraft(POLL_DRAFT)
        }
    }, [hasPoll, pollQuestion, pollOptions])

    // Reply: one draft per thread, so a half-written reply waits in its thread.
    const [replyContent, setReplyContent, clearReply] = useDraft(currentThread ? `forum:reply:${currentThread.id}` : null)
    const [showReply, setShowReply] = useState(false)

    // Edit and Markdown
    const [editingPostId, setEditingPostId] = useState<number | null>(null)
    const [editContent, setEditContent, clearEdit] = useDraft(editingPostId ? `forum:edit:${editingPostId}` : null)
    const { textareaRef: editTextareaRef, insertMarkdown: insertEditMarkdown } = useMarkdownEditor(editContent, setEditContent)
    const { textareaRef: replyTextareaRef, insertMarkdown: insertReplyMarkdown } = useMarkdownEditor(replyContent, setReplyContent)
    const { textareaRef: newThreadTextareaRef, insertMarkdown: insertNewThreadMarkdown } = useMarkdownEditor(newContent, setNewContent)

    const isMobile = useIsMobile()
    const dock = useDockableWindow('forum')

    const bodyRef = useRef<HTMLDivElement | null>(null)
    const scrollToRestore = useRef<number | null>(null)

    useEffect(() => {
        if (openThreadId) {
            loadThread(openThreadId)
            onThreadOpened?.()
        }
    }, [openThreadId])

    const loadHome = async () => {
        try {
            const [catData, recentData] = await Promise.all([
                apiFetch<{ categories: ForumCategory[] }>('/api/forum/categories'),
                apiFetch<{ recentThreads: RecentThread[] }>('/api/forum/recent'),
            ])
            setCategories(catData.categories)
            setRecentThreads(recentData.recentThreads)
            loadMyReplies()
            setView('home')
        } catch (err) {
            setError('Failed to load forum.')
        }
    }

    const loadMyReplies = () => {
        apiFetch<{ threads: ThreadWithReplies[] }>('/api/forum/replies')
            .then(data => setMyReplies(data.threads))
            .catch(() => { })
    }

    // A reply arrives, or this player opens one of their threads on another tab.
    useEffect(() => onSocket('forum_replies_changed', () => loadMyReplies()), [])

    const loadCategory = async (cat: ForumCategory, p = 1) => {
        try {
            const data = await apiFetch<{ category: any; threads: ForumThread[]; totalPages: number }>
                (`/api/forum/categories/${cat.id}/threads?page=${p}`)
            setCurrentCategory(data.category)
            setThreads(data.threads)
            setTotalPages(data.totalPages)
            setPage(p)
            setView('category')
        } catch (err) {
            setError('Failed to load category.')
        }
    }

    const loadThread = async (threadId: number, p = 1) => {
        try {
            const data = await apiFetch<{ thread: any; posts: ForumPost[]; poll: Poll | null; totalPages: number; following?: boolean }>
                (`/api/forum/threads/${threadId}?page=${p}`)
            setCurrentThread(data.thread)
            setFollowing(!!data.following)
            setPosts(data.posts)
            setPoll(data.poll)
            setTotalPages(data.totalPages)
            setPage(p)
            setView('thread')
            // The reply box opens by itself when this thread has an unsent reply.
            setShowReply(readDraft(`forum:reply:${threadId}`) !== '')
        } catch (err) {
            setError('Failed to load thread.')
        }
    }

    // Reopen where the player left off (lib: sessionStorage, this browser
    // session): the thread and its page, a category, or the new-thread form,
    // and the scroll position. Opening AT a thread wins. Home loads first, so
    // a remembered thread that has since gone still leaves a working forum.
    useEffect(() => {
        if (openThreadId) return
        const place = readForumPlace()
        scrollToRestore.current = place?.scroll ?? null
        loadHome().then(() => {
            if (place?.view === 'thread' && place.threadId) loadThread(place.threadId, place.page)
            else if (place?.view === 'category' && place.categoryId) loadCategory({ id: place.categoryId } as ForumCategory, place.page)
            else if (place?.view === 'new_thread') { setNewCategoryId(place.categoryId ?? null); setView('new_thread') }
        })
    }, [])

    // Remember the view for next time.
    useEffect(() => {
        writeForumPlace({
            view,
            threadId: currentThread?.id ?? null,
            categoryId: view === 'new_thread' ? newCategoryId : currentCategory?.id ?? null,
            page,
            scroll: bodyRef.current?.scrollTop ?? 0,
        })
    }, [view, currentThread?.id, currentCategory?.id, newCategoryId, page])

    // When the restored view has rendered, go back to where the reader was.
    useEffect(() => {
        if (scrollToRestore.current === null || !bodyRef.current) return
        if (view === 'home' && readForumPlace()?.view !== 'home') return   // still on the way there
        bodyRef.current.scrollTop = scrollToRestore.current
        scrollToRestore.current = null
    }, [view, posts, threads])

    const handleNewThread = async () => {
        setError(null)
        try {
            const data = await apiFetch<{ threadId: number; notice?: string | null }>('/api/forum/threads', {
                method: 'POST',
                body: JSON.stringify({
                    categoryId: newCategoryId,
                    title: newTitle,
                    content: newContent,
                    pollQuestion: hasPoll ? pollQuestion : null,
                    pollOptions: hasPoll ? pollOptions.filter(o => o.trim()) : null,
                }),
            })
            clearNewTitle()
            clearNewContent()
            setHasPoll(false)
            setPollQuestion('')
            setPollOptions(['', ''])
            setSuccess(data.notice ? `Thread created. ${data.notice}` : 'Thread created!')
            setTimeout(() => setSuccess(null), data.notice ? 6000 : 3000)
            await loadThread(data.threadId)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const toggleFollow = async (next: boolean) => {
        if (!currentThread) return
        setFollowing(next)
        try {
            const r = await apiFetch<{ following: boolean }>(`/api/forum/threads/${currentThread.id}/follow`, {
                method: 'POST', body: JSON.stringify({ follow: next }),
            })
            setFollowing(r.following)
        } catch (err) {
            setFollowing(!next)
            setError((err as Error).message || 'Could not change that.')
        }
    }

    const handleReply = async () => {
        setError(null)
        try {
            const sent = await apiFetch<{ notice?: string | null }>(`/api/forum/threads/${currentThread.id}/reply`, {
                method: 'POST',
                body: JSON.stringify({ content: replyContent }),
            })
            if (sent?.notice) { setSuccess(sent.notice); setTimeout(() => setSuccess(null), 6000) }
            clearReply()
            setShowReply(false)
            await loadThread(currentThread.id, page)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleVote = async (postId: number, vote: number) => {
        try {
            await apiFetch(`/api/forum/posts/${postId}/vote`, {
                method: 'POST',
                body: JSON.stringify({ vote }),
            })
            await loadThread(currentThread.id, page)
        } catch (err) { }
    }

    const handlePollVote = async (optionId: number) => {
        try {
            await apiFetch(`/api/forum/polls/${poll!.id}/vote`, {
                method: 'POST',
                body: JSON.stringify({ optionId }),
            })
            await loadThread(currentThread.id, page)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleDeletePost = async (postId: number) => {
        const post = posts.find(p => p.id === postId)
        const isFirstPost = post?.is_first_post

        setConfirmDialog({
            message: isFirstPost ? 'Delete this thread and all its replies?' : 'Delete this post?',
            onConfirm: async () => {
                setConfirmDialog(null)
                try {
                    await apiFetch(`/api/forum/posts/${postId}`, { method: 'DELETE' })
                    if (isFirstPost) {
                        await loadCategory(currentCategory)
                    } else {
                        await loadThread(currentThread.id, page)
                    }
                } catch (err: any) {
                    setError(err.message)
                }
            }
        })
    }

    const handlePin = async (threadId: number) => {
        try {
            await apiFetch(`/api/forum/threads/${threadId}/pin`, { method: 'POST' })
            await loadCategory(currentCategory)
        } catch (err: any) {
            setError(err.message)
        }
    }

    // Staff: move a thread to another category (server POST /threads/:id/move, logged).
    const [moveTo, setMoveTo] = useState<number | ''>('')
    const handleMove = async (threadId: number) => {
        if (!moveTo) return
        try {
            const data = await apiFetch<{ categoryName: string }>(`/api/forum/threads/${threadId}/move`, {
                method: 'POST',
                body: JSON.stringify({ categoryId: moveTo }),
            })
            const cat = categories.find(c => c.id === moveTo)
            if (cat) setCurrentCategory(cat)
            setMoveTo('')
            setSuccess(`Moved to ${data.categoryName}.`)
            setTimeout(() => setSuccess(null), 3000)
            await loadThread(threadId, page)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not move it.')
        }
    }

    const handleLock = async (threadId: number) => {
        try {
            await apiFetch(`/api/forum/threads/${threadId}/lock`, { method: 'POST' })
            await loadThread(threadId, page)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleEditPost = async (postId: number) => {
        try {
            const saved = await apiFetch<{ content?: string; notice?: string | null }>(`/api/forum/posts/${postId}`, {
                method: 'PUT',
                body: JSON.stringify({ content: editContent }),
            })
            if (saved?.notice) { setSuccess(saved.notice); setTimeout(() => setSuccess(null), 6000) }
            // What the server stored, which the language filter may have changed.
            setPosts(prev => prev.map(p => p.id === postId
                ? { ...p, content: saved?.content ?? editContent, edited_at: new Date().toISOString() }
                : p
            ))
            clearEdit()
            setEditingPostId(null)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const formatDate = (dateStr: string) => formatGameDateTime(new Date(dateStr))

    // A board's page numbers, drawn above its threads and again below them.
    const categoryPages = view === 'category' && currentCategory && totalPages > 1 ? (
        <div className="forum-pagination">
            {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                <button key={p} className={`btn ${p === page ? 'btn-gold' : ''}`} onClick={() => loadCategory(currentCategory, p)}>
                    {p}
                </button>
            ))}
        </div>
    ) : null

    // A post's Edit button, at its top and again at its foot, so a long post
    // need not be scrolled through to reach it (Nathan, 2026-11-07).
    const editButton = (post: ForumPost) => (post.author_name === playerUsername || canModerate) && editingPostId !== post.id ? (
        <button
            className="btn"
            style={{ fontSize: '12px' }}
            onClick={() => {
                // Start from the post, unless an unsent edit of it is waiting.
                if (readDraft(`forum:edit:${post.id}`) === '') writeDraft(`forum:edit:${post.id}`, post.content)
                setEditingPostId(post.id)
            }}
        >
            Edit
        </button>
    ) : null

    const canPost = (cat: any) => {
        if (!cat) return true
        if (cat.admin_post_only && !isAdmin) return false
        if (cat.staff_only && !isAdmin && !isMod) return false
        return true
    }

    return (
        <DockableWindow
            dock={dock}
            enabled={!isMobile}
            onClose={onClose}
            className={`forum-panel ${closing ? 'closing' : ''}`}
            dragHandleClassName="forum-header"
        >            {/* Header */}
            <div className="forum-header">
                <div className="forum-breadcrumb">
                    <span className="forum-breadcrumb-item gold-text" onClick={loadHome} style={{ cursor: 'pointer' }}>
                        Forum
                    </span>
                    {view === 'category' && currentCategory && (
                        <>
                            <span className="muted-text"> › </span>
                            <span className="forum-breadcrumb-item gold-text">{currentCategory.name}</span>
                        </>
                    )}
                    {view === 'thread' && currentThread && (
                        <>
                            <span className="muted-text"> › </span>
                            <span className="forum-breadcrumb-item gold-text" onClick={() => loadCategory({ id: currentThread.category_id } as any)} style={{ cursor: 'pointer' }}>
                                {currentThread.category_name}
                            </span>
                            <span className="muted-text"> › </span>
                            <span className="forum-breadcrumb-item muted-text">{currentThread.title}</span>
                            {onShareToChat && (
                                <button
                                    className="forum-share-btn"
                                    title="Put a link to this thread in your chat box"
                                    aria-label="Share this thread in chat"
                                    onClick={() => {
                                        // The breadcrumb, exactly as it reads above.
                                        //
                                        // resolveForumBreadcrumbs on the server already turns
                                        // "Forum > Category > Title" into a clickable link, which
                                        // is why pasting one by hand has always worked. __FORUM__
                                        // is a different thing entirely: the server uses it for
                                        // its own notifications and never parses it from a player,
                                        // so sending one produced the raw text and no link.
                                        //
                                        // Filled in, not sent. Which channel it goes to, what is
                                        // said alongside it, and whether it is sent at all stay
                                        // the player's decision.
                                        onShareToChat(
                                            `Forum › ${currentThread.category_name} › ${currentThread.title}`,
                                        )
                                    }}
                                >
                                    Share
                                </button>
                            )}
                        </>
                    )}
                    {view === 'new_thread' && (
                        <>
                            {currentCategory && (
                                <>
                                    <span className="muted-text"> › </span>
                                    <span
                                        className="forum-breadcrumb-item gold-text"
                                        onClick={() => loadCategory(currentCategory)}
                                        style={{ cursor: 'pointer' }}
                                    >
                                        {currentCategory.name}
                                    </span>
                                </>
                            )}
                            <span className="muted-text"> › </span>
                            <span className="forum-breadcrumb-item muted-text">New Thread</span>
                        </>
                    )}
                </div>
                <div className="forum-header-actions">
                    {/* For someone waiting on a reply: read this page again
                        without backing out and in (Nathan, 2026-11-07). */}
                    {view !== 'new_thread' && (
                        <button
                            className="btn forum-refresh-btn"
                            title="Refresh"
                            aria-label="Refresh"
                            disabled={refreshing}
                            onClick={async () => {
                                setRefreshing(true)
                                try {
                                    if (view === 'thread' && currentThread) await loadThread(currentThread.id, page)
                                    else if (view === 'category' && currentCategory) await loadCategory(currentCategory, page)
                                    else await loadHome()
                                } finally {
                                    setRefreshing(false)
                                }
                            }}
                        >
                            <span className={refreshing ? 'forum-refresh-spin' : ''}>↻</span>
                        </button>
                    )}
                    {((view === 'home' && categories.some(c => (c.unreadCount ?? 0) > 0))
                        || (view === 'category' && threads.some(t => t.unread))) && (
                        <button className="btn" onClick={async () => {
                            try {
                                await apiFetch('/api/forum/read-all', { method: 'POST' })
                                if (view === 'category' && currentCategory) await loadCategory(currentCategory, page)
                                else await loadHome()
                            } catch { /* the marks stay; nothing is lost */ }
                        }}>Mark all read</button>
                    )}
                    {view !== 'home' && (
                        <button className="btn" onClick={() => {
                            if (view === 'thread') {
                                if (currentCategory) loadCategory(currentCategory)
                                else loadHome()
                            }
                            else if (view === 'category') loadHome()
                            else if (view === 'new_thread') setView(currentCategory ? 'category' : 'home')
                        }}>← Back</button>
                    )}
                    {view === 'thread' && currentThread && (
                        <label className="forum-follow" title="Be told of new replies to this thread">
                            <input type="checkbox" checked={following} onChange={e => toggleFollow(e.target.checked)} />
                            Follow
                        </label>
                    )}
                    {(view === 'home' || view === 'category') && canPost(currentCategory) && (
                        <button className="btn btn-gold" onClick={() => {
                            setNewCategoryId(currentCategory?.id || null)
                            setView('new_thread')
                        }}>+ New Thread</button>
                    )}
                    {!isMobile && (
                        <>
                            <button className="dock-btn" onClick={dock.togglePop} title={dock.isPopped ? 'Dock panel' : 'Pop out'}>
                                {dock.isPopped ? '⤡' : '⤢'}
                            </button>
                            {dock.isPopped && (
                                <button
                                    className={`dock-btn ${dock.isPinned ? 'active' : ''}`}
                                    onClick={dock.togglePin}
                                    title={dock.isPinned ? 'Unpin (click-away closes)' : 'Pin on top'}
                                >
                                    📌
                                </button>
                            )}
                        </>
                    )}
                    <button className="modal-close-btn" onClick={onClose}>✕</button>
                </div>
            </div>

            <ErrorLine message={error} className="guild-error" style={{ padding: '0 var(--space-lg)' }} />
            {success && <p className="guild-success" style={{ padding: '0 var(--space-lg)' }}>{success}</p>}

            <div
                className="forum-body"
                ref={bodyRef}
                onScroll={e => writeForumPlace({ ...(readForumPlace() ?? { view, threadId: null, categoryId: null, page }), scroll: e.currentTarget.scrollTop })}
            >

                {/* HOME VIEW */}
                {view === 'home' && (
                    <div className="forum-home">
                        <div className="forum-categories-list">
                            <h3 className="forum-section-title gold-text">Categories</h3>
                            {categories.map(cat => (
                                <div key={cat.id} className="forum-category-row" onClick={() => loadCategory(cat)}>
                                    <div className="forum-category-icon">
                                        {cat.guild_id ? '⚔' : cat.admin_post_only ? '📢' : cat.has_voting ? '💡' : cat.staff_only ? '🔒' : '💬'}
                                    </div>
                                    <div className="forum-category-info">
                                        <span className="forum-category-name gold-text">
                                            {cat.name}
                                            {cat.guild_id ? <span className="forum-guild-badge">Guild only</span> : null}
                                            {(cat.unreadCount ?? 0) > 0 && <span className="forum-new-count">{cat.unreadCount} new</span>}
                                        </span>
                                        <span className="forum-category-desc muted-text">{cat.description}</span>
                                    </div>
                                    <div className="forum-category-stats muted-text">
                                        <span>{cat.threadCount} threads</span>
                                        {cat.lastThread && (
                                            <span style={{ fontSize: '16px' }}>
                                                Last: {cat.lastThread.last_post_username} · {formatDate(cat.lastThread.last_post_at)}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="forum-recent">
                            {myReplies.length > 0 && (
                                <div className="forum-my-replies">
                                    <h3 className="forum-section-title gold-text">Replies to Your Threads</h3>
                                    {myReplies.map(t => (
                                        <div key={t.thread_id} className="forum-recent-row" onClick={() => loadThread(t.thread_id, t.firstNewPage)}>
                                            <span className="forum-recent-title gold-text">{t.title}</span>
                                            <span className="forum-replies-new">{t.newReplies} new</span>
                                            <span className="muted-text" style={{ fontSize: '16px' }}>{formatDate(t.lastReplyAt)}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <h3 className="forum-section-title gold-text">Recent Activity</h3>
                            {recentThreads.length === 0 ? (
                                <p className="muted-text" style={{ fontStyle: 'italic', fontSize: '16px' }}>No posts yet.</p>
                            ) : (
                                recentThreads.map(thread => (
                                    <div key={thread.thread_id} className="forum-recent-row" onClick={() => loadThread(thread.thread_id)}>
                                        <span className="forum-recent-title gold-text">{thread.thread_title}</span>
                                        <span className="forum-recent-category muted-text">[{thread.category_name}]</span>
                                        <span className="muted-text" style={{ fontSize: '16px' }}>— {thread.last_poster_name} · {formatDate(thread.last_post_at)}</span>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                )}

                {/* CATEGORY VIEW */}
                {view === 'category' && currentCategory && (
                    <div className="forum-category-view">
                        <div className="forum-category-header">
                            <h3 className="gold-text">{currentCategory.name}</h3>
                            <p className="muted-text" style={{ fontSize: '16px' }}>{currentCategory.description}</p>
                        </div>

                        {/* Above the threads as well as below them (Nathan, 2026-11-07). */}
                        {categoryPages}

                        {threads.length === 0 ? (
                            <p className="muted-text" style={{ padding: '16px', fontStyle: 'italic' }}>No threads yet. Be the first to post!</p>
                        ) : (
                            <div className="forum-threads-list">
                                {threads.map(thread => (
                                    <div
                                        key={thread.id}
                                        className={`forum-thread-row forum-thread-card${thread.is_pinned ? ' pinned' : ''}${thread.unread ? ' unread' : ''}`}
                                        onClick={() => loadThread(thread.id)}
                                    >
                                        <ThreadAvatar name={thread.author_name} url={thread.author_avatar_url} frame={thread.author_avatar_frame} size={40} />
                                        <div className="forum-thread-info">
                                            <span className="forum-thread-title gold-text">
                                                {thread.unread && <span className="forum-unread-dot" role="img" aria-label="New since you last looked" />}
                                                {thread.is_pinned && <span className="forum-seal" role="img" aria-label="Pinned" />}
                                                {thread.is_locked && <span aria-label="Locked">🔒</span>}
                                                <span className="forum-thread-title-text">{thread.title}</span>
                                            </span>
                                            <span className="muted-text forum-thread-by">
                                                by {thread.author_name} · started {timeAgo(thread.created_at)}
                                                {/* The phone's counts, in place of the columns it has no room for. */}
                                                <span className="forum-thread-by-counts">
                                                    {' · '}{thread.reply_count} {thread.reply_count === 1 ? 'reply' : 'replies'}{thread.reply_count > 0 && `, last ${timeAgo(thread.last_post_at).toLowerCase()}`}
                                                </span>
                                            </span>
                                        </div>
                                        <div className="forum-thread-counts">
                                            <span><b>{thread.reply_count}</b>{thread.reply_count === 1 ? 'reply' : 'replies'}</span>
                                            <span><b>{thread.view_count}</b>{thread.view_count === 1 ? 'view' : 'views'}</span>
                                        </div>
                                        <div className="forum-thread-last">
                                            {thread.last_poster_name && <>
                                                <ThreadAvatar name={thread.last_poster_name} url={thread.last_poster_avatar_url} frame={thread.last_poster_avatar_frame} size={28} />
                                                <span className="forum-thread-last-lines">
                                                    <span>{thread.last_poster_name}</span>
                                                    <span className="muted-text">{timeAgo(thread.last_post_at)}</span>
                                                </span>
                                            </>}
                                        </div>
                                        {canModerate && (
                                            <div className="forum-mod-actions" onClick={e => e.stopPropagation()}>
                                                <button className="btn" style={{ fontSize: '12px' }} onClick={() => handlePin(thread.id)}>
                                                    {thread.is_pinned ? 'Unpin' : 'Pin'}
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}

                        {categoryPages}
                    </div>
                )}

                {/* THREAD VIEW */}
                {view === 'thread' && currentThread && (
                    <div className="forum-thread-view">
                        <div className="forum-thread-header">
                            <h3 className="gold-text">{currentThread.title}</h3>
                            <div className="forum-thread-meta muted-text">
                                <span>{currentThread.reply_count} replies · {currentThread.view_count} views</span>
                                {currentThread.is_locked && (
                                    <span className="forum-locked-badge">🔒 Locked{currentThread.locked_reason ? `: ${currentThread.locked_reason}` : ''}</span>
                                )}
                            </div>
                            {canModerate && (
                                <div className="forum-mod-actions">
                                    <button className="btn" style={{ fontSize: '12px' }} onClick={() => handlePin(currentThread.id)}>
                                        {currentThread.is_pinned ? 'Unpin' : 'Pin'}
                                    </button>
                                    <button className="btn" style={{ fontSize: '12px' }} onClick={() => handleLock(currentThread.id)}>
                                        {currentThread.is_locked ? 'Unlock' : 'Lock'}
                                    </button>
                                    <select
                                        className="forum-select forum-move-select"
                                        value={moveTo}
                                        onChange={e => setMoveTo(e.target.value ? Number(e.target.value) : '')}
                                        aria-label="Move to category"
                                    >
                                        <option value="">Move to…</option>
                                        {categories.filter(c => !c.guild_id && c.id !== currentThread.category_id).map(c => (
                                            <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                    </select>
                                    {moveTo !== '' && (
                                        <button className="btn" style={{ fontSize: '12px' }} onClick={() => handleMove(currentThread.id)}>Move</button>
                                    )}
                                </div>
                            )}
                        </div>

                        {!currentThread.is_locked && !showReply && (
                            <div style={{ marginBottom: '8px' }}>
                                <button className="btn btn-gold" onClick={() => setShowReply(true)}>Reply</button>
                            </div>
                        )}

                        {/* Poll */}
                        {poll && (
                            <div className="forum-poll">
                                <p className="forum-poll-question gold-text">{poll.question}</p>
                                {poll.myVoteOptionId ? (
                                    <div className="forum-poll-results">
                                        {poll.options.map(opt => {
                                            const total = poll.options.reduce((sum, o) => sum + o.vote_count, 0)
                                            const pct = total > 0 ? Math.round((opt.vote_count / total) * 100) : 0
                                            return (
                                                <div key={opt.id} className="forum-poll-option-result">
                                                    <div className="forum-poll-bar-label">
                                                        <span>{opt.option_text}</span>
                                                        <span className="muted-text">{opt.vote_count} ({pct}%)</span>
                                                    </div>
                                                    <div className="forum-poll-bar">
                                                        <div className="forum-poll-bar-fill" style={{ width: `${pct}%` }} />
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                ) : (
                                    <div className="forum-poll-options">
                                        {poll.options.map(opt => (
                                            <button key={opt.id} className="btn" onClick={() => handlePollVote(opt.id)}>
                                                {opt.option_text}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Posts */}
                        <div className="forum-posts-list">
                            {posts.map((post, i) => (<Fragment key={post.id}>
                                {i > 0 && <div className="forum-letter-divider" aria-hidden>❦</div>}
                                <div className={`forum-post forum-letter${post.is_first_post ? ' first' : ''}${post.is_first_post && opensWithLetter(post.content) ? ' drop-cap' : ''}${post.is_admin || post.is_mod ? ' forum-post-staff' : ''}`}>
                                    {(post.is_admin || post.is_mod) && <span className="forum-staff-ribbon">Staff</span>}
                                    <div className="forum-post-sidebar">
                                        {/* The author's worn backdrop behind the card, and their
                                            avatar in its frame, as their profile shows them. */}
                                        <ProfileBackdrop backdrop={post.profile_backdrop} />
                                        <FramedAvatar frame={post.avatar_frame} size={128}>
                                            <div className="forum-post-avatar">
                                                {post.avatar_url ? (
                                                    <img src={avatarSrc(post.avatar_url)!} alt={post.author_name} />
                                                ) : (
                                                    <div className="forum-post-avatar-placeholder">
                                                        {post.author_name.charAt(0).toUpperCase()}
                                                    </div>
                                                )}
                                            </div>
                                        </FramedAvatar>
                                        <span
                                            className="forum-post-author gold-text"
                                            style={{ cursor: 'pointer' }}
                                            onClick={() => onViewProfile?.(post.author_id)}
                                        >
                                            {post.author_name}
                                            {/* Against the name, like the location list. */}
                                            <Badge badgeKey={post.badge_key} glyph={post.badge} size={18} title="A feat badge" />
                                            <PetMark petKey={post.pet_key} emoji={post.pet_emoji} size={20} />
                                            {post.guild_tag && <span className="chat-guild-tag">[{post.guild_tag}]</span>}
                                        </span>
                                        {/* The forum author block has room for a
                                            phrase, so the title shows in full here
                                            the way it does on a profile. */}
                                        {post.worn_title && (
                                            <span className="forum-post-title">{post.worn_title}</span>
                                        )}
                                        {post.is_admin && <span className="forum-post-badge admin">Admin</span>}
                                        {post.is_mod && !post.is_admin && <span className="forum-post-badge mod">Mod</span>}
                                        <span className="muted-text" style={{ fontSize: '14px' }}>Posts: {post.forum_post_count}</span>
                                        <span className="muted-text" style={{ fontSize: '14px' }}>
                                            Joined: {formatGameDate(new Date(post.player_joined))}                                        </span>
                                    </div>
                                    <div className="forum-post-content">
                                        <div className="forum-post-timestamp muted-text">
                                            <span>{formatDate(post.created_at)}</span>
                                            {editButton(post)}
                                        </div>
                                        {editingPostId === post.id ? (
                                            <div className="forum-post-edit">
                                                <MarkdownToolbar onInsert={insertEditMarkdown} />
                                                <textarea
                                                    ref={editTextareaRef}
                                                    className="forum-edit-textarea"
                                                    value={editContent}
                                                    onChange={e => setEditContent(e.target.value)}
                                                    rows={8}
                                                    // Staff edit the Announcements copies of news posts,
                                                    // which run past a player's cap. A box already over
                                                    // its maxLength refuses every keystroke.
                                                    maxLength={isAdmin || isMod ? TEXT_LIMITS.staffPost : TEXT_LIMITS.forumPost}
                                                />
                                                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                                                    <button className="btn btn-gold" style={{ fontSize: '13px' }} onClick={() => handleEditPost(post.id)}>
                                                        Save
                                                    </button>
                                                    <button className="btn" style={{ fontSize: '13px' }} onClick={() => { clearEdit(); setEditingPostId(null) }}>
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <MarkdownRenderer content={post.content} className="forum-post-body" />
                                        )}
                                        {post.edited_at && (
                                            <p className="forum-post-edited muted-text">
                                                Last edited {formatDate(post.edited_at)}
                                            </p>
                                        )}
                                        {post.forum_signature && (
                                            <div className="forum-post-signature muted-text">
                                                <div className="forum-signature-divider" />
                                                {post.forum_signature}
                                            </div>
                                        )}

                                        <div className="forum-post-actions">
                                            {editButton(post)}
                                            {currentThread.has_voting && (
                                                <div className="forum-vote-buttons">
                                                    <button
                                                        className={`forum-vote-btn ${post.myVote === 1 ? 'active-up' : ''}`}
                                                        onClick={() => handleVote(post.id, 1)}
                                                    >▲ {post.upvotes}</button>
                                                    <button
                                                        className={`forum-vote-btn ${post.myVote === -1 ? 'active-down' : ''}`}
                                                        onClick={() => handleVote(post.id, -1)}
                                                    >▼ {post.downvotes}</button>
                                                </div>
                                            )}
                                            {(post.author_name === playerUsername || canModerate) && (
                                                <button className="btn btn-red" style={{ fontSize: '10px' }} onClick={() => handleDeletePost(post.id)}>
                                                    Delete
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </Fragment>))}
                        </div>

                        {totalPages > 1 && (
                            <div className="forum-pagination">
                                {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                                    <button key={p} className={`btn ${p === page ? 'btn-gold' : ''}`} onClick={() => loadThread(currentThread.id, p)}>
                                        {p}
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* Reply */}
                        {!currentThread.is_locked && (
                            <div className="forum-reply-section">
                                {!showReply ? (
                                    <button className="btn btn-gold" onClick={() => setShowReply(true)}>Reply</button>
                                ) : (
                                    <div className="forum-reply-form">
                                        <p className="gold-text" style={{ fontSize: '14px' }}>Your Reply</p>
                                        <MarkdownToolbar onInsert={insertReplyMarkdown} />
                                        <textarea
                                            ref={replyTextareaRef}
                                            className="chat-input forum-reply-textarea"
                                            value={replyContent}
                                            onChange={e => setReplyContent(e.target.value)}
                                            placeholder="Write your reply..."
                                            rows={6}
                                            maxLength={TEXT_LIMITS.forumPost}
                                            style={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
                                        />
                                        <div className="guild-actions">
                                            <button className="btn btn-gold" onClick={handleReply}>Post Reply</button>
                                            <button className="btn" onClick={() => setShowReply(false)}>Cancel</button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* NEW THREAD VIEW */}
                {view === 'new_thread' && (
                    <div className="forum-new-thread">
                        <h3 className="gold-text">New Thread</h3>

                        {!newCategoryId && (
                            <div className="guild-form-group">
                                <label className="muted-text">Category</label>
                                <select
                                    className="forum-select"
                                    value={newCategoryId || ''}
                                    onChange={e => {
                                        const id = parseInt(e.target.value)
                                        setNewCategoryId(id)
                                        const cat = categories.find(c => c.id === id)
                                        if (cat) setCurrentCategory(cat)
                                    }}
                                >
                                    <option value="">Select a category...</option>
                                    {categories.filter(c => canPost(c)).map(cat => (
                                        <option key={cat.id} value={cat.id}>{cat.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="guild-form-group">
                            <label className="muted-text">Title</label>
                            <input
                                className="chat-input"
                                type="text"
                                value={newTitle}
                                onChange={e => setNewTitle(e.target.value)}
                                placeholder="Thread title..."
                                maxLength={TEXT_LIMITS.forumTitle}
                            />
                        </div>

                        <div className="guild-form-group">
                            <label className="muted-text">Content</label>
                            <MarkdownToolbar onInsert={insertNewThreadMarkdown} />
                            <textarea
                                ref={newThreadTextareaRef}
                                className="chat-input"
                                value={newContent}
                                onChange={e => setNewContent(e.target.value)}
                                placeholder="Write your post..."
                                rows={8}
                                maxLength={TEXT_LIMITS.forumPost}
                                style={{ width: '100%', resize: 'vertical', fontSize: '16px', borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
                            />
                        </div>

                        {/* Poll option — only for feedback category */}
                        {categories.find(c => c.id === newCategoryId)?.has_voting && (
                            <div className="guild-form-group">
                                <label className="muted-text">
                                    <input type="checkbox" checked={hasPoll} onChange={e => setHasPoll(e.target.checked)} />
                                    {' '}Add a poll
                                </label>
                                {hasPoll && (
                                    <div className="forum-poll-builder">
                                        <input
                                            className="chat-input"
                                            type="text"
                                            value={pollQuestion}
                                            onChange={e => setPollQuestion(e.target.value)}
                                            placeholder="Poll question..."
                                            maxLength={TEXT_LIMITS.pollQuestion}
                                        />
                                        {pollOptions.map((opt, i) => (
                                            <input
                                                key={i}
                                                className="chat-input"
                                                type="text"
                                                value={opt}
                                                onChange={e => {
                                                    const next = [...pollOptions]
                                                    next[i] = e.target.value
                                                    setPollOptions(next)
                                                }}
                                                placeholder={`Option ${i + 1}...`}
                                                maxLength={TEXT_LIMITS.pollOption}
                                            />
                                        ))}
                                        {pollOptions.length < TEXT_LIMITS.pollOptionsMax && (
                                            <button className="btn" onClick={() => setPollOptions([...pollOptions, ''])}>
                                                + Add Option
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="guild-actions">
                            <button className="btn btn-gold" onClick={handleNewThread}>Post Thread</button>
                            <button className="btn" onClick={() => setView(currentCategory ? 'category' : 'home')}>Cancel</button>
                        </div>
                    </div>
                )}
            </div>

            {confirmDialog && (
                <ConfirmModal
                    message={confirmDialog.message}
                    onConfirm={confirmDialog.onConfirm}
                    onCancel={() => setConfirmDialog(null)}
                />
            )}
        </DockableWindow>
    )
}