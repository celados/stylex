/** One piece of the sheet. Same `key`, same `css`, whichever module it came from. */
export type Rule = {
	key: string
	css: string
	/** Where it goes: -1 at-rules outside layers, then ascending; each `RANK` is a layer. */
	priority: number
	/** What it declares; rules of equal priority are grouped by it. */
	property: string
	/** Set on a variable's registration: what its type is. */
	registers?: string
	/** Variables it gives a plain number, or a run-time value nobody gave a unit, with the value. */
	plain?: readonly (readonly [variable: string, value: string])[]
}
