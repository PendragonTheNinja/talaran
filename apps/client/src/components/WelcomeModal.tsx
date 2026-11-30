import { useState } from 'react'
import { apiFetch } from '../lib/api'
import './WelcomeModal.css'

interface WelcomeModalProps {
  username: string
  onClose: () => void
}

// The first thing anyone reads (rewritten for 1.0, 2026-11-30). Three jobs:
//
//   1. Say what kind of game this is, since the timed-work loop is the thing
//      newcomers to the genre get wrong and quietly bounce off.
//   2. Give a few first steps a new player can act on in the next five minutes:
//      Quank, the starter kit, the roads out of town, the bot check.
//   3. Point at Quank and get out of the way. He does the actual teaching.
//
// It names no other quest-giver and no place a quest waits: quests are found by
// exploring (CLAUDE.md §9). The alpha's wipe notice went with 1.0; this world
// is the permanent one, and it says so.

// Matches the panel convention used elsewhere: an entry animation on mount,
// and a `closing` class held long enough for the exit to finish before the
// component unmounts. CLOSE_MS must stay in step with the animation duration in
// WelcomeModal.css.
const CLOSE_MS = 280

export default function WelcomeModal({ username, onClose }: WelcomeModalProps) {
  const [closing, setClosing] = useState(false)

  const handleClose = async () => {
    if (closing) return
    setClosing(true)

    // Fired without waiting: the flag is bookkeeping, and a slow round trip
    // should not hold the door open.
    apiFetch('/api/player/welcome-seen', { method: 'POST' })
      .catch(err => console.error('Failed to mark welcome seen:', err))

    setTimeout(onClose, CLOSE_MS)
  }

  return (
    <div className={`welcome-overlay${closing ? ' closing' : ''}`}>
      <div className="welcome-modal">
        <div className="welcome-header">
          <h1 className="welcome-title gold-text">Welcome to Talaran</h1>
          <p className="welcome-subtitle">{username}</p>
        </div>

        <div className="welcome-body">
          <p className="welcome-text">
            You have come ashore at Talador, the port of Taiar Island. Forests, mines,
            farmland, and rivers lie north and west of the town. Past the sea there is a
            second island, Antura, for when you are ready for it.
          </p>
          <p className="welcome-text">
            Talaran is a game of trades. You mine, fell timber, hunt, fish, farm, keep
            animals, forage, build, forge, cook, and craft, and each one grows the more you
            do it. Work runs on real time. Set something going and it carries on for half
            an hour after you close the tab.
          </p>

          <div className="welcome-notice">
            <p className="welcome-notice-head">Where to start</p>
            <ol className="welcome-steps">
              <li>
                <strong>Speak to Quank</strong>, in the square. He knows the island and has
                been waiting a long time for somebody to explain it to.
              </li>
              <li>
                <strong>Look in your pack.</strong> You carry a hatchet, a pickaxe, and a pony.
                Put the pony in your mount slot and the roads go quicker.
              </li>
              <li>
                <strong>Walk out of town.</strong> The nearest trees and rocks are a short
                road away; the map shows them.
              </li>
              <li>
                <strong>Find the teachers.</strong> Every trade has someone on the island who
                will start you off and give you the tools for it. Quank knows the first.
              </li>
              <li>
                <strong>Answer the bot checks.</strong> Now and then a small sum appears while
                you work. Your work waits until you answer it.
              </li>
            </ol>
          </div>

          <div className="welcome-hints">
            <div className="welcome-hint">
              <span className="welcome-hint-icon">📖</span>
              <span>
                The <strong>Manual</strong> covers the whole world in detail and keeps
                itself up to date.
              </span>
            </div>
            <div className="welcome-hint">
              <span className="welcome-hint-icon">💬</span>
              <span>
                Ask anything in the <strong>Help</strong> chat. Someone will know.
              </span>
            </div>
            <div className="welcome-hint">
              <span className="welcome-hint-icon">⚓</span>
              <span>
                This is the <strong>permanent world</strong>. What you build here stays.
              </span>
            </div>
          </div>
        </div>

        <button className="btn btn-gold welcome-btn" onClick={handleClose} disabled={closing}>
          Go and find Quank
        </button>
      </div>
    </div>
  )
}
