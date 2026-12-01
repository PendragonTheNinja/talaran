/** A loot count, short enough for a tile's corner: 1,394, 21K, 1.2M (LootLog.tsx, LootShareChip.tsx). */
export function fmtAmount(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
    if (n >= 10_000) return `${Math.round(n / 1000)}K`
    return n.toLocaleString()
}
