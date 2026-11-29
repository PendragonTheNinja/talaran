import { useEffect, useState } from 'react'
import {
    BELL_EVENTS, bellEvents, eventSound, onBellEvents, playBell, setBellEvent, setEventSound,
    type BellEvent, type BellSound,
} from '../lib/bell'
import './BellEventsPicker.css'

/**
 * Which moments ring the bell (lib/bell.ts), as tick boxes. Shown from the
 * arrow on the bell and in Settings > Game; both read and write the same
 * setting, kept on this device. Given the sounds this player may use (Settings
 * passes them), each moment may also have a sound of its own.
 */
export default function BellEventsPicker({ sounds }: { sounds?: { id: BellSound; label: string }[] }) {
    const [chosen, setChosen] = useState<BellEvent[]>(bellEvents)
    const [own, setOwn] = useState<Partial<Record<BellEvent, BellSound | null>>>(() =>
        Object.fromEntries(BELL_EVENTS.map(e => [e.id, eventSound(e.id)])))
    useEffect(() => onBellEvents(setChosen), [])

    const pick = (event: BellEvent, value: string) => {
        const sound = value ? value as BellSound : null
        setEventSound(event, sound)
        setOwn(o => ({ ...o, [event]: sound }))
        if (sound) playBell(sound)
    }

    return (
        <div className="bell-events" role="group" aria-label="What rings the bell">
            {BELL_EVENTS.map(e => (
                <div key={e.id} className="bell-event-row">
                    <label className="bell-event">
                        <input
                            type="checkbox"
                            checked={chosen.includes(e.id)}
                            onChange={ev => setBellEvent(e.id, ev.target.checked)}
                        />
                        <span className="bell-event-text">
                            <span className="bell-event-label">{e.label}</span>
                            <span className="bell-event-hint">{e.hint}</span>
                        </span>
                    </label>
                    {sounds && (
                        <select
                            className="bell-event-sound"
                            aria-label={`Sound for ${e.label}`}
                            value={own[e.id] ?? ''}
                            disabled={!chosen.includes(e.id)}
                            onChange={ev => pick(e.id, ev.target.value)}
                        >
                            <option value="">Bell's sound</option>
                            {sounds.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                        </select>
                    )}
                </div>
            ))}
        </div>
    )
}
