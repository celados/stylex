/** The classes one style gives one property: what an element may have of it at most. */
export type Choice = readonly [property: string, classes: readonly string[]]

/**
 * Runs in the page of a dev server and reports elements that carry two `props()` results which set
 * the same property: which one wins is up to the sheet, and nothing else would say so. It is sent
 * as source text, so it uses nothing from outside itself.
 */
export function watchResults(choices: readonly Choice[]): void {
	type Known = {
		property: Map<string, string>
		lists: Map<string, string[][]>
		recheck?: () => void
	}
	const page: typeof globalThis & { __stylexResults?: Known } = globalThis
	if (typeof document === 'undefined') return
	const isFirst = page.__stylexResults === undefined
	// Kept over updates: an element may still show the classes of the last version.
	const known: Known = (page.__stylexResults ??= {
		property: new Map(),
		lists: new Map(),
	})
	for (const [property, classes] of choices) {
		for (const name of classes) known.property.set(name, property)
		const lists = known.lists.get(property)
		if (lists) lists.push([...classes])
		else known.lists.set(property, [[...classes]])
	}
	if (!isFirst) {
		// What was on the page before the sheet knew its classes.
		known.recheck?.()
		return
	}

	const told = new Set<string>()
	const check = (element: Element): void => {
		const own = new Map<string, string[]>()
		for (const name of element.classList) {
			const property = known.property.get(name)
			if (property !== undefined)
				own.set(property, [...(own.get(property) ?? []), name])
		}
		const twice = [...own].filter(
			([property, names]) =>
				names.length > 1 &&
				!known.lists
					.get(property)
					?.some((list) => names.every((name) => list.includes(name))),
		)
		if (twice.length === 0) return
		const slot = element.getAttribute('data-slot')
		const tag = `<${element.localName}${slot === null ? '' : ` data-slot="${slot}"`}>`
		const text = `[stylex] ${tag} has two props() results that both set ${twice.map(([property]) => `\`${property}\``).join(', ')}. Which one wins is up to the sheet. Pass the styles on and merge them in one props() call: a component merges its \`styles\`, not its \`class\`.`
		if (told.has(text)) return
		told.add(text)
		console.error(text, element)
	}

	const waiting = new Set<Element>()
	const flush = (): void => {
		const batch = [...waiting]
		waiting.clear()
		// Also one that is gone by now: a popup may be open for less than the delay.
		for (const element of batch) check(element)
	}
	const add = (root: Element): void => {
		if (waiting.size === 0) setTimeout(flush, 100)
		waiting.add(root)
		for (const element of root.querySelectorAll('[class]')) waiting.add(element)
	}
	new MutationObserver((records) => {
		for (const { addedNodes, target, type } of records)
			if (type === 'attributes') {
				if (target instanceof Element) add(target)
			} else
				for (const node of addedNodes) if (node instanceof Element) add(node)
	}).observe(document, {
		subtree: true,
		childList: true,
		attributeFilter: ['class'],
	})
	known.recheck = () => add(document.documentElement)
	known.recheck()
}
