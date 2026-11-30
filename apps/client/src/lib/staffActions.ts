// The staff log's rows as the admin screens show them (server services/staffLog.ts).
export interface StaffAction { id: number; action: string; detail: Record<string, unknown> | null; created_at: string; staff_name: string | null; target_id: number | null; target_name: string | null }

export function describeAction(a: StaffAction): string {
    const d = a.detail ?? {}
    const bits = Object.entries(d).filter(([k]) => k !== 'body' && k !== 'method')
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    if (d.path) return `${a.action} ${String(d.method ?? '')} ${String(d.path)}${d.body ? ` ${JSON.stringify(d.body).slice(0, 160)}` : ''}`
    return `${a.action.replace(/_/g, ' ')}${bits.length ? ` (${bits.join(', ')})` : ''}`
}

