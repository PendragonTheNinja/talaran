import { useEffect, useState } from 'react'
import { onSocket } from '../lib/socket'
import './StaffAlertToast.css'

/**
 * For staff only: each new alert (server services/staffAlerts.ts) pops up in
 * the corner for a while. The full list, and marking them handled, is in
 * Admin > Staff > Alerts.
 */
interface Alert { id: number; label: string; text: string }

export default function StaffAlertToast() {
    const [alerts, setAlerts] = useState<Alert[]>([])

    useEffect(() => onSocket('staff_alert', ((a: Alert) => {
        setAlerts(list => [...list.slice(-3), a])
        setTimeout(() => setAlerts(list => list.filter(x => x.id !== a.id)), 20_000)
    }) as never), [])

    if (alerts.length === 0) return null
    return (
        <div className="staff-alert-stack" role="status">
            {alerts.map(a => (
                <div key={a.id} className="staff-alert">
                    <div className="staff-alert-head">
                        <strong>{a.label}</strong>
                        <button className="staff-alert-x" aria-label="Dismiss" onClick={() => setAlerts(list => list.filter(x => x.id !== a.id))}>×</button>
                    </div>
                    <span>{a.text}</span>
                </div>
            ))}
        </div>
    )
}
