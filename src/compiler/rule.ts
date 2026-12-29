/** One piece of the sheet. Same `key`, same `css`, whichever module it came from. */
export type Rule = {
	key: string
	css: string
	/** Where it goes: -1 at-rules outside layers, then ascending; each `RANK` is a layer. */
	priority: number
	/** What it declares; rules of equal priority are grouped by it. */
	property: string
}
