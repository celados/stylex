export type Merged = Readonly<{
	class?: string
	style?: Readonly<Record<string, string>>
}>

type Known = { next?: WeakMap<object, Known>; className?: string }

/** Class lists already merged, by the sequence of style objects that gave them. */
const known: Known = {}

/** What `props()` does, for the browser and for the compiler when it already knows the styles. */
export function merge(styles: readonly unknown[]): Merged {
	const items: object[] = []
	const variables: object[] = []
	const flatten = (item: unknown): void => {
		if (!item || typeof item !== 'object') return
		if (Array.isArray(item)) for (const inner of item) flatten(inner)
		else if ('$$css' in item) items.push(item)
		else variables.push(item)
	}
	flatten(styles)

	const out: { class?: string; style?: Record<string, string> } = {}
	// A dynamic style is a new object every time, so there is nothing to look up.
	const className = variables.length > 0 ? classes(items) : lookup(items)
	if (className !== '') out.class = className
	const style: Record<string, string> = Object.assign({}, ...variables)
	for (const _ in style) {
		out.style = style
		break
	}
	return out
}

function lookup(items: readonly object[]): string {
	let at = known
	for (const item of items) {
		at.next ??= new WeakMap()
		let next = at.next.get(item)
		if (!next) at.next.set(item, (next = {}))
		at = next
	}
	return (at.className ??= classes(items))
}

function classes(items: readonly object[]): string {
	const merged = new Map<string, unknown>()
	for (const item of items)
		for (const [key, value] of Object.entries(item)) {
			if (key === '$$css') continue
			// Deleted first, so the class of the style that decides stands where that style does.
			merged.delete(key)
			merged.set(key, value)
		}
	let text = ''
	for (const value of merged.values())
		if (typeof value === 'string') text += text === '' ? value : ` ${value}`
	return text
}
