/** The classes one style gives one property: what an element may have of it at most. */
export type Choice = readonly [property: string, classes: readonly string[]]

/** A `class` attribute, and the properties two `props()` results in it both set. */
export type Conflict = readonly [className: string, properties: string[]]

export type Judge = {
	know: (choices: readonly Choice[]) => void
	conflicts: (classNames: readonly string[]) => Conflict[]
}

/**
 * Tells one result from two. Only the server can: it compiled every class a page may have before
 * the page had it, while the page learns of the sheet's changes at some later time.
 */
export function createJudge(): Judge {
	const propertyOf = new Map<string, string>()
	// Never forgotten: after an edit an element may still show the classes of the last version.
	const together = new Map<string, Set<string>>()
	const setTwice = (className: string): string[] => {
		const own = new Map<string, string[]>()
		for (const name of new Set(className.split(/\s+/))) {
			const property = propertyOf.get(name)
			if (property !== undefined)
				own.set(property, [...(own.get(property) ?? []), name])
		}
		return [...own].flatMap(([property, names]) => {
			if (names.length < 2) return []
			for (const list of together.get(property) ?? []) {
				const known = list.split(' ')
				if (names.every((name) => known.includes(name))) return []
			}
			return [property]
		})
	}
	return {
		know(choices) {
			for (const [property, classes] of choices) {
				for (const name of classes) propertyOf.set(name, property)
				const lists = together.get(property)
				if (lists) lists.add(classes.join(' '))
				else together.set(property, new Set([classes.join(' ')]))
			}
		},
		conflicts: (classNames) =>
			classNames.flatMap((className): Conflict[] => {
				const properties = setTwice(className)
				return properties.length > 0 ? [[className, properties]] : []
			}),
	}
}

type Hot = {
	send: (event: string, data: string[]) => void
	on: (event: string, listener: (data: readonly Conflict[]) => void) => void
}

/**
 * Runs in the page of a dev server: asks the server about each `class` the page shows, and reports
 * the elements that carry two `props()` results which set the same property. Which one wins is up
 * to the sheet, and nothing else would say so. It is sent as source text, so it uses nothing from
 * outside itself.
 */
export function watchResults(
	hot: Hot | undefined,
	ask: string,
	answer: string,
): void {
	type Seen = { elements: Map<string, WeakRef<Element>>; told: Set<string> }
	const page: typeof globalThis & { __stylexResults?: Seen } = globalThis
	if (hot === undefined || typeof document === 'undefined') return
	const isFirst = page.__stylexResults === undefined
	const seen: Seen = (page.__stylexResults ??= {
		elements: new Map(),
		told: new Set(),
	})

	// The sheet runs again with each update, and its last run stops listening then.
	hot.on(answer, (conflicts) => {
		for (const [className, properties] of conflicts) {
			const element = seen.elements.get(className)?.deref()
			const slot = element?.getAttribute('data-slot') ?? null
			const tag = `<${element?.localName ?? 'element'}${slot === null ? '' : ` data-slot="${slot}"`}>`
			const text = `[stylex] ${tag} has two props() results that both set ${properties.map((property) => `\`${property}\``).join(', ')}. Which one wins is up to the sheet. Pass the styles on and merge them in one props() call: a component merges its \`styles\`, not its \`class\`.`
			if (seen.told.has(text)) continue
			seen.told.add(text)
			console.error(text, element)
		}
	})
	if (!isFirst) return

	let waiting: string[] = []
	const look = (element: Element): void => {
		// Read now: a popup may be gone before the answer comes.
		const className = element.getAttribute('class')
		if (!className?.includes(' ') || seen.elements.has(className)) return
		seen.elements.set(className, new WeakRef(element))
		if (waiting.length === 0)
			setTimeout(() => {
				hot.send(ask, waiting)
				waiting = []
			}, 20)
		waiting.push(className)
	}
	const lookIn = (root: Element): void => {
		look(root)
		for (const element of root.querySelectorAll('[class]')) look(element)
	}
	new MutationObserver((records) => {
		for (const { addedNodes, target, type } of records)
			if (type === 'attributes') {
				if (target instanceof Element) look(target)
			} else
				for (const node of addedNodes) if (node instanceof Element) lookIn(node)
	}).observe(document, {
		subtree: true,
		childList: true,
		attributeFilter: ['class'],
	})
	lookIn(document.documentElement)
}
