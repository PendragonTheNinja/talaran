/**
 * A provision's second effects, in words (migration 20261201250000): sent with
 * every provision and with the buff running, so the client shows them and never
 * works them out. Player-facing: no em dashes, American spelling.
 */
export interface ProvisionSecondFields {
    buff_skill?: string | null;
    buff_spares_tools?: boolean | null;
    buff_bonus?: string | null;
    buff_bonus_magnitude?: number | string | null;
}

export function provisionSeconds(row: ProvisionSecondFields | null | undefined): string[] {
    if (!row) return [];
    const out: string[] = [];
    if (row.buff_spares_tools && row.buff_skill) out.push(`Your ${row.buff_skill} tools take no wear`);
    const n = Number(row.buff_bonus_magnitude ?? 0);
    if (row.buff_bonus && n > 0) {
        const pct = Number.isInteger(n) ? String(n) : n.toFixed(1);
        if (row.buff_bonus === 'arrow_recovery') out.push(n >= 50 && n < 51 ? 'Half the arrows a hunt would lose come back' : `${pct}% of the arrows a hunt would lose come back`);
        else if (row.buff_bonus === 'seed_return') out.push(`${pct}% more chance each sown seed comes back at harvest`);
        else if (row.buff_bonus === 'coin_luck') out.push(n >= 50 && n < 51 ? 'Coins you find come half again as many' : `${pct}% more coins in every find`);
    }
    return out;
}
