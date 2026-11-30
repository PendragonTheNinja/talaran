import sharp from 'sharp';

/**
 * The bot check's question as a picture (docs/anti-cheat-plan.md step 9;
 * Nathan, 2026-11-30). The sum used to travel as two numbers in plain JSON,
 * which any script could add up (audit M13). Now it is drawn: every digit is
 * a hand-made stroke path (no font, so nothing depends on what the server has
 * installed), each one scaled, tilted, and nudged at random, with a few lines
 * and specks across it, so reading it takes eyes or real effort, every time.
 *
 * Returned as a PNG data URL, a few kilobytes, sent with the push and with
 * the 423 refusal alike.
 */

// Strokes on a 10 by 16 box.
const GLYPHS: Record<string, string> = {
    '0': 'M5 1 C1 1 1 15 5 15 C9 15 9 1 5 1 Z',
    '1': 'M2.5 4 L5.5 1 L5.5 15 M2.5 15 L8.5 15',
    '2': 'M1 4 C2 0 9 0 9 5 C9 8 1 12 1 15 L9 15',
    '3': 'M1 2.5 C4 0 9 1 8 5 C7 7 4 7.5 4 7.5 C9 7.5 10 12 7 14 C5 16 2 15 1 13.5',
    '4': 'M7 15 L7 1 L1 10.5 L9.5 10.5',
    '5': 'M9 1 L2.5 1 L1.5 7 C4 5 9 6 9 10 C9 15 3 16 1 13',
    '6': 'M8 1 C3 2 1 8 1 11 C1 15 9 16 9 11 C9 7 3 7 1 10',
    '7': 'M1 1 L9 1 L4 15',
    '8': 'M5 8 C1 7 1 1 5 1 C9 1 9 7 5 8 C0.5 9 1 15 5 15 C9 15 9.5 9 5 8',
    '9': 'M9 6 C9 2 1 1 1 5 C1 9 8 9 9 5 C9 10 7 15 2 15',
    '+': 'M5 4 L5 12 M1 8 L9 8',
    '=': 'M1 6 L9 6 M1 10 L9 10',
    '?': 'M2 4 C2 0 9 0 9 4 C9 7 5 7 5 10.5 M5 13.5 L5 15',
};

const WIDTH = 280;
const HEIGHT = 90;
const rnd = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

export async function sumPicture(a: number, b: number): Promise<string> {
    const text = `${a}+${b}=?`;
    const parts: string[] = [];
    let x = rnd(10, 22);
    for (const ch of text) {
        const scale = rnd(2.3, 2.9);
        const angle = rnd(-16, 16);
        const y = HEIGHT / 2 - 8 * scale + rnd(-6, 6);
        const ink = `hsl(${Math.floor(rnd(15, 40))}, ${Math.floor(rnd(30, 60))}%, ${Math.floor(rnd(12, 28))}%)`;
        parts.push(
            `<path d="${GLYPHS[ch]}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle.toFixed(1)} 5 8) scale(${scale.toFixed(2)})"`
            + ` fill="none" stroke="${ink}" stroke-width="${rnd(1.0, 1.4).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round"/>`,
        );
        x += 10 * scale + rnd(2, 9);
    }
    const noise: string[] = [];
    for (let i = 0; i < 5; i++) {
        noise.push(`<path d="M${rnd(0, 40).toFixed(0)} ${rnd(10, 70).toFixed(0)} C${rnd(60, 120).toFixed(0)} ${rnd(0, 80).toFixed(0)} ${rnd(150, 220).toFixed(0)} ${rnd(0, 80).toFixed(0)} ${rnd(240, 280).toFixed(0)} ${rnd(10, 70).toFixed(0)}"`
            + ` fill="none" stroke="hsl(30, 25%, ${Math.floor(rnd(35, 60))}%)" stroke-width="${rnd(0.8, 1.8).toFixed(1)}" opacity="0.7"/>`);
    }
    for (let i = 0; i < 60; i++) {
        noise.push(`<circle cx="${rnd(0, WIDTH).toFixed(0)}" cy="${rnd(0, HEIGHT).toFixed(0)}" r="${rnd(0.6, 1.8).toFixed(1)}" fill="hsl(30, 25%, ${Math.floor(rnd(25, 60))}%)"/>`);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(Math.max(WIDTH, x + 10))}" height="${HEIGHT}">`
        + `<rect width="100%" height="100%" rx="6" fill="#ece2c9"/>${noise.slice(0, 5).join('')}${parts.join('')}${noise.slice(5).join('')}</svg>`;
    const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
}
