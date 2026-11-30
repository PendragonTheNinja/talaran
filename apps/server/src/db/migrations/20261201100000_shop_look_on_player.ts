import type { Knex } from 'knex';

// A shop's sign and awning are bought with Talers, so the choice belongs to the
// player, not to the shop (Nathan, 2026-11-30): it outlives a shop torn down or
// cleared by the 1.0 wipe, and a newly raised shop wears it at once
// (services/shops.ts raiseShopWithin). player_shops.sign_style and
// awning_color stay the columns shops are drawn from; these hold the choice.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('players', 'shop_sign'))) {
        await knex.schema.alterTable('players', t => { t.string('shop_sign', 40).nullable(); });
    }
    if (!(await knex.schema.hasColumn('players', 'shop_awning'))) {
        await knex.schema.alterTable('players', t => { t.string('shop_awning', 20).nullable(); });
    }
    // Carry over what is chosen today: every shop a player owns wears the same
    // choice (services/cosmetics.ts wearCosmetic), so any one of them says it.
    await knex.raw(`
        UPDATE players p SET
            shop_sign = COALESCE(p.shop_sign, s.sign_style),
            shop_awning = COALESCE(p.shop_awning, s.awning_color)
        FROM (
            SELECT DISTINCT ON (pp.player_id) pp.player_id, ps.sign_style, ps.awning_color
            FROM player_shops ps JOIN player_properties pp ON pp.id = ps.property_id
            WHERE ps.sign_style IS NOT NULL OR ps.awning_color IS NOT NULL
            ORDER BY pp.player_id, ps.id
        ) s
        WHERE s.player_id = p.id
    `);
}

export async function down(knex: Knex): Promise<void> {
    for (const col of ['shop_sign', 'shop_awning']) {
        if (await knex.schema.hasColumn('players', col)) {
            await knex.schema.alterTable('players', t => { t.dropColumn(col); });
        }
    }
}
