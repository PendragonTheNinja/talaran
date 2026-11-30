import db from '../db';

/**
 * Staff's private notes on a player (Nathan, 2026-11-30): what one member of
 * staff knows, every other can read. Never shown to the player. Deleting one
 * hides it; the row stays, and the staff log says who removed it.
 */
export async function notesFor(playerId: number) {
    return db('staff_notes as n').leftJoin('players as s', 's.id', 'n.staff_id')
        .where('n.player_id', playerId).whereNull('n.deleted_at')
        .orderBy('n.created_at', 'desc')
        .select('n.id', 'n.note', 'n.created_at', 's.username as staff_name');
}

export const NOTE_MAX = 2000;

export async function addNote(playerId: number, staffId: number, note: string): Promise<number> {
    const [row] = await db('staff_notes').insert({ player_id: playerId, staff_id: staffId, note: note.slice(0, NOTE_MAX) }).returning('id');
    return Number(row.id ?? row);
}

/** Returns the note's player, or null if there was no such note. */
export async function deleteNote(noteId: number): Promise<number | null> {
    const [row] = await db('staff_notes').where({ id: noteId }).whereNull('deleted_at')
        .update({ deleted_at: db.fn.now() }).returning('player_id');
    return row ? Number(row.player_id) : null;
}
