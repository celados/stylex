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
	/** Numbers it gives to variables, and `undefined` for a run-time value nobody gave a unit. */
	numbers?: readonly VariableNumber[]
}

export type VariableNumber = readonly [
	variable: string,
	value: string | undefined,
]
