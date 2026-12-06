/**
 * The forum's Alpha Archive (Nathan, 2026-12-06): the 1.0 wipe moves every
 * public alpha thread into this read-only category, locked, its old category
 * written before its title (scripts/wipe1_0.ts, archiveAlphaForum). Moving a
 * thread back out with the forum's Move tool (routes/forum.ts) takes the prefix
 * off and lifts the archive's lock, so a live bug report or idea carries on in
 * 1.0. Here, not in the wipe script, because importing that script runs it.
 * Player-facing text: no em dashes.
 */
export const ALPHA_ARCHIVE = {
    name: 'Alpha Archive',
    description: 'Everything said on the forum during the alpha, kept to read. Nothing new can be posted here.',
    lockedReason: 'Kept from the alpha.',
};

/** "[Bug Reports] Bucket vanishes" back to "Bucket vanishes". */
export function withoutArchivePrefix(title: string): string {
    return title.replace(/^\[[^\]]{1,100}\] /, '');
}
