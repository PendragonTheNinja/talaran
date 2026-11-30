import { useEffect, useState } from 'react'
import { apiUrl } from './api'

// What each pet is (GET /api/store/pet-list), fetched once per page load and
// shared by every PetMark, so a pet beside a name in chat, Players Here, the
// forum, or a profile says what it is on hover. Plain fetch, not apiFetch, as
// lib/badges.ts: the list is public and shows on pages a logged-out visitor
// reads.

export interface PetInfo {
    key: string
    name: string
    description: string
    skill: string | null
    kind: string
}

let cache: Promise<Map<string, PetInfo>> | null = null

function load(): Promise<Map<string, PetInfo>> {
    if (!cache) {
        cache = fetch(apiUrl('/api/store/pet-list'))
            .then(r => (r.ok ? r.json() : { pets: [] }))
            .then((d: { pets?: PetInfo[] }) => new Map((d.pets ?? []).map(p => [p.key, p])))
            .catch(() => {
                cache = null   // try again next time rather than remembering a failure
                return new Map<string, PetInfo>()
            })
    }
    return cache
}

/** How a pet is had, in a few words. */
export function petOrigin(p: PetInfo): string {
    if (p.kind === 'supporter') return 'A supporter\'s pet'
    if (p.kind === 'holiday') return 'A holiday pet'
    return p.skill ? `Found while training ${p.skill}` : ''
}

export function usePetInfo(key: string | null | undefined): PetInfo | null {
    const [info, setInfo] = useState<PetInfo | null>(null)
    useEffect(() => {
        if (!key) return
        let live = true
        load().then(m => { if (live) setInfo(m.get(key) ?? null) })
        return () => { live = false }
    }, [key])
    return key ? info : null
}
