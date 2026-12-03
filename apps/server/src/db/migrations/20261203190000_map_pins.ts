import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Where each place stands on its island's painted map (images/maps/<island>.jpg),
// as a percent of the picture across and down (Nathan, 2026-12-03). The island
// map draws a pin there; tapping it plans the journey (client IslandMap.tsx,
// server routes/travel.ts /routes). Read off the red cross each map paints at
// its places. locations.map_x/map_y are a rough grid for other uses and are not
// positions on the picture. A place with no pin (an islet, a place not drawn)
// simply has none on the map. Correct a stray pin in the admin content browser.

const PINS: Record<string, [number, number]> = {
    // Taiar Island
    'Talador': [60.5, 56.9],
    'Emberra': [67.6, 44.4],
    'Grundagr': [69.0, 36.1],
    'Novita': [55.6, 29.4],
    'Eld Grove': [47.4, 33.8],
    'Caliwen': [34.3, 39.0],
    'Verdale': [34.3, 49.8],
    'Origrund': [46.6, 51.1],
    'Lanaivale': [25.4, 56.3],
    'Phoenwick': [43.7, 63.1],
    'Dawncrest': [57.2, 69.6],
    'Luxmere': [24.8, 71.3],
    'Talar Rift': [83.1, 18.0],
    // Antura
    'Wendhaven': [60.0, 65.1],
    'Farefield': [52.5, 60.4],
    'Mettlefell': [30.6, 65.3],
    'Underway': [40.8, 56.3],
    'Bidewater': [31.9, 45.6],
    'Farvick Narrows': [64.1, 46.9],
    'Yondereach': [33.0, 23.4],
    'Vergehorns': [75.6, 21.7],
};

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('locations', 'map_pin_x'))) {
        await knex.schema.alterTable('locations', (t) => {
            t.decimal('map_pin_x', 5, 2).nullable();
            t.decimal('map_pin_y', 5, 2).nullable();
        });
    }
    if (!(await hasContent(knex))) return;
    for (const [name, [x, y]] of Object.entries(PINS)) {
        const n = await knex('locations').where({ name }).update({ map_pin_x: x, map_pin_y: y });
        if (!n) throw new Error(`map_pins: no location named "${name}".`);
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('locations', 'map_pin_x')) {
        await knex.schema.alterTable('locations', (t) => {
            t.dropColumn('map_pin_x');
            t.dropColumn('map_pin_y');
        });
    }
}
