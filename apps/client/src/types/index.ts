export interface Player {
  id: number
  username: string
  email: string | null
  gold?: number
  /** True while this is a temporary trial character. */
  is_guest?: boolean
  /** When the guest session lapses. Pushed back on activity. */
  guest_expires_at?: string | null
  /** May pin, lock, delete and edit others' forum posts: an admin, or a moderator with forum rights. */
  can_moderate_forum?: boolean
  /** A real account that has not confirmed its email yet (server lib/trust.ts). */
  needs_email_verification?: boolean
  /** Staff: admins and moderators see staff alerts (StaffAlertToast.tsx). */
  is_admin?: boolean
  is_mod?: boolean
  /** The owner's account switch (server lib/accountPair.ts): only the two
   *  accounts of OWNER_ACCOUNT_PAIR ever carry it. */
  switch_to?: { id: number; username: string }
}

export interface PlayerSkill {
  skillId: number
  skillName: string
  xp: number
  level: number
}