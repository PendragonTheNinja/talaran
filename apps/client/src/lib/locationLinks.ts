/**
 * What kind of place a location link leads to (Nathan, 2026-12-12). Each kind
 * has one colour, drawn as the link's words on a dark plate that looks the
 * same in every theme and custom palette (`[data-link]` in
 * components/LocationPanel.css; the colours are the `--link-*` tokens in
 * index.css, which no theme overrides). A skill's work wears that skill's
 * colour; trade, company, and the town's record have one each.
 *
 * Set on the link itself, from what it opens, never guessed from its words.
 */
export type LinkKind =
    | 'woodcutting' | 'mining' | 'fishing' | 'foraging' | 'hunting' | 'farming'
    | 'combat' | 'talar' | 'smithing' | 'cooking' | 'carpentry' | 'crafting' | 'wayfaring'
    | 'trade' | 'company' | 'record'

/** Spread on a location link: `<button {...linkKind('mining')} …>`. */
export function linkKind(kind: LinkKind): { 'data-link': LinkKind } {
    return { 'data-link': kind }
}
